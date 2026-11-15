"""Step 14: which places on the Moon satisfy power and comms constraints during a mission window.

For every cell of the step 13 horizon grid (or a region, or one site) and a window [start, end]:
    sun_lit_fraction         fraction of the window with the Sun's centre above the skyline
                             (= at least half the disc visible, the dark threshold of step 12)
    sun_longest_dark_h       longest continuous period with the Sun's centre below the skyline
    earth_visible_fraction   the same for Earth (direct-to-Earth comms)
    earth_longest_blackout_h
    decision                 how the cell was decided (DECISIONS); pass = decision 2 or 3

Method (no time stepping):
- Sun and Earth positions in the Moon-fixed frame (DE440 + MOON_ME, the kernels of step 12) every
  6 h, joined by cubic splines (error < 0.01 arcsec; one evaluation = one division + 3 cubics).
- Per cell, g(t) = body centre elevation - skyline at its azimuth (linear between the 360 stored
  azimuths). The body moves at most OMEGA across the sky and its elevation changes at most
  (|dlat/dt| + cos(phi) |dlon/dt|) / cos(e) (rates of its Moon-fixed latitude and longitude; proven per spline piece, see _rate_bounds),
  so no crossing can happen sooner than (e - H_max)/rate above the highest skyline point,
  (H_min - e)/rate below the lowest, |g| / (rate + S * OMEGA / cos H) in between (S = steepest
  skyline slope). Steps of that size never jump over a crossing (except flickers shorter than
  MIN_STEP_MIN); each sign change is solved to 1 s. Checked against 1-minute brute force (--validate).

Cascade for maps (each stage only for the cells the previous ones could not decide):
  0. slope mask (--max-slope): cells with no 59/60 m pixel at or below the limit are skipped
  1. flat skylines from the per-cell summary (lowest/highest skyline value, step 15):
       optimistic (flat at the lowest value) fails  -> the real cell fails       (no skyline read)
       pessimistic (flat at the highest value) passes -> the real cell passes   (no skyline read)
  2. the real skyline, read only at the azimuths where the Sun/Earth can be within the cell's
     skyline range during the window, then the full solve, stopping early once a cell has failed.
  The top sites are re-solved exactly at the end. --validate-cascade checks the cascade against
  the plain full solve.

Skylines: step 15's reduced skylines (default when built; --reduced), its prepared files, step 13's
raw files (--raw), or --live (computed on
the spot with step 13's kernel; small regions and tests before the GPU results arrive).

Run (pipeline venv):
    python steps/14_mission_window.py --start 2027-03-05 --days 4 --min-sun 0.95 --max-dark-h 6 --max-slope 10
    python steps/14_mission_window.py --start 2027-03-05 --days 60 --max-dark-h 100 --lat -90,-80
    python steps/14_mission_window.py --site -89.45,-137.0 --start 2027-03-05 --days 60
    python steps/14_mission_window.py --validate 300 --start 2027-03-05 --days 60            # vs brute force
    python steps/14_mission_window.py --validate-cascade --start 2027-03-05 --days 4 --min-sun 0.9 --lat -90,-85
    python steps/14_mission_window.py --long-term     # once: one lunar nodal cycle on the 5 km map grid (~30 s on the GPU)
Output: out/mission_window/window_<start>_<days>d.tif (float32, see BANDS) and a top sites CSV;
--long-term: out/mission_window/long_term/long_term_<start>_<days>d_s5.npy + .json (served by /mission/longterm).
"""
from __future__ import annotations

import argparse
import csv
import functools
import importlib.util
from collections import OrderedDict
import math
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import os

os.environ.setdefault("NUMBA_CACHE_DIR", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".numba_cache", "step14"))  # own cache: steps loaded from here must not share step 13's
os.environ.setdefault("GDAL_NUM_THREADS", "ALL_CPUS")  # decompress skyline blocks on all cores (7x faster reads)

import numpy as np
if not hasattr(np, "row_stack"):  # numba-cuda <= 0.30 still references np.row_stack (removed in NumPy 2.4)
    np.row_stack = np.vstack
import rasterio
from numba import cuda, njit, prange
from rasterio.windows import Window
from scipy.interpolate import CubicSpline

PIPELINE = Path(__file__).resolve().parents[1]
OUT_DIR = PIPELINE / "out" / "mission_window"


def _load(name, file):
    spec = importlib.util.spec_from_file_location(name, PIPELINE / "steps" / file)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod  # lets Numba's on-disk cache re-import the module by name
    spec.loader.exec_module(mod)
    return mod


S12 = _load("step12", "12_visibility.py")
S13 = _load("step13", "13_global_horizons.py")
S15 = _load("step15", "15_prepare_horizons.py")

KNOT_MIN = 360.0           # spline knots every 6 h
MIN_STEP_MIN = 0.5         # crossings closer together than this may be skipped (flickers)
TOL_MIN = 1.0 / 60.0       # crossing times solved to 1 s
AZ_BAND_MARGIN = 0.5       # deg, around the skyline range when choosing which azimuths to read
BANDS = ["sun_lit_fraction", "sun_longest_dark_h", "earth_visible_fraction", "earth_longest_blackout_h", "decision"]
DECISIONS = {0: "excluded by slope mask", 1: "fails (optimistic bound)", 2: "passes (guaranteed bound)",
             3: "passes (exact)", 4: "fails (exact)", 5: "fails (stopped early)"}
NO_LIMIT = 1e30


# ---------------------------------------------------------------- body tracks
R_OBS_MAX_KM = 1737.4 + 11.0  # observers anywhere on the surface, up to the highest summit


def _pmul(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Products of polynomials (ascending coefficients along the last axis), batched over the others."""
    out = np.zeros(a.shape[:-1] + (a.shape[-1] + b.shape[-1] - 1,))
    for i in range(a.shape[-1]):
        out[..., i:i + b.shape[-1]] += a[..., i:i + 1] * b
    return out


def _rate_bounds(coef: np.ndarray) -> tuple[float, float, float]:
    """The bounds of _rate_bounds_loop (same polynomials, same inequalities), computed for all spline
    pieces at once instead of one piece at a time."""
    h = KNOT_MIN
    Ro = R_OBS_MAX_KM
    hp = h ** np.arange(8)
    up = lambda c: np.abs(c) @ hp[:c.shape[-1]]
    lo = lambda c: c[..., 0] - np.abs(c[..., 1:]) @ hp[1:c.shape[-1]]
    P = coef[:, :, ::-1]                              # (piece, xyz, ascending [d, c, b, a])
    V = P[:, :, 1:] * np.arange(1, 4)                 # derivative
    PP = _pmul(P, P)
    VV = _pmul(V, V)
    R2 = PP.sum(1)
    V2 = VV.sum(1)
    PV = _pmul(P, V).sum(1)
    RHO2 = PP[:, 0] + PP[:, 1]
    CROSS = _pmul(P[:, 0], V[:, 1]) - _pmul(P[:, 1], V[:, 0])
    vmax = np.sqrt(up(V2))
    rmin = np.sqrt(lo(R2)) - Ro
    rmax = np.sqrt(up(R2)) + Ro
    rhomin = np.sqrt(lo(RHO2)) - Ro
    if (rmin <= 0).any() or (rhomin <= 0).any():
        raise ValueError("rate bound undefined (body too close to the Moon's axis or surface)")
    om = float((vmax / rmin).max())
    la = float(((up(V[:, 2]) * rmax ** 2 + (up(P[:, 2]) + Ro) * (up(PV) + Ro * vmax)) / (rmin ** 2 * rhomin)).max())
    lr = float(((up(CROSS) + Ro * vmax) / (rhomin * rmin)).max())
    f = np.degrees(1.0) * (1 + 1e-9)
    return om * f, lr * f, la * f


def _rate_bounds_loop(coef: np.ndarray) -> tuple[float, float, float]:
    """Proven upper bounds (deg/min) on how fast a body's direction, seen from any surface point, can
    move: overall (omega), and the rates of its Moon-fixed longitude (times cos latitude) and
    latitude, used by the per-latitude elevation bound. Each 6 h spline piece is a polynomial in u
    on [0, h], and for a polynomial sum(c_k u^k) on [0, h]:
        |P(u)| <= sum |c_k| h^k        and        P(u) >= c_0 - sum_{k>=1} |c_k| h^k.
    Positions/velocities are taken relative to the observer O (|O| <= R_OBS_MAX_KM), which only
    adds R_OBS_MAX_KM terms, so the bounds hold for every point on the surface. Worst case over
    all pieces; no sampling, no safety factor."""
    from numpy.polynomial import polynomial as Pn
    h = KNOT_MIN
    Ro = R_OBS_MAX_KM
    hp = h ** np.arange(8)
    up = lambda c: float(np.sum(np.abs(c) * hp[:len(c)]))
    lo = lambda c: float(c[0] - np.sum(np.abs(c[1:]) * hp[1:len(c)]))
    om = lr = la = 0.0
    for k in range(coef.shape[0]):
        P = [coef[k, i, ::-1].copy() for i in range(3)]  # ascending: [d, c, b, a]
        V = [Pn.polyder(P[i]) for i in range(3)]
        R2 = Pn.polyadd(Pn.polyadd(Pn.polymul(P[0], P[0]), Pn.polymul(P[1], P[1])), Pn.polymul(P[2], P[2]))
        V2 = Pn.polyadd(Pn.polyadd(Pn.polymul(V[0], V[0]), Pn.polymul(V[1], V[1])), Pn.polymul(V[2], V[2]))
        PV = Pn.polyadd(Pn.polyadd(Pn.polymul(P[0], V[0]), Pn.polymul(P[1], V[1])), Pn.polymul(P[2], V[2]))
        RHO2 = Pn.polyadd(Pn.polymul(P[0], P[0]), Pn.polymul(P[1], P[1]))
        CROSS = Pn.polysub(Pn.polymul(P[0], V[1]), Pn.polymul(P[1], V[0]))
        vmax = np.sqrt(up(V2))
        rmin = np.sqrt(lo(R2)) - Ro              # |P - O| >= |P| - |O|
        rmax = np.sqrt(up(R2)) + Ro
        rhomin = np.sqrt(lo(RHO2)) - Ro          # distance from the Moon's axis, observer-relative
        if rmin <= 0 or rhomin <= 0:
            raise ValueError("rate bound undefined (body too close to the Moon's axis or surface)")
        om = max(om, vmax / rmin)
        # d(lat)/dt = (zdot r^2 - z (p.v)) / (r^2 rho);  cos(lat) d(lon)/dt = (x ydot - y xdot) / (rho r)
        la = max(la, (up(V[2]) * rmax ** 2 + (up(P[2]) + Ro) * (up(PV) + Ro * vmax)) / (rmin ** 2 * rhomin))
        lr = max(lr, (up(CROSS) + Ro * vmax) / (rhomin * rmin))
    f = np.degrees(1.0) * (1 + 1e-9)  # radians -> degrees, plus rounding headroom
    return om * f, lr * f, la * f


class Track:
    """Cubic spline of a body's Moon-fixed position (km) on uniform knots; times in minutes from t0."""

    def __init__(self, t0: datetime, pos_km: np.ndarray):
        self.t0 = t0
        t = np.arange(pos_km.shape[0]) * KNOT_MIN
        sp = CubicSpline(t, pos_km, axis=0)
        self.coef = np.ascontiguousarray(np.transpose(sp.c, (1, 2, 0)))  # (piece, xyz, [u^3, u^2, u, 1])
        self.omega, self.lon_rate, self.lat_rate = _rate_bounds(self.coef)
        self._sp, self._t_end = sp, t[-1]

    @property
    def sampled_omega(self) -> float:
        """Sampled maximum of the angular rate, only to show how tight the proven bound is (on demand)."""
        tt = np.arange(0, self._t_end, 30.0)
        d, v = self._sp(tt), self._sp(tt, 1)
        r = np.linalg.norm(d, axis=1)
        return float(np.degrees((np.linalg.norm(v - d * ((d * v).sum(1) / r ** 2)[:, None], axis=1) / r).max()))

    def args(self):
        return self.coef, self.omega, self.lon_rate, self.lat_rate


@functools.lru_cache(maxsize=8)
def body_tracks(start: datetime, end: datetime):
    """Sun and Earth tracks for a window. Cached per (start, end): repeated queries for the same
    window (every click on the map) skip DE440 and the spline fit. Tracks are read-only."""
    pad = timedelta(days=1)
    t0 = start - pad
    years = ((end + pad) - t0).total_seconds() / (365.25 * 86400)
    sun, earth, _ = S12.body_vectors(t0, years, KNOT_MIN)
    return Track(t0, sun), Track(t0, earth)


# ---------------------------------------------------------------- kernels
# Per-cell maths as plain functions. The CPU versions are Numba-compiled below; the GPU versions are
# compiled from the very same source with cuda.jit(device=True) (see _gpu()), so the two cannot drift.
# Skylines are passed as stored (int16, 0.01 deg) with a scale, so no per-cell conversion is needed.
_KERNEL_SRC = """
@DEC
def _frame(lat_deg, lon_deg, height_m):
    la = F(lat_deg) * F(D2R)
    lo = F(lon_deg) * F(D2R)
    cl = math.cos(la)
    sl = math.sin(la)
    co = math.cos(lo)
    so = math.sin(lo)
    rr = F(1737.4) + F(height_m) / F(1000.0)
    return (cl * co * rr, cl * so * rr, sl * rr, cl * co, cl * so, sl, -so, co, F(0.0), -sl * co, -sl * so, cl, cl)


@DEC
def _body(coef, t, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz):
    k = int(t / KNOT_MIN)
    if k < 0:
        k = 0
    if k > coef.shape[0] - 1:
        k = coef.shape[0] - 1
    u = F(t - k * KNOT_MIN)  # time stays double precision; only the offset within the 6 h piece is cast
    x = ((coef[k, 0, 0] * u + coef[k, 0, 1]) * u + coef[k, 0, 2]) * u + coef[k, 0, 3] - px
    y = ((coef[k, 1, 0] * u + coef[k, 1, 1]) * u + coef[k, 1, 2]) * u + coef[k, 1, 3] - py
    z = ((coef[k, 2, 0] * u + coef[k, 2, 1]) * u + coef[k, 2, 2]) * u + coef[k, 2, 3] - pz
    r = math.sqrt(x * x + y * y + z * z)
    e = math.asin(min(F(1.0), max(F(-1.0), (x * ux + y * uy + z * uz) / r))) * F(R2D)
    az = math.atan2(x * ex + y * ey + z * ez, x * nx + y * ny + z * nz) * F(R2D)
    if az < F(0.0):
        az += F(360.0)
    return e, az


@DEC
def _g(coef, t, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz, hor, scale):
    e, az = _body(coef, t, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz)
    n_az = hor.shape[0]
    fa = az * F(n_az) / F(360.0)
    i0 = int(fa) % n_az
    w = fa - F(math.floor(fa))
    return e - ((F(1.0) - w) * F(hor[i0]) + w * F(hor[(i0 + 1) % n_az])) * scale, e


@DEC
def _solve_body(coef, omega, lon_rate, lat_rate, cosphi, t_a, t_b, f, hor, scale, max_down, min_up, out, o0):
    px = f[0]
    py = f[1]
    pz = f[2]
    ux = f[3]
    uy = f[4]
    uz = f[5]
    ex = f[6]
    ey = f[7]
    ez = f[8]
    nx = f[9]
    ny = f[10]
    nz = f[11]
    n_az = hor.shape[0]
    hmax = F(-90.0)
    hmin = F(90.0)
    smax = F(0.0)
    for i in range(n_az):
        v = F(hor[i]) * scale
        hmax = max(hmax, v)
        hmin = min(hmin, v)
        smax = max(smax, abs(F(hor[(i + 1) % n_az]) * scale - v) * F(n_az) / F(360.0))
    erate0 = lat_rate + cosphi * lon_rate
    ch = math.cos(min(max(abs(hmax), abs(hmin)) + F(1.0), F(85.0)) * F(D2R))
    lband = min(omega, erate0 / ch) + smax * omega / ch
    span = t_b - t_a
    t = t_a
    g, e = _g(coef, t, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz, hor, scale)
    evals = 1
    up = g >= F(0.0)
    seg_start = t_a
    up_total = 0.0
    longest = 0.0
    n_down = 0
    n_cross = 0
    while t < t_b:
        if e > hmax:
            step = (e - hmax) / min(omega, erate0 / max(math.cos(e * F(D2R)), F(1e-6)))
        elif e < hmin:
            step = (hmin - e) / min(omega, erate0 / max(math.cos(e * F(D2R)), F(1e-6)))
        else:
            step = abs(g) / lband
        t2 = min(t + max(float(step), MIN_STEP_MIN), t_b)
        g2, e2 = _g(coef, t2, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz, hor, scale)
        evals += 1
        if (g2 >= F(0.0)) != up:
            a = t
            fa = g
            b = t2
            fb = g2
            side = 0
            for _ in range(60):
                if b - a <= TOL_MIN:
                    break
                if fb != fa:
                    c = (a * float(fb) - b * float(fa)) / float(fb - fa)
                else:
                    c = 0.5 * (a + b)
                if c <= a or c >= b:
                    c = 0.5 * (a + b)
                fc, ec = _g(coef, c, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz, hor, scale)
                evals += 1
                if (fc >= F(0.0)) == (fb >= F(0.0)):
                    b = c
                    fb = fc
                    if side == -1:
                        fa *= F(0.5)
                    side = -1
                else:
                    a = c
                    fa = fc
                    if side == 1:
                        fb *= F(0.5)
                    side = 1
            tc = 0.5 * (a + b)
            n_cross += 1
            if up:
                up_total += tc - seg_start
            else:
                n_down += 1
                longest = max(longest, tc - seg_start)
            seg_start = tc
            up = not up
        t = t2
        g = g2
        e = e2
        running_down = 0.0
        if not up:
            running_down = t - seg_start
        best_up = up_total + (t_b - seg_start if up else t_b - t)
        if max(longest, running_down) > max_down or best_up < min_up * span:
            out[o0] = up_total / span
            out[o0 + 1] = max(longest, running_down)
            out[o0 + 2] = n_down
            out[o0 + 3] = evals
            out[o0 + 4] = n_cross
            out[o0 + 5] = 1.0
            return
    if up:
        up_total += t_b - seg_start
    else:
        n_down += 1
        longest = max(longest, t_b - seg_start)
    out[o0] = up_total / span
    out[o0 + 1] = longest
    out[o0 + 2] = n_down
    out[o0 + 3] = evals
    out[o0 + 4] = n_cross
    out[o0 + 5] = 0.0


@DEC
def _needed_one(f, lo, hi, coef, omega, t_a, t_b, out_row):
    ch = math.cos(min(max(abs(F(hi)), abs(F(lo))), F(85.0)) * F(D2R))
    dt_in = F(0.4) * ch / omega
    t = t_a
    while True:
        e, az = _body(coef, t, f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8], f[9], f[10], f[11])
        if e > F(hi):
            step = (e - F(hi)) / omega
        elif e < F(lo):
            step = (F(lo) - e) / omega
        else:
            i = int(az)
            for d in range(-2, 3):
                out_row[(i + d) % 360] = 1
            step = dt_in
        if t >= t_b:
            break
        t = min(t + max(float(step), MIN_STEP_MIN), t_b)
"""


def _compile_kernels(dec, real):
    """Compile the kernel source with `dec`; F casts every geometric quantity to `real` (float64 on the
    CPU, float32 on the GPU, where double precision runs at 1/64 speed). Times stay float64."""
    ns = dict(math=math, DEC=dec, F=real, KNOT_MIN=KNOT_MIN, MIN_STEP_MIN=MIN_STEP_MIN, TOL_MIN=TOL_MIN,
              R2D=180.0 / math.pi, D2R=math.pi / 180.0)
    exec(compile(_KERNEL_SRC, "<step14 kernels>", "exec"), ns)
    return ns


_CPU = _compile_kernels(njit(fastmath=True), float)
_frame, _body, _g, _solve_body, _needed_one = (_CPU[k] for k in ("_frame", "_body", "_g", "_solve_body", "_needed_one"))


@njit(parallel=True, fastmath=True)
def _solve_cells_cpu(lat, lon, height_m, hor_i16, scale, sc, sw, slr, sla, ec_, ew, elr, ela, t_a, t_b, lim, res):
    for p in prange(lat.shape[0]):
        row = res[p]
        if hor_i16[p, 0] == -32768:
            for k in range(12):
                row[k] = np.nan
            continue
        f = _frame(lat[p], lon[p], height_m[p])
        _solve_body(sc, sw, slr, sla, f[12], t_a, t_b, f, hor_i16[p], scale, lim[0], lim[1], row, 0)
        if row[5] == 1.0:
            for k in range(6, 12):  # already failed on the Sun; Earth not needed
                row[k] = np.nan
            continue
        _solve_body(ec_, ew, elr, ela, f[12], t_a, t_b, f, hor_i16[p], scale, lim[2], lim[3], row, 6)


@njit(parallel=True, fastmath=True)
def _needed_azimuths_cpu(lat, lon, height_m, lo_deg, hi_deg, coef, omega, t_a, t_b, out):
    for p in prange(lat.shape[0]):
        f = _frame(lat[p], lon[p], height_m[p])
        _needed_one(f, lo_deg[p] - AZ_BAND_MARGIN, hi_deg[p] + AZ_BAND_MARGIN, coef, omega, t_a, t_b, out[p])


# ---------------------------------------------------------------- GPU (NVIDIA, numba-cuda)
# One thread per cell, double precision (results match the CPU to rounding; this part is light, so
# float64 costs little even on GPUs with slow float64). Built on first use.
BACKEND = "cpu"
_GPU = {}


def _gpu():
    if _GPU:
        return _GPU
    from numba import float32 as _f32
    ns = _compile_kernels(cuda.jit(device=True), _f32)
    frame, solve_body, needed_one = ns["_frame"], ns["_solve_body"], ns["_needed_one"]
    nan = math.nan

    @cuda.jit
    def solve_k(lat, lon, height_m, hor_i16, scale, sc, sw, slr, sla, ec_, ew, elr, ela, t_a, t_b, lim, res):
        p = cuda.grid(1)
        if p >= lat.shape[0]:
            return
        row = res[p]
        if hor_i16[p, 0] == -32768:
            for k in range(12):
                row[k] = nan
            return
        f = frame(lat[p], lon[p], height_m[p])
        solve_body(sc, sw, slr, sla, f[12], t_a, t_b, f, hor_i16[p], scale, lim[0], lim[1], row, 0)
        if row[5] == 1.0:
            for k in range(6, 12):
                row[k] = nan
            return
        solve_body(ec_, ew, elr, ela, f[12], t_a, t_b, f, hor_i16[p], scale, lim[2], lim[3], row, 6)

    @cuda.jit
    def needed_k(lat, lon, height_m, lo_deg, hi_deg, coef, omega, t_a, t_b, margin, out):
        p = cuda.grid(1)
        if p >= lat.shape[0]:
            return
        f = frame(lat[p], lon[p], height_m[p])
        needed_one(f, lo_deg[p] - margin, hi_deg[p] + margin, coef, omega, t_a, t_b, out[p])

    expand_dev = cuda.jit(device=True)(S15._expand_py)

    @cuda.jit
    def expand_k(idx, lo, narcs, arcs, values, offsets, out):
        q = cuda.grid(1)
        if q >= idx.shape[0]:
            return
        c = idx[q]
        expand_dev(lo[c], narcs[c], arcs[c], values, offsets[c], out[q])

    _GPU.update(cuda=cuda, solve=solve_k, needed=needed_k, expand=expand_k, coef={}, bands=OrderedDict())
    return _GPU


GPU_HEADROOM = 4e9  # bytes left free on the GPU for a chunk's solve when keeping reduced bands resident


def _dev_band(store, a):
    """A reduced band's arrays on the GPU, uploaded once and kept (least recently used ones are
    dropped only when the GPU is short of memory, e.g. several API workers holding the Moon)."""
    g = _gpu()
    cuda = g["cuda"]
    key = (str(store.folder), a)
    bands = g["bands"]
    if key in bands:
        bands.move_to_end(key)
        return bands[key]
    host = store._reduced(a)
    need = sum(v.nbytes for v in host.values())
    ctx = cuda.current_context()
    while bands and ctx.get_memory_info()[0] < need + GPU_HEADROOM:
        bands.popitem(last=False)
        ctx.deallocations.clear()
    bands[key] = {k: cuda.to_device(np.ascontiguousarray(v)) for k, v in host.items()}
    return bands[key]


def _expand_gpu(store, a, idx):
    """(n, 360) int16 skylines of band cells idx, rebuilt on the GPU; stays there (device array)."""
    g = _gpu()
    cuda = g["cuda"]
    b = _dev_band(store, a)
    d_idx = cuda.to_device(np.ascontiguousarray(idx, dtype=np.int64))
    out = cuda.device_array((idx.size, S13.N_AZ), dtype=np.int16)
    threads = 128
    g["expand"][(idx.size + threads - 1) // threads, threads](d_idx, b["lo"], b["narcs"], b["arcs"], b["values"],
                                                               b["offsets"], out)
    return out


def _dev_coef(g, coef):
    key = id(coef)
    if key not in g["coef"]:
        while len(g["coef"]) >= 32:  # bounded: one entry per body per window seen (tracks are cached)
            g["coef"].pop(next(iter(g["coef"])))
        g["coef"][key] =(coef, g["cuda"].to_device(np.ascontiguousarray(coef, dtype=np.float32)))
    return g["coef"][key][1]


def solve_cells(lat, lon, height_m, hor_i16, scale, sun, earth, t_a, t_b, lim, res):
    """hor_i16 (n, k): k = 360 for real skylines, 1 for a flat skyline. lim = [sun max_down, sun min_up,
    earth max_down, earth min_up]; NO_LIMIT / -1 to disable early stopping.
    res (n, 12): sun [frac, longest_min, n_dark, evals, cross, stopped], earth [same]."""
    n = lat.shape[0]
    if n == 0:
        return
    on_device = hasattr(hor_i16, "__cuda_array_interface__")  # rebuilt on the GPU (reduced skylines)
    if on_device and BACKEND != "cuda":
        hor_i16 = hor_i16.copy_to_host()
        on_device = False
    if not on_device:
        hor_i16 = np.ascontiguousarray(hor_i16, dtype=np.int16)
    if BACKEND != "cuda":
        _solve_cells_cpu(lat, lon, height_m, hor_i16, scale, sun[0], *sun[1:], earth[0], *earth[1:], t_a, t_b, lim, res)
        return
    g = _gpu()
    cuda = g["cuda"]
    d = [cuda.to_device(np.ascontiguousarray(x, dtype=np.float32)) for x in (lat, lon, height_m)]
    d_res = cuda.device_array((n, 12), dtype=np.float64)
    threads = 128
    g["solve"][(n + threads - 1) // threads, threads](
        d[0], d[1], d[2], hor_i16 if on_device else cuda.to_device(hor_i16), np.float32(scale), _dev_coef(g, sun[0]), *map(np.float32, sun[1:]),
        _dev_coef(g, earth[0]), *map(np.float32, earth[1:]), np.float64(t_a), np.float64(t_b),
        cuda.to_device(np.asarray(lim, dtype=np.float64)), d_res)
    res[:] = d_res.copy_to_host()


def needed_azimuths(lat, lon, height_m, lo_deg, hi_deg, coef, omega, t_a, t_b, out):
    """out[p, a] = True where the body's azimuth bin a (or a neighbour) is visited while its elevation is
    within the cell's skyline range +- AZ_BAND_MARGIN: the only skyline values the solver can need."""
    n = lat.shape[0]
    if n == 0:
        return
    if BACKEND != "cuda":
        _needed_azimuths_cpu(lat, lon, height_m, lo_deg, hi_deg, coef, omega, t_a, t_b, out)
        return
    g = _gpu()
    cuda = g["cuda"]
    d_out = cuda.to_device(out.view(np.uint8))
    threads = 128
    g["needed"][(n + threads - 1) // threads, threads](
        *(cuda.to_device(np.ascontiguousarray(x, dtype=np.float32)) for x in (lat, lon, height_m, lo_deg, hi_deg)),
        _dev_coef(g, coef), np.float32(omega), np.float64(t_a), np.float64(t_b), np.float32(AZ_BAND_MARGIN), d_out)
    out[:] = d_out.copy_to_host().view(np.bool_)


# ---------------------------------------------------------------- skyline sources
class Skylines:
    """Skylines and their summaries for grid cells from step 15 (prepared or reduced), step 13 (raw)
    or live. In prepared mode, step 15's uncompressed cache (out/horizons_cache) is used for reads
    when present. Reduced (step 15 --reduce): only the bins the Sun/Earth can need are stored; full
    rows are rebuilt per read, on the GPU for chunks (kept there for the solve), on the CPU for a few
    cells. Results are the same as with the full skylines (see step 15)."""

    GPU_MIN_CELLS = 1024  # fewer cells are rebuilt on the CPU (one site, top sites)

    def __init__(self, mode: str, folder: Path | None = None, cache_dir: Path | None = None):
        self.mode = mode
        self.folder = folder or {"prepared": S15.DST_DIR, "reduced": S15.REDUCED_DIR}.get(mode, S13.OUT_DIR)
        self.cache = {}
        self._red = {}
        cd = cache_dir or S15.CACHE_DIR
        self.npy = cd if (mode == "prepared" and any(cd.glob("sky_r*.npy"))) else None
        self._mm = {}

    def _memmap(self, a):
        if a not in self._mm:
            p = S15.cache_path(self.npy, a)
            if not p.exists():
                raise SystemExit(f"missing {p} (run step 15 --cache)")
            self._mm[a] = np.load(p, mmap_mode="r")
        return self._mm[a]

    def _band(self, row: int) -> int:
        return (row // S13.BAND_ROWS) * S13.BAND_ROWS

    def _reduced(self, a):
        if a not in self._red:
            if not S15.reduced_band_done(self.folder, a):
                raise SystemExit(f"missing reduced skylines {S15.reduced_band_dir(self.folder, a)} (run step 15 --reduce)")
            self._red[a] = S15.load_reduced_band(self.folder, a)
        return self._red[a]

    def has_band(self, a) -> bool:
        if self.mode == "reduced":
            return S15.reduced_band_done(self.folder, a)
        if self.mode == "prepared":
            return S15.az_path(self.folder, a).exists()
        if self.mode == "raw":
            return (self.folder / f"horizons_32ppd_r{a:04d}.tif").exists()
        return True

    def _band_idx(self, r0, r1, c0, c1, sel=None):
        a = self._band(r0)
        w = c1 - c0
        if sel is None:
            return (np.arange(r0 - a, r1 - a)[:, None] * S13.W + np.arange(c0, c1)[None, :]).ravel()
        sel = np.asarray(sel)
        return (r0 - a + sel // w) * S13.W + c0 + sel % w

    def _path(self, kind, a):
        if self.mode == "prepared":
            p = S15.az_path(self.folder, a) if kind == "az" else S15.summary_path(self.folder, a)
        else:
            p = self.folder / f"horizons_32ppd_r{a:04d}.tif"
        if not p.exists():
            raise SystemExit(f"missing {p} ({'run step 15' if self.mode == 'prepared' else 'step 13 output'}; "
                             f"--live computes skylines on the spot for small regions)")
        return p

    def _live(self, r0, r1, c0, c1):
        key = (r0, r1, c0, c1)
        if key not in self.cache:
            rows = np.repeat(np.arange(r0, r1), c1 - c0)
            cols = np.tile(np.arange(c0, c1), r1 - r0)
            lat, lon = S13.cell_latlon(rows, cols)
            self.cache = {k: v for k, v in self.cache.items() if not isinstance(k, tuple)}
            self.cache[key] = S13.to_int16(S13.horizons_cpu(TERRAIN(), lat, lon, S13.N_AZ, S13.MAX_DIST_M, S13.CELL_M))
        return self.cache[key]

    def full_reads_only(self, r0) -> bool:
        """True when a band is stored pixel-interleaved (or raw/live/cache/reduced): every read returns all azimuths."""
        if self.mode != "prepared" or self.npy is not None:
            return True
        a = self._band(r0)
        if a not in self.cache:
            with rasterio.open(self._path("az", a)) as ds:
                self.cache[a] = ds.interleaving is not None and ds.interleaving.name.lower() == "pixel"
        return self.cache[a]

    def summary(self, r0, r1, c0, c1):
        """(lowest, highest) skyline value, int16 0.01 deg, flattened row-major over the window."""
        if self.mode == "live":
            h = self._live(r0, r1, c0, c1)
            nod = (h == S13.HORIZON_NODATA).any(1)
            return np.where(nod, S13.HORIZON_NODATA, h.min(1)), np.where(nod, S13.HORIZON_NODATA, h.max(1))
        a = self._band(r0)
        if self.mode == "reduced":
            b = self._reduced(a)
            i = self._band_idx(r0, r1, c0, c1)
            return np.asarray(b["lo"][i]), np.asarray(b["hi"][i])
        if self.mode == "raw":
            h = self.read(r0, r1, c0, c1)
            nod = (h == S13.HORIZON_NODATA).any(1)
            return np.where(nod, S13.HORIZON_NODATA, h.min(1)), np.where(nod, S13.HORIZON_NODATA, h.max(1))
        with rasterio.open(self._path("summary", a)) as ds:
            s = ds.read(window=Window(c0, r0 - a, c1 - c0, r1 - r0))
        return s[0].ravel(), s[1].ravel()

    def read(self, r0, r1, c0, c1, az_mask=None, fill=None, sel=None):
        """(n, 360) int16 skylines for the window's cells (or only the cells `sel`, flattened indices);
        with az_mask, only those azimuths are read and the others take the nearest read azimuth."""
        if self.mode == "live":
            h = self._live(r0, r1, c0, c1)
            return h if sel is None else np.ascontiguousarray(h[sel])
        a = self._band(r0)
        if self.mode == "reduced":  # az_mask/fill are irrelevant: whole rows are rebuilt from what is stored
            idx = self._band_idx(r0, r1, c0, c1, sel)
            if BACKEND == "cuda" and idx.size >= self.GPU_MIN_CELLS:
                return _expand_gpu(self, a, idx)
            b = self._reduced(a)
            out = np.empty((idx.size, S13.N_AZ), dtype=np.int16)
            S15.expand_cells(idx.astype(np.int64), b["lo"], b["narcs"], b["arcs"], b["offsets"], b["values"], out)
            return out
        if self.npy is not None:  # uncompressed cache: gather the wanted cells' 360 values directly
            mm = self._memmap(a)
            w = c1 - c0
            if sel is None:
                return np.ascontiguousarray(mm[r0 - a:r1 - a, c0:c1, :]).reshape(-1, S13.N_AZ)
            sel = np.asarray(sel)
            return np.ascontiguousarray(mm[r0 - a + sel // w, c0 + sel % w, :])
        win = Window(c0, r0 - a, c1 - c0, r1 - r0)
        n = (r1 - r0) * (c1 - c0)
        full = self.mode == "raw" or az_mask is None or az_mask.sum() > 300
        if full or self.full_reads_only(r0):
            with rasterio.open(self._path("az" if self.mode == "prepared" else "raw", a)) as ds:
                h = ds.read(window=win).reshape(S13.N_AZ, n)
            return np.ascontiguousarray((h if sel is None else h[:, sel]).T)
        idx = np.nonzero(az_mask)[0]
        if not idx.size:
            f = fill if sel is None else fill[sel]
            return np.repeat(f[:, None], S13.N_AZ, axis=1).astype(np.int16)
        with rasterio.open(self._path("az", a)) as ds:
            got = ds.read((idx + 1).tolist(), window=win).reshape(idx.size, n)
        got = (got if sel is None else got[:, sel]).T
        # azimuths not read take the value of the nearest azimuth that was: real skyline values, so
        # no artificial steep edges (which would only shrink the solver's steps), and the body never
        # meets the skyline at those azimuths (that is how the set was chosen)
        az = np.arange(S13.N_AZ)
        d = np.abs(az[:, None] - idx[None, :])
        nearest = np.argmin(np.minimum(d, S13.N_AZ - d), axis=1)
        return np.ascontiguousarray(got[:, nearest])


_TERRAIN = None


def TERRAIN():
    global _TERRAIN
    if _TERRAIN is None:
        _TERRAIN = S13.load_terrain()
    return _TERRAIN


_LANDABLE = {}


def landable_ok(r0, r1, c0, c1, max_slope):
    """True where the cell has at least one 59/60 m pixel at or below a limit >= max_slope (conservative).
    The chosen band of the mask is read once per query and kept in memory (66 M bytes)."""
    if max_slope is None:
        return np.ones((r1 - r0) * (c1 - c0), dtype=bool)
    limits = [s for s in S15.SLOPE_LIMITS if s >= max_slope]
    if not limits:
        return np.ones((r1 - r0) * (c1 - c0), dtype=bool)
    if not S15.LANDABLE.exists():
        raise SystemExit(f"--max-slope needs {S15.LANDABLE}: run steps/15_prepare_horizons.py --landable")
    band = S15.SLOPE_LIMITS.index(limits[0]) + 1
    if band not in _LANDABLE:
        with rasterio.open(S15.LANDABLE) as ds:
            v = ds.read(band)
        _LANDABLE.clear()
        _LANDABLE[band] = (v > 0) & (v != 255)
    return _LANDABLE[band][r0:r1, c0:c1].ravel()


# ---------------------------------------------------------------- cascade
def limits_of(a):
    lim = np.array([NO_LIMIT, -1.0, NO_LIMIT, -1.0])
    if a.max_dark_h is not None:
        lim[0] = a.max_dark_h * 60
    if a.min_sun is not None:
        lim[1] = a.min_sun
    if a.max_blackout_h is not None:
        lim[2] = a.max_blackout_h * 60
    if a.min_earth is not None:
        lim[3] = a.min_earth
    return lim


def meets(res, lim):
    """Constraints on solver output (n, 12); NaN Earth (skipped after a Sun failure) counts as failing."""
    ok = np.isfinite(res[:, 0])
    if lim[0] < NO_LIMIT:
        ok &= res[:, 1] <= lim[0]
    if lim[1] > -1:
        ok &= res[:, 0] >= lim[1]
    if lim[2] < NO_LIMIT:
        ok &= res[:, 7] <= lim[2]
    if lim[3] > -1:
        ok &= res[:, 6] >= lim[3]
    return ok & (res[:, 5] != 1) & ~(res[:, 11] == 1)


def grid_rc(r0, r1, c0, c1, stride=1):
    """Rows and columns of the cells solved in [r0, r1) x [c0, c1): all of them (stride 1), or the
    centre cell of each stride x stride block of the global grid (a coarser map whose cells are
    still exact 1 km cells with their own skylines)."""
    if stride == 1:
        return np.arange(r0, r1), np.arange(c0, c1)
    off = stride // 2
    rr = np.arange(-(-(r0 - off) // stride) * stride + off, r1, stride)
    cc = np.arange(-(-(c0 - off) // stride) * stride + off, c1, stride)
    # a window thinner than a block keeps all its cells along that axis
    return (rr if rr.size else np.arange(r0, r1)), (cc if cc.size else np.arange(c0, c1))


def solve_chunk(store, r0, r1, c0, c1, tracks, t_a, t_b, lim, max_slope, cascade=True, stats=None, stride=1):
    """Decide every cell of a window (or, with stride > 1, the grid_rc cells of it, row-major).
    Returns lat, lon, out (n, 5 = BANDS), exact res (n, 12) or NaN."""
    rr, cc = grid_rc(r0, r1, c0, c1, stride)
    rows = np.repeat(rr, cc.size)
    cols = np.tile(cc, rr.size)
    sel = (rows - r0) * (c1 - c0) + (cols - c0) if stride > 1 else None  # cells within the full window
    if stride > 1 and cascade:
        raise ValueError("the cascade works on full windows (stride 1)")
    lat, lon = S13.cell_latlon(rows, cols)
    hgt = TERRAIN()[rows, cols].astype(np.float64)
    n = rows.size
    out = np.full((n, len(BANDS)), np.nan, dtype=np.float32)
    exact = np.full((n, 12), np.nan)
    sun, earth = tracks
    have_limits = lim[0] < NO_LIMIT or lim[1] > -1 or lim[2] < NO_LIMIT or lim[3] > -1
    todo = landable_ok(r0, r1, c0, c1, max_slope)
    if sel is not None:
        todo = todo[sel]
    out[~todo, 4] = 0
    t0 = time.perf_counter()
    if cascade and have_limits:
        lo, hi = store.summary(r0, r1, c0, c1)
        valid = lo != S13.HORIZON_NODATA
        out[~valid, 4] = np.nan
        todo &= valid
        idx = np.nonzero(todo)[0]
        no_stop = np.array([NO_LIMIT, -1.0, NO_LIMIT, -1.0])
        opt = np.empty((idx.size, 12))
        pes = np.empty((idx.size, 12))
        solve_cells(lat[idx], lon[idx], hgt[idx], lo[idx, None], S13.HORIZON_SCALE, sun.args(), earth.args(), t_a, t_b, lim, opt)
        solve_cells(lat[idx], lon[idx], hgt[idx], hi[idx, None], S13.HORIZON_SCALE, sun.args(), earth.args(), t_a, t_b, no_stop, pes)
        fail_b = ~meets(opt, lim)
        pass_b = meets(pes, lim) & ~fail_b
        out[idx[fail_b], 4] = 1
        out[idx[pass_b], 4] = 2
        for col, k in ((0, 0), (1, 1), (2, 6), (3, 7)):
            out[idx[pass_b], col] = pes[pass_b, k] / (60 if k in (1, 7) else 1)
        und = idx[~fail_b & ~pass_b]
        if stats is not None:
            stats["bound_fail"] += int(fail_b.sum())
            stats["bound_pass"] += int(pass_b.sum())
            stats["t_bounds"] += time.perf_counter() - t0
        # azimuths the undecided cells can need, for either body
        t1 = time.perf_counter()
        mask = np.zeros((und.size, 360), dtype=np.bool_)
        if store.full_reads_only(r0):
            mask[:] = True  # pixel-interleaved band: all azimuths come in one read anyway
        elif und.size:
            lo_d = lo[und] * S13.HORIZON_SCALE
            hi_d = hi[und] * S13.HORIZON_SCALE
            needed_azimuths(lat[und], lon[und], hgt[und], lo_d, hi_d, sun.coef, sun.omega, t_a, t_b, mask)
            needed_azimuths(lat[und], lon[und], hgt[und], lo_d, hi_d, earth.coef, earth.omega, t_a, t_b, mask)
        az_mask = mask.any(0)
        if stats is not None:
            stats["t_azimuths"] += time.perf_counter() - t1
            stats["az_read"] += int(az_mask.sum()) if und.size else 0
            stats["chunks"] += 1
        fill = lo
    else:
        und = np.nonzero(todo)[0]
        az_mask = None
        fill = None
    if und.size:
        t2 = time.perf_counter()
        hor_und = store.read(r0, r1, c0, c1, az_mask, fill, sel=und if sel is None else sel[und])
        if stats is not None:
            stats["t_read"] += time.perf_counter() - t2
        t3 = time.perf_counter()
        res = np.empty((und.size, 12))
        solve_cells(lat[und], lon[und], hgt[und], hor_und, S13.HORIZON_SCALE,
                    sun.args(), earth.args(), t_a, t_b, lim if cascade else np.array([NO_LIMIT, -1.0, NO_LIMIT, -1.0]), res)
        ok = meets(res, lim) if have_limits else np.isfinite(res[:, 0])
        stopped = (res[:, 5] == 1) | (res[:, 11] == 1)
        dec = np.where(ok, 3, np.where(stopped, 5, 4))
        dec[~np.isfinite(res[:, 0])] = -1
        out[und, 4] = np.where(dec >= 0, dec, np.nan)
        full = ~stopped & np.isfinite(res[:, 0])
        exact[und[full]] = res[full]
        for col, k in ((0, 0), (1, 1), (2, 6), (3, 7)):
            out[und[full], col] = res[full, k] / (60 if k in (1, 7) else 1)
        if stats is not None:
            stats["full"] += int(und.size)
            stats["stopped"] += int(stopped.sum())
            stats["t_solve"] += time.perf_counter() - t3
            stats["evals"] += float(np.nansum(res[:, 3]) + np.nansum(res[:, 9]))
    return lat, lon, out, exact


@njit(parallel=True, cache=True)
def _gather_values(idx, offsets, values, new_off, out):
    for q in prange(idx.shape[0]):
        s = offsets[idx[q]]
        d = new_off[q]
        for j in range(new_off[q + 1] - d):
            out[d + j] = values[s + j]


class GridSkylines:
    """The reduced skylines of only the global grid_rc(stride) cells (the map grid): ~1/stride^2 of the
    data, so every API worker can keep all of it on the GPU (~0.4 GB at stride 5 instead of 10.5 GB)."""

    def __init__(self, store, stride):
        self.stride = stride
        self.off = stride // 2
        self.rr, self.cc = grid_rc(0, S13.H, 0, S13.W, stride)
        self.bands = {}
        self.dev = {}
        for a in range(0, S13.H, S13.BAND_ROWS):
            br = self.rr[(self.rr >= a) & (self.rr < a + S13.BAND_ROWS)]
            if not br.size or not store.has_band(a):
                continue
            b = store._reduced(a)
            idx = ((br - a)[:, None] * S13.W + self.cc[None, :]).ravel().astype(np.int64)
            narcs = np.asarray(b["narcs"][idx])
            arcs = np.ascontiguousarray(b["arcs"][idx])
            counts = np.zeros(idx.size, np.int64)
            for k in range(arcs.shape[1]):
                counts += np.where(narcs > k, arcs[:, k, 1], 0)
            new_off = np.zeros(idx.size + 1, np.int64)
            np.cumsum(counts, out=new_off[1:])
            vals = np.empty(int(new_off[-1]), np.int16)
            _gather_values(idx, np.asarray(b["offsets"]).astype(np.int64), b["values"], new_off, vals)
            self.bands[a] = {"lo": np.asarray(b["lo"][idx]), "narcs": narcs, "arcs": arcs,
                             "offsets": new_off, "values": vals, "row0": int(br[0])}

    def on_grid(self, rows, cols) -> bool:
        return bool(((rows - self.off) % self.stride == 0).all() and ((cols - self.off) % self.stride == 0).all())

    def device(self, a):
        if a not in self.dev:
            cuda = _gpu()["cuda"]
            self.dev[a] = {k: cuda.to_device(v) for k, v in self.bands[a].items() if k != "row0"}
        return self.dev[a]

    def upload_all(self):
        for a in self.bands:
            self.device(a)

    def index(self, a, rows, cols):
        """Positions of grid cells (rows, cols in band a) in this band's arrays."""
        return (rows - self.bands[a]["row0"]) // self.stride * self.cc.size + (cols - self.off) // self.stride

    def nbytes(self) -> int:
        return sum(v.nbytes for b in self.bands.values() for k, v in b.items() if k != "row0")


def grid_store(store, stride):
    """The GridSkylines of a reduced store, built once per store and stride."""
    grids = store.__dict__.setdefault("_grids", {})
    if stride not in grids:
        grids[stride] = GridSkylines(store, stride)
    return grids[stride]


def solve_grid(store, r0, r1, c0, c1, stride, tracks, t_a, t_b):
    """Exact metrics for the grid_rc cells of a region (no limits, nothing stopped early), row-major:
    rows, cols, lat, lon, out (n, 4) float32 = sun lit fraction, longest dark h, earth visible
    fraction, longest blackout h (NaN where the skyline is unknown). With reduced skylines on the GPU
    all cells are rebuilt into one buffer and solved in one launch (no per-band round trips);
    otherwise band by band with solve_chunk. Same kernels and inputs either way, same numbers."""
    rr, cc = grid_rc(r0, r1, c0, c1, stride)
    rows = np.repeat(rr, cc.size)
    cols = np.tile(cc, rr.size)
    lat, lon = S13.cell_latlon(rows, cols)
    n = rows.size
    nolim = np.array([NO_LIMIT, -1.0, NO_LIMIT, -1.0])
    grid = grid_store(store, stride) if (BACKEND == "cuda" and store.mode == "reduced" and stride > 1) else None
    if grid is not None and n >= Skylines.GPU_MIN_CELLS and grid.on_grid(rr, cc):
        g = _gpu()
        cuda = g["cuda"]
        d_hor = cuda.device_array((n, S13.N_AZ), dtype=np.int16)
        threads = 128
        for a in range((int(rr[0]) // S13.BAND_ROWS) * S13.BAND_ROWS, int(rr[-1]) + 1, S13.BAND_ROWS):
            k0, k1 = int(np.searchsorted(rr, a)) * cc.size, int(np.searchsorted(rr, a + S13.BAND_ROWS)) * cc.size
            if k1 == k0:
                continue
            b = grid.device(a)
            idx = cuda.to_device(grid.index(a, rows[k0:k1], cols[k0:k1]).astype(np.int64))
            g["expand"][(k1 - k0 + threads - 1) // threads, threads](idx, b["lo"], b["narcs"], b["arcs"], b["values"],
                                                                     b["offsets"], d_hor[k0:k1])
        res = np.empty((n, 12))
        solve_cells(lat, lon, TERRAIN()[rows, cols].astype(np.float64), d_hor, S13.HORIZON_SCALE,
                    tracks[0].args(), tracks[1].args(), t_a, t_b, nolim, res)
        out = np.full((n, 4), np.nan, dtype=np.float32)
        full = (res[:, 5] != 1) & (res[:, 11] != 1) & np.isfinite(res[:, 0])
        for col, k in ((0, 0), (1, 1), (2, 6), (3, 7)):
            out[full, col] = res[full, k] / (60 if k in (1, 7) else 1)
        return rows, cols, lat, lon, out
    out = np.empty((n, 4), dtype=np.float32)
    for ra, rb in chunks(r0, r1):
        k0, k1 = np.searchsorted(rr, ra), np.searchsorted(rr, rb)
        if k1 == k0:
            continue
        _, _, o, _ = solve_chunk(store, ra, rb, c0, c1, tracks, t_a, t_b, nolim, None, False, None, stride=stride)
        out[k0 * cc.size:k1 * cc.size] = o[:, :4]
    return rows, cols, lat, lon, out


# ---------------------------------------------------------------- long-term map (--long-term)
LONG_TERM_START = datetime(2026, 1, 1, tzinfo=timezone.utc)
LONG_TERM_DAYS = 6798.38   # one lunar nodal cycle (18.61 y): the Moon's orbit plane, and with it the
                           # Sun's and Earth's paths in the Moon's sky, return to the same geometry
LONG_TERM_STRIDE = 5       # the map grid (grid_rc): one exact 1 km cell per 5 x 5 block
LONG_TERM_DIR = OUT_DIR / "long_term"
LONG_TERM_BANDS = ["sun_lit_fraction", "sun_longest_dark_h", "earth_visible_fraction", "earth_longest_blackout_h"]


def long_term_path(folder: Path = LONG_TERM_DIR) -> Path:
    return folder / f"long_term_{LONG_TERM_START:%Y%m%d}_{LONG_TERM_DAYS:g}d_s{LONG_TERM_STRIDE}.npy"


def mode_long_term(store, folder: Path = LONG_TERM_DIR, rows=None):
    """Every map-grid cell over one lunar nodal cycle: lit / Earth-visible fraction of the whole span and
    the longest darkness / blackout anywhere in it. One band at a time, each saved as it finishes
    (resumable); then assembled into one (grid rows, grid cols, 4) float32 array + a JSON of metadata."""
    import json
    start = LONG_TERM_START
    end = start + timedelta(days=LONG_TERM_DAYS)
    folder.mkdir(parents=True, exist_ok=True)
    parts = folder / "parts"
    parts.mkdir(exist_ok=True)
    t0 = time.monotonic()
    tracks = body_tracks(start, end)
    t_a = (start - tracks[0].t0).total_seconds() / 60
    t_b = (end - tracks[0].t0).total_seconds() / 60
    print(f"long-term window {start:%Y-%m-%d} + {LONG_TERM_DAYS:g} d, tracks in {time.monotonic() - t0:.0f} s; "
          f"rate bounds Sun {tracks[0].omega:.2e}, Earth {tracks[1].omega:.2e} deg/min", flush=True)
    rr, cc = grid_rc(0, S13.H, 0, S13.W, LONG_TERM_STRIDE)
    bands = list(range(0, S13.H, S13.BAND_ROWS)) if rows is None else [a for a in range(0, S13.H, S13.BAND_ROWS)
                                                                       if rows[0] <= a < rows[1]]
    for a in bands:
        part = parts / f"r{a:04d}.npy"
        if part.exists():
            continue
        x = time.monotonic()
        _, _, _, _, out = solve_grid(store, a, a + S13.BAND_ROWS, 0, S13.W, LONG_TERM_STRIDE, tracks, t_a, t_b)
        np.save(part.with_suffix(".partial.npy"), out)
        part.with_suffix(".partial.npy").replace(part)
        print(f"  r{a:04d}: {out.shape[0]:,} cells in {time.monotonic() - x:.0f} s ({time.monotonic() - t0:.0f} s total)",
              flush=True)
    if rows is not None:
        return
    full = np.concatenate([np.load(parts / f"r{a:04d}.npy") for a in range(0, S13.H, S13.BAND_ROWS)])
    full = full.reshape(rr.size, cc.size, len(LONG_TERM_BANDS))
    path = long_term_path(folder)
    np.save(path.with_suffix(".partial.npy"), full)
    path.with_suffix(".partial.npy").replace(path)
    path.with_suffix(".json").write_text(json.dumps({
        "start_utc": start.isoformat(), "end_utc": end.isoformat(), "days": LONG_TERM_DAYS, "stride": LONG_TERM_STRIDE,
        "bands": LONG_TERM_BANDS, "grid_rows": [int(rr[0]), int(rr[-1]), LONG_TERM_STRIDE],
        "grid_cols": [int(cc[0]), int(cc[-1]), LONG_TERM_STRIDE],
        "note": "fractions over the whole span; longest periods are the longest anywhere in the span"}, indent=1))
    print(f"{full.shape[0] * full.shape[1]:,} cells in {time.monotonic() - t0:.0f} s -> {path}")


# ---------------------------------------------------------------- modes
def parse_time(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "")).replace(tzinfo=timezone.utc)


def region(a):
    lat0, lat1 = sorted(float(v) for v in a.lat.split(",")) if a.lat else (-90.0, 90.0)
    lon0, lon1 = sorted(float(v) for v in a.lon.split(",")) if a.lon else (-180.0, 180.0)
    r0, r1 = int((90 - lat1) * S13.PPD), min(S13.H, int(math.ceil((90 - lat0) * S13.PPD)))
    c0, c1 = int((lon0 + 180) * S13.PPD), min(S13.W, int(math.ceil((lon1 + 180) * S13.PPD)))
    return r0, r1, c0, c1


def chunks(r0, r1, rows_per=None):
    """Row chunks that never cross a step 13 band boundary (whole bands on the GPU, 16 rows on the CPU)."""
    rows_per = rows_per or (S13.BAND_ROWS if BACKEND == "cuda" else 16)
    r = r0
    while r < r1:
        e = min(r1, r + rows_per, (r // S13.BAND_ROWS + 1) * S13.BAND_ROWS)
        yield r, e
        r = e


def new_stats():
    return dict(bound_fail=0, bound_pass=0, full=0, stopped=0, chunks=0, az_read=0, evals=0.0,
                t_bounds=0.0, t_azimuths=0.0, t_read=0.0, t_solve=0.0)


def mode_map(a, start, end, store):
    r0, r1, c0, c1 = region(a)
    Hh, Ww = r1 - r0, c1 - c0
    t0 = time.monotonic()
    tracks = body_tracks(start, end)
    t_a, t_b = (start - tracks[0].t0).total_seconds() / 60, (end - tracks[0].t0).total_seconds() / 60
    lim = limits_of(a)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    path = OUT_DIR / f"window_{start:%Y%m%dT%H%M}_{a.days:g}d{'_live' if store.mode == 'live' else ''}.tif"
    from rasterio.crs import CRS
    from rasterio.transform import from_origin
    profile = dict(driver="GTiff", width=Ww, height=Hh, count=len(BANDS), dtype="float32", crs=CRS.from_proj4(S13.GEO_WKT),
                   transform=from_origin(-180 + c0 / S13.PPD, 90 - r0 / S13.PPD, 1 / S13.PPD, 1 / S13.PPD),
                   nodata=np.nan, tiled=True, blockxsize=256, blockysize=256, compress="zstd", predictor=3,
                   bigtiff="if_safer")
    st = new_stats()
    passing = []
    with rasterio.open(path, "w", **profile) as dst:
        for b, name in enumerate(BANDS, 1):
            dst.set_band_description(b, name)
        dst.update_tags(start=start.isoformat(), end=end.isoformat(), min_sun=str(a.min_sun), max_dark_h=str(a.max_dark_h),
                        min_earth=str(a.min_earth), max_blackout_h=str(a.max_blackout_h), max_slope=str(a.max_slope),
                        decisions="; ".join(f"{k}={v}" for k, v in DECISIONS.items()),
                        note="metrics are exact for decision 3/4, guaranteed bounds for 2 (lit at least, dark at most), "
                             "absent otherwise")
        for ra, rb in chunks(r0, r1):
            lat, lon, out, _ = solve_chunk(store, ra, rb, c0, c1, tracks, t_a, t_b, lim, a.max_slope, True, st)
            dst.write(out.T.reshape(len(BANDS), rb - ra, Ww), window=Window(0, ra - r0, Ww, rb - ra))
            p = np.nonzero((out[:, 4] == 2) | (out[:, 4] == 3))[0]
            passing += [(out[i, 0], -out[i, 1], lat[i], lon[i]) for i in p]
            done = (rb - r0) / Hh
            el = time.monotonic() - t0
            print(f"\r  {100 * done:5.1f}%  {el:6.0f} s  eta {el / done - el:6.0f} s  passing {len(passing):,}", end="", flush=True)
    n = Hh * Ww
    print(f"\n{n:,} cells in {time.monotonic() - t0:.0f} s -> {path}")
    excluded = n - st['bound_fail'] - st['bound_pass'] - st['full']
    print(f"  decided without reading skylines: slope mask/no data {excluded:,}, optimistic bound fails "
          f"{st['bound_fail']:,}, guaranteed passes {st['bound_pass']:,}; full solve {st['full']:,} "
          f"({st['stopped']:,} stopped early)")
    if st["chunks"]:
        print(f"  azimuths read per chunk: {st['az_read'] / st['chunks']:.0f} of 360 on average")
    print(f"  time: bounds {st['t_bounds']:.1f} s, azimuth sets {st['t_azimuths']:.1f} s, reading {st['t_read']:.1f} s, "
          f"solving {st['t_solve']:.1f} s")
    top_sites(a, passing, tracks, t_a, t_b, store, path)


def top_sites(a, passing, tracks, t_a, t_b, store, path):
    """Re-solve the best passing cells exactly (full skylines) and keep sites --spacing-km apart."""
    passing.sort(reverse=True)
    picked = []
    lim = np.array([NO_LIMIT, -1.0, NO_LIMIT, -1.0])
    for lit_bound, _, la, lo in passing[: a.top * 20]:
        if any(_dist_km(la, lo, p[0], p[1]) < a.spacing_km for p in picked):
            continue
        r = min(S13.H - 1, int((90 - la) * S13.PPD))
        c = int(((lo + 180) % 360) * S13.PPD) % S13.W
        hor = store.read(r, r + 1, c, c + 1) if store.mode != "live" else S13.to_int16(
            S13.horizons_cpu(TERRAIN(), np.array([la]), np.array([lo]), S13.N_AZ, S13.MAX_DIST_M, S13.CELL_M))
        res = np.empty((1, 12))
        solve_cells(np.array([la]), np.array([lo]), np.array([float(TERRAIN()[r, c])]), np.ascontiguousarray(hor),
                    S13.HORIZON_SCALE, tracks[0].args(), tracks[1].args(), t_a, t_b, lim, res)
        picked.append((la, lo, res[0, 0], res[0, 1] / 60, res[0, 6], res[0, 7] / 60))
        if len(picked) >= a.top:
            break
    picked.sort(key=lambda s: (-s[2], s[3]))
    csv_path = path.with_suffix(".top.csv")
    with open(csv_path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["lat_deg", "lon_deg", "sun_lit_fraction", "sun_longest_dark_h", "earth_visible_fraction",
                    "earth_longest_blackout_h"])
        for s in picked:
            w.writerow([f"{s[0]:.4f}", f"{s[1]:.4f}", f"{s[2]:.4f}", f"{s[3]:.2f}", f"{s[4]:.4f}", f"{s[5]:.2f}"])
    for s in picked[:10]:
        print(f"  {s[0]:+8.3f} {s[1]:+9.3f}  sun {100 * s[2]:5.1f}%  longest dark {s[3]:6.1f} h  "
              f"earth {100 * s[4]:5.1f}%  longest blackout {s[5]:6.1f} h")
    print(f"top {len(picked)} sites ({a.spacing_km:g} km apart, exact) -> {csv_path}")


def _dist_km(la1, lo1, la2, lo2):
    p1, p2 = math.radians(la1), math.radians(la2)
    d = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lo2 - lo1) / 2) ** 2
    return 2 * 1737.4 * math.asin(math.sqrt(d))


def site_events(track, t_a, t_b, f, hor_deg):
    """Exact rise/set times for one site (Python loop over the same safe steps; for --site)."""
    events = []
    t = t_a
    g, e = _g(track.coef, t, *f[:12], hor_deg, 1.0)
    hmax, hmin = hor_deg.max(), hor_deg.min()
    smax = np.abs(np.diff(np.append(hor_deg, hor_deg[0]))).max()
    erate0 = track.lat_rate + f[12] * track.lon_rate
    ch = math.cos(math.radians(min(max(abs(hmax), abs(hmin)) + 1, 85)))
    lband = min(track.omega, erate0 / ch) + smax * track.omega / ch
    while t < t_b:
        ce = max(math.cos(math.radians(e)), 1e-6)
        rate = min(track.omega, erate0 / ce)
        step = (e - hmax) / rate if e > hmax else (hmin - e) / rate if e < hmin else abs(g) / lband
        t2 = min(t + max(step, MIN_STEP_MIN), t_b)
        g2, e2 = _g(track.coef, t2, *f[:12], hor_deg, 1.0)
        if (g2 >= 0) != (g >= 0):
            a_, b_ = t, t2
            for _ in range(40):
                m = 0.5 * (a_ + b_)
                if (_g(track.coef, m, *f[:12], hor_deg, 1.0)[0] >= 0) == (g >= 0):
                    a_ = m
                else:
                    b_ = m
            events.append((track.t0 + timedelta(minutes=0.5 * (a_ + b_)), "rise" if g2 >= 0 else "set"))
        t, g, e = t2, g2, e2
    return events


@njit(cache=True, parallel=True)
def first_contact(coef, omega, lon_rate, lat_rate, lat, lon, hgt, hor, scale, t_from, t_to, need, out):
    """Per cell: the first time >= t_from[c] (minutes) from which the body stays above the skyline for at
    least `need` minutes, and when it sets after that (both NaN when none before t_to; the set time is t_to
    when it stays up). Same safe steps and bisection as site_events, for many cells at once (Earth contact
    search, /mission/comms-route)."""
    n_az = hor.shape[1]
    for c in prange(lat.shape[0]):
        out[c, 0] = np.nan
        out[c, 1] = np.nan
        t = t_from[c]
        if not (t < t_to):
            continue
        f = _frame(lat[c], lon[c], hgt[c])
        h = hor[c]
        hmax = -90.0
        hmin = 90.0
        smax = 0.0
        for i in range(n_az):
            v = h[i] * scale
            hmax = max(hmax, v)
            hmin = min(hmin, v)
            smax = max(smax, abs(h[(i + 1) % n_az] - h[i]) * scale)
        erate0 = lat_rate + f[12] * lon_rate
        ch = math.cos(math.radians(min(max(abs(hmax), abs(hmin)) + 1.0, 85.0)))
        lband = min(omega, erate0 / ch) + smax * omega / ch
        g, e = _g(coef, t, f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8], f[9], f[10], f[11], h, scale)
        start = t if g >= 0 else -1.0
        found = -1.0
        while t < t_to:
            ce = max(math.cos(math.radians(e)), 1e-6)
            rate = min(omega, erate0 / ce)
            step = (e - hmax) / rate if e > hmax else (hmin - e) / rate if e < hmin else abs(g) / lband
            t2 = min(t + max(step, MIN_STEP_MIN), t_to)
            g2, e2 = _g(coef, t2, f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8], f[9], f[10], f[11], h, scale)
            if (g2 >= 0) != (g >= 0):
                a_ = t
                b_ = t2
                for _ in range(40):
                    mid = 0.5 * (a_ + b_)
                    gm, em = _g(coef, mid, f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8], f[9], f[10], f[11], h, scale)
                    if (gm >= 0) == (g >= 0):
                        a_ = mid
                    else:
                        b_ = mid
                x = 0.5 * (a_ + b_)
                if g2 >= 0:
                    start = x
                else:
                    if found >= 0:
                        out[c, 1] = x
                        break
                    if start >= 0 and x - start >= need:
                        out[c, 0] = start
                        out[c, 1] = x
                        break
                    start = -1.0
            elif g2 >= 0 and found < 0 and start >= 0 and t2 - start >= need:
                found = start
                out[c, 0] = start
            t, g, e = t2, g2, e2
        if found >= 0 and np.isnan(out[c, 1]):
            out[c, 1] = t_to


def mode_site(a, start, end, store):
    lat, lon = (float(v) for v in a.site.split(","))
    row = min(S13.H - 1, max(0, int((90 - lat) * S13.PPD)))
    col = int(((lon + 180) % 360) * S13.PPD) % S13.W
    tracks = body_tracks(start, end)
    t_a, t_b = (start - tracks[0].t0).total_seconds() / 60, (end - tracks[0].t0).total_seconds() / 60
    clat, clon = S13.cell_latlon(np.array([row]), np.array([col]))
    hgt = float(TERRAIN()[row, col])
    hor = store.read(row, row + 1, col, col + 1) if store.mode != "live" else S13.to_int16(
        S13.horizons_cpu(TERRAIN(), clat, clon, S13.N_AZ, S13.MAX_DIST_M, S13.CELL_M))
    res = np.empty((1, 12))
    solve_cells(clat, clon, np.array([hgt]), np.ascontiguousarray(hor), S13.HORIZON_SCALE, tracks[0].args(),
                tracks[1].args(), t_a, t_b, np.array([NO_LIMIT, -1.0, NO_LIMIT, -1.0]), res)
    hdeg = hor[0].astype(np.float64) * S13.HORIZON_SCALE
    print(f"site {clat[0]:+.4f}, {clon[0]:+.4f} (cell {row},{col}), height {hgt:.0f} m; window {start:%Y-%m-%d %H:%M} "
          f"+ {a.days:g} d; skyline {store.mode}, max {hdeg.max():.2f} deg")
    f = _frame(clat[0], clon[0], hgt)
    for k, (name, verb) in enumerate((("Sun", "dark"), ("Earth", "blackout"))):
        r = res[0, 6 * k:6 * k + 6]
        print(f"  {name}: {'lit' if k == 0 else 'visible'} {100 * r[0]:.2f}% of the window, longest {verb} "
              f"{r[1] / 60:.2f} h, {int(r[2])} {verb} period(s), {int(r[4])} crossings ({int(r[3])} evaluations)")
        for t, kind in site_events(tracks[k], t_a, t_b, f, hdeg)[:40]:
            print(f"      {t:%Y-%m-%d %H:%M:%S} UTC  {name.lower()}{kind}")
    lim = limits_of(a)
    if (lim != np.array([NO_LIMIT, -1.0, NO_LIMIT, -1.0])).any():
        print("  constraints:", "PASS" if meets(res, lim)[0] else "FAIL")


def mode_validate(a, start, end):
    """Random real cells (live skylines, 40 % polar): solver vs brute force at 1-minute steps."""
    rng = np.random.default_rng(11)
    n = a.validate
    lat = np.concatenate([rng.uniform(-89.9, 89.9, n - 2 * (n * 2 // 10)),
                          rng.uniform(-89.95, -80, n * 2 // 10), rng.uniform(80, 89.95, n * 2 // 10)])
    lon = rng.uniform(-180, 180, lat.size)
    rows = np.minimum(S13.H - 1, ((90 - lat) * S13.PPD).astype(int))
    cols = (((lon + 180) % 360) * S13.PPD).astype(int) % S13.W
    clat, clon = S13.cell_latlon(rows, cols)
    hor = S13.to_int16(S13.horizons_cpu(TERRAIN(), clat, clon, S13.N_AZ, S13.MAX_DIST_M, S13.CELL_M))
    hgt = TERRAIN()[rows, cols].astype(np.float64)
    tracks = body_tracks(start, end)
    t_a, t_b = (start - tracks[0].t0).total_seconds() / 60, (end - tracks[0].t0).total_seconds() / 60
    res = np.empty((lat.size, 12))
    nolim = np.array([NO_LIMIT, -1.0, NO_LIMIT, -1.0])
    solve_cells(clat, clon, hgt, hor, S13.HORIZON_SCALE, tracks[0].args(), tracks[1].args(), t_a, t_b, nolim, res)
    ts = time.monotonic()
    solve_cells(clat, clon, hgt, hor, S13.HORIZON_SCALE, tracks[0].args(), tracks[1].args(), t_a, t_b, nolim, res)
    t_solve = time.monotonic() - ts
    tb = np.arange(t_a, t_b, 1.0)
    mism = 0
    worst = np.zeros(4)
    for i in range(lat.size):
        hdeg = hor[i].astype(np.float64) * S13.HORIZON_SCALE
        f = _frame(clat[i], clon[i], hgt[i])
        for k, tr in enumerate(tracks):
            g = np.array([_g(tr.coef, t, *f[:12], hdeg, 1.0)[0] for t in tb])
            upm = g >= 0
            runs, cur = [], 0
            for v in ~upm:
                if v:
                    cur += 1
                elif cur:
                    runs.append(cur)
                    cur = 0
            if cur:
                runs.append(cur)
            longest = max(runs) if runs else 0
            d_frac = abs(upm.mean() - res[i, 6 * k]) * (t_b - t_a)
            d_long = abs(longest - res[i, 6 * k + 1])
            worst[2 * k] = max(worst[2 * k], d_frac)
            worst[2 * k + 1] = max(worst[2 * k + 1], d_long)
            if len(runs) != res[i, 6 * k + 2] or d_long > 2 or d_frac > 1.0 + res[i, 6 * k + 4]:
                mism += 1
                print(f"   mismatch {clat[i]:+.3f},{clon[i]:+.3f} {('sun', 'earth')[k]}: brute {len(runs)} periods, "
                      f"longest {longest} min | solver {int(res[i, 6 * k + 2])}, {res[i, 6 * k + 1]:.1f} min")
    ev = res[:, 3] + res[:, 9]
    print(f"{lat.size} cells x 2 bodies vs brute force ({tb.size:,} one-minute steps each): {mism} mismatches; "
          f"worst |lit time| diff Sun {worst[0]:.1f} min, Earth {worst[2]:.1f} min; worst |longest dark| diff "
          f"Sun {worst[1]:.1f} min, Earth {worst[3]:.1f} min")
    print(f"evaluations per cell (Sun + Earth): median {np.median(ev):.0f}, p95 {np.percentile(ev, 95):.0f}, "
          f"max {ev.max():.0f}; {t_solve / lat.size * 1e6:.1f} us per cell")
    assert mism == 0, "solver disagrees with brute force"


def mode_validate_cascade(a, start, end, store):
    """The cascade (bounds, azimuth subsets, early stop) must decide every cell exactly like the plain
    full solve on complete skylines, and give identical metrics where it solved fully."""
    r0, r1, c0, c1 = region(a)
    tracks = body_tracks(start, end)
    t_a, t_b = (start - tracks[0].t0).total_seconds() / 60, (end - tracks[0].t0).total_seconds() / 60
    lim = limits_of(a)
    full_store = Skylines("live") if store.mode == "live" else Skylines("raw" if store.mode == "raw" else "prepared", store.folder)
    st = new_stats()
    tc = tp = 0.0
    bad = n_all = 0
    worst_s = 0.0
    counts = np.zeros(6, dtype=int)
    for ra, rb in chunks(r0, r1):
        x = time.monotonic()
        _, _, out_c, ex_c = solve_chunk(store, ra, rb, c0, c1, tracks, t_a, t_b, lim, a.max_slope, True, st)
        tc += time.monotonic() - x
        x = time.monotonic()
        _, _, out_p, ex_p = solve_chunk(full_store, ra, rb, c0, c1, tracks, t_a, t_b, lim, a.max_slope, False, None)
        tp += time.monotonic() - x
        pc = np.isin(out_c[:, 4], (2, 3))
        pp = np.isin(out_p[:, 4], (2, 3))
        both = np.isfinite(ex_c[:, 0]) & np.isfinite(ex_p[:, 0])
        span = t_b - t_a
        # crossing times are solved to 1 s, so exact metrics may differ by about that per crossing
        d_frac = np.abs(ex_c[both, 0] - ex_p[both, 0]) * span * 60  # seconds
        d_long = np.abs(ex_c[both, 1] - ex_p[both, 1]) * 60
        tol = 2.0 * (1 + ex_p[both, 4])
        off = (d_frac > tol) | (d_long > 2.0)
        diff_dec = np.nonzero(pc != pp)[0]
        for i in diff_dec[:5]:
            print(f"   decision differs at row {ra + i // (c1 - c0)}, col {c0 + i % (c1 - c0)}: cascade "
                  f"{DECISIONS.get(int(out_c[i, 4]), out_c[i, 4])}, plain {DECISIONS.get(int(out_p[i, 4]), out_p[i, 4])}; "
                  f"plain lit {out_p[i, 0]:.6f} dark {out_p[i, 1]:.4f} h earth {out_p[i, 2]:.6f}")
        if off.any():
            print(f"   {int(off.sum())} cells with metrics off by more than the solve tolerance "
                  f"(max lit diff {d_frac.max():.1f} s, max dark diff {d_long.max():.1f} s)")
        worst_s = max(worst_s, float(d_frac.max()) if d_frac.size else 0.0)
        bad += int(diff_dec.size) + int(off.sum())
        n_all += pc.size
        for k in range(6):
            counts[k] += int((out_c[:, 4] == k).sum())
    print(f"{n_all:,} cells: cascade vs plain full solve: {bad} disagreements "
          f"(largest lit-time difference where both solved exactly: {worst_s:.1f} s)")
    for k, v in DECISIONS.items():
        print(f"  {v:28s} {counts[k]:>10,}")
    print(f"  time: cascade {tc:.1f} s (bounds {st['t_bounds']:.1f}, azimuth sets {st['t_azimuths']:.1f}, reading "
          f"{st['t_read']:.1f}, solving {st['t_solve']:.1f}; {st['az_read'] / max(st['chunks'], 1):.0f} of 360 azimuths "
          f"read per chunk) | plain full solve {tp:.1f} s")
    assert bad == 0, "cascade disagrees with the plain full solve"


def gpu_check(a, start, end):
    """Same random cells (live skylines) solved on CPU and GPU: decisions and metrics must agree."""
    global BACKEND
    rng = np.random.default_rng(5)
    n = a.gpu_check
    lat = np.concatenate([rng.uniform(-89.9, 89.9, n // 2), rng.uniform(-89.95, -80, n - n // 2)])
    lon = rng.uniform(-180, 180, n)
    rows = np.minimum(S13.H - 1, ((90 - lat) * S13.PPD).astype(int))
    cols = (((lon + 180) % 360) * S13.PPD).astype(int) % S13.W
    clat, clon = S13.cell_latlon(rows, cols)
    hor = S13.to_int16(S13.horizons_cpu(TERRAIN(), clat, clon, S13.N_AZ, S13.MAX_DIST_M, S13.CELL_M))
    hgt = TERRAIN()[rows, cols].astype(np.float64)
    tracks = body_tracks(start, end)
    t_a, t_b = (start - tracks[0].t0).total_seconds() / 60, (end - tracks[0].t0).total_seconds() / 60
    lim = limits_of(a)
    out = {}
    for be in ("cpu", "cuda"):
        BACKEND = be
        res = np.empty((n, 12))
        solve_cells(clat, clon, hgt, hor, S13.HORIZON_SCALE, tracks[0].args(), tracks[1].args(), t_a, t_b, lim, res)
        t0 = time.perf_counter()
        solve_cells(clat, clon, hgt, hor, S13.HORIZON_SCALE, tracks[0].args(), tracks[1].args(), t_a, t_b, lim, res)
        dt = time.perf_counter() - t0
        m = np.zeros((n, 360), dtype=np.bool_)
        lo = hor.min(1) * S13.HORIZON_SCALE
        hi = hor.max(1) * S13.HORIZON_SCALE
        needed_azimuths(clat, clon, hgt, lo, hi, tracks[0].coef, tracks[0].omega, t_a, t_b, m)
        out[be] = (res, m, dt)
    (rc, mc, tc), (rg, mg, tg) = out["cpu"], out["cuda"]
    # cells stopped early (already failed) carry partial values that depend on where the scan stopped:
    # compare their decision only; compare metrics where both backends solved the whole window
    stop_c = (rc[:, 5] == 1) | (rc[:, 11] == 1)
    stop_g = (rg[:, 5] == 1) | (rg[:, 11] == 1)
    full = ~stop_c & ~stop_g & np.isfinite(rc[:, 0]) & np.isfinite(rg[:, 0])
    span = t_b - t_a
    d_frac = np.abs(rc[full][:, [0, 6]] - rg[full][:, [0, 6]]) * span      # minutes of light / Earth
    d_long = np.abs(rc[full][:, [1, 7]] - rg[full][:, [1, 7]])            # minutes
    worst = float(max(d_frac.max(initial=0), d_long.max(initial=0)))
    dec_c, dec_g = meets(rc, lim), meets(rg, lim)
    flips = int((dec_c != dec_g).sum())
    print(f"{n} cells: decisions differ in {flips}; stopped early CPU {int(stop_c.sum())} / GPU {int(stop_g.sum())}; "
          f"metrics on {int(full.sum())} fully solved cells differ by at most {worst * 60:.1f} s; "
          f"azimuth sets identical {np.array_equal(mc, mg)}; solve time CPU {tc*1e3:.0f} ms, GPU {tg*1e3:.0f} ms")
    assert flips <= max(1, n // 1000) and worst < 1.0 and np.array_equal(mc, mg), "GPU and CPU disagree"
    print("GPU CHECK PASSED")
    BACKEND = "cuda"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--start", default="2026-01-01", help="window start, UTC (YYYY-MM-DD or YYYY-MM-DDTHH:MM)")
    ap.add_argument("--days", type=float, default=1.0, help="window length in days")
    ap.add_argument("--min-sun", type=float, default=None, help="minimum lit fraction (0-1)")
    ap.add_argument("--max-dark-h", type=float, default=None, help="maximum continuous darkness (hours)")
    ap.add_argument("--min-earth", type=float, default=None, help="minimum Earth-visible fraction (0-1)")
    ap.add_argument("--max-blackout-h", type=float, default=None, help="maximum continuous comms blackout (hours)")
    ap.add_argument("--max-slope", type=float, default=None, help="skip cells with no 59/60 m pixel at or below this (deg)")
    ap.add_argument("--lat", default=None, help="LAT0,LAT1 region (default whole Moon)")
    ap.add_argument("--lon", default=None, help="LON0,LON1 region (default all)")
    ap.add_argument("--site", default=None, help="LAT,LON: one site, with its rise/set times")
    ap.add_argument("--live", action="store_true", help="compute skylines on the spot (small regions, tests)")
    ap.add_argument("--raw", action="store_true", help="read step 13's files directly instead of step 15's")
    ap.add_argument("--reduced", action="store_true", help="use step 15's reduced skylines (--reduce)")
    ap.add_argument("--skylines", default=None, help="folder with the skyline files (default per mode)")
    ap.add_argument("--top", type=int, default=50)
    ap.add_argument("--spacing-km", type=float, default=10.0)
    ap.add_argument("--backend", choices=["auto", "cpu", "cuda"], default="auto",
                    help="cuda = NVIDIA GPU (numba-cuda); auto picks it when available")
    ap.add_argument("--gpu-check", type=int, default=0, help="N random cells on GPU and CPU, compare, then exit")
    ap.add_argument("--validate", type=int, default=0, help="N random cells vs brute force, then exit")
    ap.add_argument("--validate-cascade", action="store_true", help="cascade vs plain full solve on --lat/--lon")
    ap.add_argument("--long-term", action="store_true",
                    help="precompute the long-term map (one lunar nodal cycle, map grid; --start/--days ignored)")
    ap.add_argument("--long-term-rows", default=None, help="R0,R1: only these bands (timing tests)")
    argv = sys.argv[1:]
    for i, arg in enumerate(argv[:-1]):
        if arg in ("--lat", "--lon", "--site") and argv[i + 1].startswith("-"):
            argv[i:i + 2] = [f"{arg}={argv[i + 1]}"]
    a = ap.parse_args(argv)
    start = parse_time(a.start)
    end = start + timedelta(days=a.days)
    reduced = a.reduced or (not a.skylines and any(S15.REDUCED_DIR.glob("r*/values.npy")))  # default when built
    store = Skylines("live" if a.live else "raw" if a.raw else "reduced" if reduced else "prepared",
                     Path(a.skylines) if a.skylines else None)
    global BACKEND
    if a.backend == "auto":
        try:
            BACKEND = "cuda" if cuda.is_available() else "cpu"
        except Exception:
            BACKEND = "cpu"
    else:
        BACKEND = a.backend
    print(f"backend: {BACKEND}")
    if a.long_term:
        rows = tuple(int(v) for v in a.long_term_rows.split(",")) if a.long_term_rows else None
        mode_long_term(store, rows=rows)
    elif a.gpu_check:
        gpu_check(a, start, end)
    elif a.validate:
        mode_validate(a, start, end)
    elif a.validate_cascade:
        mode_validate_cascade(a, start, end, store)
    elif a.site:
        mode_site(a, start, end, store)
    else:
        mode_map(a, start, end, store)


if __name__ == "__main__":
    sys.modules.setdefault("step14", sys.modules["__main__"])  # numba's disk cache refers to the module by name
    main()
