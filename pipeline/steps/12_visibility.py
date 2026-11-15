"""Step 12: Sun and Earth visibility, darkness and comms-blackout statistics per pixel (poles).

Real data only: terrain from the LOLA polar DEMs, Sun/Earth positions and the Moon's orientation
from DE440 + the DE440 lunar frame kernels (same NAIF files as services/api/kernels).

1. Horizon (skyline) per pixel: rays in N_AZ azimuths are marched over a terrain grid (the 60 m
   polar cap resampled to the target resolution, which reaches 60 deg) out to MAX_DIST_M with a
   step that grows with distance; the elevation angle includes the Moon's curvature. The ray
   includes the ground next to the pixel, so local slopes self-shadow automatically.
2. Sun/Earth: positions in the Moon-fixed frame from DE440 at every time step; for each pixel the
   direction is computed from the pixel's own position (Earth parallax ~0.26 deg matters at the
   horizon), then turned into local azimuth/elevation.
3. Visible fraction of the disc = area of the solar/terrestrial disc above the local skyline
   (circle segment, skyline taken as locally horizontal at the interpolated horizon elevation).
4. Streamed statistics per pixel (no time series stored):
     mean visible fraction, fraction of time with any part visible,
     dark/blackout runs (visible fraction < DARK_THRESHOLD): count, mean and longest duration,
     mean power on a flat surface panel = 1361 W/m^2 * fraction * max(0, cos incidence).
Output: out/visibility/visibility_<region>_<res>m.tif (float32 bands, see BANDS), same polar
stereographic projection as the LOLA maps. Progress: progress_<...>.json, --status.

Horizons (--save-horizons, or --horizons-only to skip the statistics): the skyline of every pixel
is also written to out/visibility/horizons_<region>_<res>m.tif, so any mission window can later be
evaluated per site or per map without ray marching again. Format: N_AZ int16 bands, band b =
azimuth (b-1) * 360/N_AZ deg from local north through east, value = horizon elevation in units of
0.01 deg (HORIZON_SCALE), nodata -32768; pixel-interleaved so one read returns a whole skyline.
All 360 azimuths are kept: longest-darkness statistics change by hundreds of hours on some pixels
at 2 deg azimuth spacing, while the 0.01 deg rounding changes them by about one time step.
Read one skyline with --horizon-at LAT,LON (or read_horizon() from Python).

Run (pipeline venv):
    python steps/12_visibility.py south --res 120 --start 2027-01-01 --years 18.6 --step-min 360
    python steps/12_visibility.py south --res 120 --bbox -20000,-20000,20000,20000 --years 1   # small test
    python steps/12_visibility.py south --res 120 --horizons-only                     # skylines only
    python steps/12_visibility.py --horizon-at -89.45,-137.0                          # print one skyline
"""
from __future__ import annotations

import argparse
import json
import math
import os
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
if not hasattr(np, "row_stack"):  # numba-cuda <= 0.30 still references np.row_stack (removed in NumPy 2.4)
    np.row_stack = np.vstack
import rasterio
from numba import njit, prange
from rasterio.enums import Resampling

PIPELINE = Path(__file__).resolve().parents[1]
REPO = PIPELINE.parent
POLAR = PIPELINE / "raw" / "dem" / "lola_polar"
# LUNAR_KERNELS_DIR overrides it where the API runs outside the repo layout (e.g. its container: /app/kernels).
KERNELS = Path(os.environ["LUNAR_KERNELS_DIR"]) if os.environ.get("LUNAR_KERNELS_DIR") else REPO / "services" / "api" / "kernels"
OUT_DIR = PIPELINE / "out" / "visibility"
R_MOON_M = 1737400.0
R_SUN_KM = 695700.0
R_EARTH_KM = 6378.137
SOLAR_CONST = 1361.0
N_AZ = 360
MAX_DIST_M = 150_000.0
DARK_THRESHOLD = 0.5
HORIZON_SCALE = 0.01  # degrees per stored int16 unit
HORIZON_NODATA = -32768
REGIONS = {"south": {"terrain": POLAR / "LDEM_60S_60M.LBL", "target_lat": -75.0},
           "north": {"terrain": POLAR / "LDEM_60N_60M.LBL", "target_lat": 75.0}}
BANDS = ["sun_mean_fraction", "sun_any_fraction", "sun_dark_runs", "sun_dark_mean_h", "sun_dark_max_h",
         "earth_mean_fraction", "earth_any_fraction", "earth_blackout_runs", "earth_blackout_mean_h",
         "earth_blackout_max_h", "flat_panel_mean_w_m2"]


# ---------------------------------------------------------------- terrain
def load_terrain(region: str, res: float):
    """Terrain grid at `res` metres (block average of the 60 m polar cap), heights in metres."""
    with rasterio.open(REGIONS[region]["terrain"]) as ds:
        f = res / ds.res[0]
        shape = (int(round(ds.height / f)), int(round(ds.width / f)))
        z = ds.read(1, out_shape=shape, resampling=Resampling.average).astype(np.float32) * ds.scales[0]
        tr = ds.transform * ds.transform.scale(ds.width / shape[1], ds.height / shape[0])
        crs = ds.crs
    return z, tr, crs


def polar_geometry(region: str):
    """+1 if moving away from the pole is north (south pole maps), -1 for the north pole map."""
    return 1.0 if region == "south" else -1.0


# ---------------------------------------------------------------- horizons
@njit(cache=True, fastmath=True)
def _height(z, x0, y0, inv_res, x, y):
    c = (x - x0) * inv_res - 0.5
    r = (y0 - y) * inv_res - 0.5
    i, j = int(math.floor(r)), int(math.floor(c))
    if i < 0 or j < 0 or i >= z.shape[0] - 1 or j >= z.shape[1] - 1:
        return np.nan
    fr, fc = r - i, c - j
    return ((1 - fr) * ((1 - fc) * z[i, j] + fc * z[i, j + 1]) + fr * ((1 - fc) * z[i + 1, j] + fc * z[i + 1, j + 1]))


@njit(parallel=True, cache=True, fastmath=True)
def horizons(z, x0, y0, res, px, py, s_north, n_az, max_dist):
    """Horizon elevation (radians) for points (px, py) in map metres, n_az azimuths from local north
    through east. Step = max(res, 1% of distance)."""
    n = px.shape[0]
    out = np.full((n, n_az), -0.5 * math.pi, dtype=np.float32)
    inv_res = 1.0 / res
    R = R_MOON_M
    for p in prange(n):
        x, y = px[p], py[p]
        h0 = _height(z, x0, y0, inv_res, x, y)
        if math.isnan(h0):
            for a in range(n_az):
                out[p, a] = np.nan
            continue
        h0 += 2.0
        rho = math.hypot(x, y)
        if rho > 0:
            nx, ny = s_north * x / rho, s_north * y / rho
        else:
            nx, ny = 0.0, 1.0
        ex, ey = ny, -nx
        k = 1.0 + rho * rho / (4 * R * R)
        for a in range(n_az):
            az = 2 * math.pi * a / n_az
            dx = math.sin(az) * ex + math.cos(az) * nx
            dy = math.sin(az) * ey + math.cos(az) * ny
            best = -0.5 * math.pi
            d = res
            while d < max_dist:
                hs = _height(z, x0, y0, inv_res, x + dx * d * k, y + dy * d * k)
                if not math.isnan(hs):
                    ang = math.atan2(hs - h0 - d * d / (2 * R), d)
                    if ang > best:
                        best = ang
                d += max(res, 0.01 * d)
            out[p, a] = best
    return out


# ---------------------------------------------------------------- ephemeris
def body_vectors(start: datetime, years: float, step_min: float):
    """Sun and Earth positions (km) in the Moon-fixed MOON_ME frame from DE440, one row per step."""
    from skyfield.api import Loader, PlanetaryConstants
    load = Loader(str(KERNELS))
    ts = load.timescale()
    eph = load("de440s.bsp")
    pc = PlanetaryConstants()
    pc.read_text(load("moon_de440_250416.tf"))
    pc.read_text(load("pck00011.tpc"))
    pc.read_binary(load("moon_pa_de440_200625.bpc"))
    if getattr(pc, "_segment_list", None):
        for body_id in list(pc._segment_map.keys()):
            pc._segment_map[body_id] = pc._segment_list[0]
    frame = pc.build_frame_named("MOON_ME_DE440_ME421")
    n = int(years * 365.25 * 24 * 60 / step_min) + 1
    minutes = np.arange(n) * step_min
    t = ts.utc(start.year, start.month, start.day, start.hour, start.minute + minutes)
    moon = eph["moon"].at(t)
    out = []
    for body in ("sun", "earth"):
        rel = (eph[body].at(t) - moon)
        out.append(np.ascontiguousarray(rel.frame_xyz(frame).km.T))
    return out[0], out[1], minutes


# ---------------------------------------------------------------- visibility statistics
@njit(cache=True, fastmath=True)
def _disc_fraction(elev, horizon, ang_rad):
    u = (elev - horizon) / ang_rad
    if u >= 1.0:
        return 1.0
    if u <= -1.0:
        return 0.0
    return 1.0 - (math.acos(u) - u * math.sqrt(1.0 - u * u)) / math.pi


@njit(parallel=True, cache=True, fastmath=True)
def visibility_stats(hor, pos, east, north, up, normal, sun, earth, step_h, dark_thr):
    """Per-pixel statistics over the time series. hor (n, n_az) radians; pos/east/north/up/normal (n, 3)
    in the Moon-fixed frame (pos in km); sun/earth (T, 3) km. Returns (n, 11) float32 (see BANDS)."""
    n, n_az = hor.shape
    T = sun.shape[0]
    out = np.full((n, 11), np.nan, dtype=np.float32)
    for p in prange(n):
        if math.isnan(hor[p, 0]):
            continue
        res = np.zeros(11)
        for b in range(2):
            vec = sun if b == 0 else earth
            rad = R_SUN_KM if b == 0 else R_EARTH_KM
            fsum = 0.0
            anyc = 0
            run = 0
            runs = 0
            run_total = 0
            run_max = 0
            power = 0.0
            for t in range(T):
                dx = vec[t, 0] - pos[p, 0]
                dy = vec[t, 1] - pos[p, 1]
                dz = vec[t, 2] - pos[p, 2]
                dist = math.sqrt(dx * dx + dy * dy + dz * dz)
                dx /= dist
                dy /= dist
                dz /= dist
                ce = dx * east[p, 0] + dy * east[p, 1] + dz * east[p, 2]
                cn = dx * north[p, 0] + dy * north[p, 1] + dz * north[p, 2]
                cu = dx * up[p, 0] + dy * up[p, 1] + dz * up[p, 2]
                elev = math.asin(min(1.0, max(-1.0, cu)))
                az = math.atan2(ce, cn)
                if az < 0:
                    az += 2 * math.pi
                fa = az / (2 * math.pi) * n_az
                i0 = int(fa) % n_az
                i1 = (i0 + 1) % n_az
                w = fa - int(fa)
                h = (1 - w) * hor[p, i0] + w * hor[p, i1]
                f = _disc_fraction(elev, h, math.asin(rad / dist))
                fsum += f
                if f > 0:
                    anyc += 1
                if b == 0:
                    cosi = dx * normal[p, 0] + dy * normal[p, 1] + dz * normal[p, 2]
                    if cosi > 0:
                        power += f * cosi
                if f < dark_thr:
                    run += 1
                else:
                    if run > 0:
                        runs += 1
                        run_total += run
                        if run > run_max:
                            run_max = run
                    run = 0
            if run > 0:
                runs += 1
                run_total += run
                if run > run_max:
                    run_max = run
            o = 5 * b
            res[o + 0] = fsum / T
            res[o + 1] = anyc / T
            res[o + 2] = runs
            res[o + 3] = (run_total / runs) * step_h if runs > 0 else 0.0
            res[o + 4] = run_max * step_h
            if b == 0:
                res[10] = SOLAR_CONST * power / T
        for k in range(11):
            out[p, k] = res[k]
    return out


# ---------------------------------------------------------------- CUDA backend (NVIDIA GPUs)
# Same maths as the CPU kernels above, in float32 (consumer GPUs run float64 at 1/32-1/64 speed).
# Directions are formed from km vectors and normalised before any angle is taken, so float32
# keeps ~1e-7 relative precision (~0.0003 deg). Long time series are split into launches of about
# 0.5 s so a GPU that also drives a display never hits the Windows watchdog (~2 s per launch).
from numba import cuda, float32 as f32, int32 as i32

_PI = np.float32(math.pi)
_TWO_PI = np.float32(2 * math.pi)
_HALF_PI = np.float32(0.5 * math.pi)


@cuda.jit(device=True)
def _height_gpu(z, x0, y0, inv_res, x, y):
    c = (x - x0) * inv_res - f32(0.5)
    r = (y0 - y) * inv_res - f32(0.5)
    i = i32(math.floor(r))
    j = i32(math.floor(c))
    if i < 0 or j < 0 or i >= z.shape[0] - 1 or j >= z.shape[1] - 1:
        return f32(math.nan)
    fr = r - f32(i)
    fc = c - f32(j)
    return ((f32(1) - fr) * ((f32(1) - fc) * z[i, j] + fc * z[i, j + 1])
            + fr * ((f32(1) - fc) * z[i + 1, j] + fc * z[i + 1, j + 1]))


@cuda.jit
def horizons_gpu(z, x0, y0, res, px, py, s_north, n_az, max_dist, out):
    tid = cuda.grid(1)
    n = px.shape[0]
    if tid >= n * n_az:
        return
    p = tid // n_az
    a = tid - p * n_az
    inv_res = f32(1) / res
    R = f32(R_MOON_M)
    x = px[p]
    y = py[p]
    h0 = _height_gpu(z, x0, y0, inv_res, x, y)
    if math.isnan(h0):
        out[p, a] = f32(math.nan)
        return
    h0 += f32(2)
    rho = math.sqrt(x * x + y * y)
    if rho > f32(0):
        nx = s_north * x / rho
        ny = s_north * y / rho
    else:
        nx = f32(0)
        ny = f32(1)
    ex = ny
    ey = -nx
    k = f32(1) + rho * rho / (f32(4) * R * R)
    az = _TWO_PI * f32(a) / f32(n_az)
    sa = math.sin(az)
    ca = math.cos(az)
    dx = sa * ex + ca * nx
    dy = sa * ey + ca * ny
    best = -_HALF_PI
    d = res
    while d < max_dist:
        hs = _height_gpu(z, x0, y0, inv_res, x + dx * d * k, y + dy * d * k)
        if not math.isnan(hs):
            ang = math.atan2(hs - h0 - d * d / (f32(2) * R), d)
            if ang > best:
                best = ang
        d += max(res, f32(0.01) * d)
    out[p, a] = best


@cuda.jit(device=True)
def _disc_fraction_gpu(elev, horizon, ang_rad):
    u = (elev - horizon) / ang_rad
    if u >= f32(1):
        return f32(1)
    if u <= f32(-1):
        return f32(0)
    return f32(1) - (math.acos(u) - u * math.sqrt(f32(1) - u * u)) / _PI


@cuda.jit
def stats_gpu(hor, pos, east, north, up, normal, vec, rad_km, t0, t1, is_sun, dark_thr,
              fsum, anyc, run, runs, run_total, run_max, power):
    """Advance per-pixel running statistics over time steps [t0, t1) for one body."""
    p = cuda.grid(1)
    n_az = hor.shape[1]
    if p >= hor.shape[0] or math.isnan(hor[p, 0]):
        return
    fs = fsum[p]
    ac = anyc[p]
    rn = run[p]
    rs = runs[p]
    rt = run_total[p]
    rm = run_max[p]
    pw = power[p]
    for t in range(t0, t1):
        dx = vec[t, 0] - pos[p, 0]
        dy = vec[t, 1] - pos[p, 1]
        dz = vec[t, 2] - pos[p, 2]
        dist = math.sqrt(dx * dx + dy * dy + dz * dz)
        dx /= dist
        dy /= dist
        dz /= dist
        ce = dx * east[p, 0] + dy * east[p, 1] + dz * east[p, 2]
        cn = dx * north[p, 0] + dy * north[p, 1] + dz * north[p, 2]
        cu = dx * up[p, 0] + dy * up[p, 1] + dz * up[p, 2]
        elev = math.asin(min(f32(1), max(f32(-1), cu)))
        az = math.atan2(ce, cn)
        if az < f32(0):
            az += _TWO_PI
        fa = az / _TWO_PI * f32(n_az)
        ia = i32(fa)
        w = fa - f32(ia)
        i0 = ia % n_az
        i1 = (i0 + 1) % n_az
        h = (f32(1) - w) * hor[p, i0] + w * hor[p, i1]
        f = _disc_fraction_gpu(elev, h, math.asin(rad_km / dist))
        fs += f
        if f > f32(0):
            ac += 1
        if is_sun:
            cosi = dx * normal[p, 0] + dy * normal[p, 1] + dz * normal[p, 2]
            if cosi > f32(0):
                pw += f * cosi
        if f < dark_thr:
            rn += 1
        else:
            if rn > 0:
                rs += 1
                rt += rn
                if rn > rm:
                    rm = rn
            rn = 0
    fsum[p] = fs
    anyc[p] = ac
    run[p] = rn
    runs[p] = rs
    run_total[p] = rt
    run_max[p] = rm
    power[p] = pw


class GpuRunner:
    """Holds terrain and ephemeris on the GPU and processes tiles."""

    def __init__(self, z, x0, y0, res, sun, earth, target_launch_s=0.5):
        self.z = cuda.to_device(np.ascontiguousarray(z, dtype=np.float32))
        self.x0, self.y0, self.res = np.float32(x0), np.float32(y0), np.float32(res)
        self.vec = [cuda.to_device(np.ascontiguousarray(v, dtype=np.float32)) for v in (sun, earth)]
        self.T = sun.shape[0]
        self.chunk = 256
        self.target = target_launch_s

    def horizons(self, px, py, s_north, n_az, max_dist):
        n = px.size
        out = cuda.device_array((n, n_az), dtype=np.float32)
        threads = 256
        blocks = (n * n_az + threads - 1) // threads
        horizons_gpu[blocks, threads](self.z, self.x0, self.y0, self.res,
                                      cuda.to_device(px.astype(np.float32)), cuda.to_device(py.astype(np.float32)),
                                      np.float32(s_north), np.int32(n_az), np.float32(max_dist), out)
        return out

    def stats(self, hor, pos, east, north, up, normal, step_h, dark_thr):
        n = hor.shape[0]
        dev = [cuda.to_device(np.ascontiguousarray(a, dtype=np.float32)) for a in (pos, east, north, up, normal)]
        threads = 128
        blocks = (n + threads - 1) // threads
        result = np.full((n, len(BANDS)), np.nan, dtype=np.float32)
        hor_host = hor.copy_to_host()
        valid = ~np.isnan(hor_host[:, 0])
        for b in range(2):
            fsum = cuda.to_device(np.zeros(n, np.float32))
            power = cuda.to_device(np.zeros(n, np.float32))
            ints = [cuda.to_device(np.zeros(n, np.int32)) for _ in range(5)]
            rad = np.float32(R_SUN_KM if b == 0 else R_EARTH_KM)
            t = 0
            while t < self.T:
                t1 = min(self.T, t + self.chunk)
                start = time.perf_counter()
                stats_gpu[blocks, threads](hor, *dev, self.vec[b], rad, np.int32(t), np.int32(t1), b == 0,
                                           np.float32(dark_thr), fsum, ints[0], ints[1], ints[2], ints[3], ints[4], power)
                cuda.synchronize()
                took = time.perf_counter() - start
                if took < self.target / 2:
                    self.chunk = min(self.chunk * 2, 1 << 20)
                elif took > self.target * 2 and self.chunk > 16:
                    self.chunk //= 2
                t = t1
            fs, ac, rn, rs, rt, rm = (a.copy_to_host() for a in (fsum, *ints))
            pw = power.copy_to_host()
            rs = rs + (rn > 0)
            rt = rt + rn
            rm = np.maximum(rm, rn)
            o = 5 * b
            result[:, o + 0] = fs / self.T
            result[:, o + 1] = ac / self.T
            result[:, o + 2] = rs
            result[:, o + 3] = np.where(rs > 0, rt / np.maximum(rs, 1) * step_h, 0.0)
            result[:, o + 4] = rm * step_h
            if b == 0:
                result[:, 10] = SOLAR_CONST * pw / self.T
        result[~valid] = np.nan
        return result


# ---------------------------------------------------------------- per-pixel frames
def pixel_frames(lon_deg, lat_deg, z_m, normal_en):
    """Moon-fixed position (km) and unit east/north/up vectors from lon/lat (degrees, from GDAL);
    the surface normal from its local (east, north) components."""
    lat, lon = np.radians(lat_deg), np.radians(lon_deg)
    cl, sl, co, so = np.cos(lat), np.sin(lat), np.cos(lon), np.sin(lon)
    up = np.stack([cl * co, cl * so, sl], axis=1)
    east = np.stack([-so, co, np.zeros_like(so)], axis=1)
    north = np.stack([-sl * co, -sl * so, cl], axis=1)
    pos = up * ((R_MOON_M + z_m) / 1000.0)[:, None]
    e, n = normal_en
    u = np.sqrt(np.clip(1 - e * e - n * n, 0, 1))
    normal = east * e[:, None] + north * n[:, None] + up * u[:, None]
    return pos, east, north, up, normal


def local_normals(z, res, rows, cols, s_north, x0, y0):
    """Unit normal (east, north) at terrain-grid cells from a 3x3 least-squares plane fit."""
    zz = np.pad(z, 1, mode="edge")
    r, c = rows + 1, cols + 1
    gx = ((zz[r - 1, c + 1] + zz[r, c + 1] + zz[r + 1, c + 1]) - (zz[r - 1, c - 1] + zz[r, c - 1] + zz[r + 1, c - 1])) / (6 * res)
    gy = ((zz[r - 1, c - 1] + zz[r - 1, c] + zz[r - 1, c + 1]) - (zz[r + 1, c - 1] + zz[r + 1, c] + zz[r + 1, c + 1])) / (6 * res)
    x = x0 + (cols + 0.5) * res
    y = y0 - (rows + 0.5) * res
    rho = np.hypot(x, y)
    k = 1 + rho * rho / (4 * R_MOON_M * R_MOON_M)
    safe = np.where(rho > 0, rho, 1.0)
    nx, ny = s_north * x / safe, s_north * y / safe
    ex, ey = ny, -nx
    dz_de, dz_dn = (gx * ex + gy * ey) * k, (gx * nx + gy * ny) * k
    norm = np.sqrt(1 + dz_de ** 2 + dz_dn ** 2)
    return -dz_de / norm, -dz_dn / norm


# ---------------------------------------------------------------- driver
def progress_path(tag: str) -> Path:
    return OUT_DIR / f"progress_{tag}.json"


def write_progress(tag, state, done, total, t0, extra=None):
    elapsed = time.monotonic() - t0
    rate = done / elapsed if elapsed > 0 and done else 0.0
    eta = (total - done) / rate if rate else None
    d = {"run": tag, "state": state, "tiles_done": done, "tiles_total": total,
         "percent": round(100 * done / total, 2) if total else 0.0, "elapsed_s": round(elapsed, 1),
         "eta_s": round(eta, 1) if eta is not None else None,
         "eta_utc": (datetime.now(timezone.utc) + timedelta(seconds=eta)).strftime("%Y-%m-%dT%H:%M:%SZ") if eta else None,
         "updated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
    d.update(extra or {})
    p = progress_path(tag)
    p.with_suffix(".tmp").write_text(json.dumps(d, indent=2))
    p.with_suffix(".tmp").replace(p)


def horizons_to_int16(hor_rad: np.ndarray) -> np.ndarray:
    """Radians (n, N_AZ) to stored int16 (0.01 deg); NaN to nodata."""
    d = np.degrees(hor_rad) / HORIZON_SCALE
    return np.where(np.isfinite(d), np.clip(np.rint(d), -32767, 32767), HORIZON_NODATA).astype(np.int16)


def horizons_from_int16(stored: np.ndarray) -> np.ndarray:
    """Stored int16 back to radians (float32); nodata to NaN."""
    return np.where(stored == HORIZON_NODATA, np.nan, np.radians(stored * HORIZON_SCALE)).astype(np.float32)


def read_horizon(path, lat_deg: float, lon_deg: float):
    """Skyline at the pixel containing (lat, lon): (azimuths deg from north through east, elevations deg).
    Returns None outside the map or where there is no data."""
    from rasterio.crs import CRS
    from rasterio.warp import transform as warp_transform
    with rasterio.open(path) as ds:
        geo = CRS.from_proj4("+proj=longlat +R=1737400 +no_defs")
        x, y = warp_transform(geo, ds.crs, [lon_deg], [lat_deg])
        row, col = ds.index(x[0], y[0])
        if not (0 <= row < ds.height and 0 <= col < ds.width):
            return None
        v = ds.read(window=rasterio.windows.Window(col, row, 1, 1))[:, 0, 0]
    if (v == HORIZON_NODATA).any():
        return None
    n = v.size
    return np.arange(n) * 360.0 / n, v * HORIZON_SCALE


def run(region, res, start, years, step_min, bbox=None, tile=256, tag=None, backend="auto",
        save_horizons=False, horizons_only=False):
    from rasterio.crs import CRS
    from rasterio.warp import transform as warp_transform
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    t0 = time.monotonic()
    s_north = polar_geometry(region)
    z, tr, crs = load_terrain(region, res)
    x0, y0 = tr.c, tr.f
    rho_t = 2 * R_MOON_M * math.tan(math.radians(90 - abs(REGIONS[region]["target_lat"])) / 2)
    xmin, ymin, xmax, ymax = bbox or (-rho_t, -rho_t, rho_t, rho_t)
    c0, c1 = int(math.floor((xmin - x0) / res)), int(math.ceil((xmax - x0) / res))
    r0, r1 = int(math.floor((y0 - ymax) / res)), int(math.ceil((y0 - ymin) / res))
    H, W = r1 - r0, c1 - c0
    tag = tag or f"{region}_{res:g}m" + ("_test" if bbox else "")
    save_horizons = save_horizons or horizons_only
    if horizons_only:
        sun = earth = np.zeros((1, 3))
        minutes = np.zeros(0)
    else:
        sun, earth, minutes = body_vectors(start, years, step_min)
    step_h = step_min / 60.0
    if backend == "auto":
        backend = "cuda" if cuda.is_available() else "cpu"
    gpu = GpuRunner(z, x0, y0, res, sun, earth) if backend == "cuda" else None
    out_tr = rasterio.Affine(res, 0, x0 + c0 * res, 0, -res, y0 - r0 * res)
    out_path = OUT_DIR / f"visibility_{tag}.tif"
    hz_path = OUT_DIR / f"horizons_{tag}.tif"
    progress_tag = tag + ("_horizons" if horizons_only else "")
    tiles = [(a, b) for a in range(0, H, tile) for b in range(0, W, tile)]
    extra = {"output": str(hz_path if horizons_only else out_path), "grid": f"{W}x{H} at {res:g} m",
             "steps": int(len(minutes)), "backend": backend, "step_min": step_min,
             "years": 0 if horizons_only else years, "start": start.strftime("%Y-%m-%d")}
    if save_horizons:
        extra["horizons"] = str(hz_path)
    write_progress(progress_tag, "running", 0, len(tiles), t0, extra)
    geo = CRS.from_proj4("+proj=longlat +R=1737400 +no_defs")
    profile = dict(driver="GTiff", width=W, height=H, count=len(BANDS), dtype="float32", crs=crs,
                   transform=out_tr, nodata=np.nan, tiled=True, blockxsize=tile, blockysize=tile,
                   compress="deflate", predictor=3, num_threads="all_cpus", bigtiff="yes")
    hz_profile = dict(driver="GTiff", width=W, height=H, count=N_AZ, dtype="int16", crs=crs, transform=out_tr,
                      nodata=HORIZON_NODATA, tiled=True, blockxsize=tile, blockysize=tile, interleave="pixel",
                      compress="deflate", predictor=2, num_threads="all_cpus", bigtiff="yes")
    from contextlib import ExitStack
    with ExitStack() as stack:
        dst = None if horizons_only else stack.enter_context(rasterio.open(out_path, "w", **profile))
        hz = stack.enter_context(rasterio.open(hz_path, "w", **hz_profile)) if save_horizons else None
        if dst is not None:
            for b, name in enumerate(BANDS, 1):
                dst.set_band_description(b, name)
            dst.update_tags(start=start.isoformat(), years=str(years), step_min=str(step_min),
                            dark_threshold=str(DARK_THRESHOLD), n_azimuths=str(N_AZ), max_dist_m=str(MAX_DIST_M),
                            observer_height_m="2", source="LOLA polar DEM + DE440 / MOON_ME")
        if hz is not None:
            hz.update_tags(units=f"{HORIZON_SCALE} deg", azimuth="band b = (b-1)*360/N deg from local north through east",
                           n_azimuths=str(N_AZ), max_dist_m=str(MAX_DIST_M), observer_height_m="2",
                           curvature="included (spherical Moon)", region=region, res_m=str(res),
                           source=f"{REGIONS[region]['terrain'].name} resampled to {res:g} m")
        for i, (ta, tb) in enumerate(tiles):
            hh, ww = min(tile, H - ta), min(tile, W - tb)
            rows = np.repeat(np.arange(r0 + ta, r0 + ta + hh), ww)
            cols = np.tile(np.arange(c0 + tb, c0 + tb + ww), hh)
            px = x0 + (cols + 0.5) * res
            py = y0 - (rows + 0.5) * res
            inside = (rows >= 1) & (cols >= 1) & (rows < z.shape[0] - 1) & (cols < z.shape[1] - 1)
            inside &= np.hypot(px, py) <= rho_t
            result = np.full((hh * ww, len(BANDS)), np.nan, dtype=np.float32)
            hz_block = np.full((hh * ww, N_AZ), HORIZON_NODATA, dtype=np.int16) if hz is not None else None
            if inside.any():
                ip = np.nonzero(inside)[0]
                lon, lat = warp_transform(crs, geo, px[ip].tolist(), py[ip].tolist())
                zz = z[rows[ip], cols[ip]].astype(np.float64)
                ne = local_normals(z, res, rows[ip], cols[ip], s_north, x0, y0)
                pos, east, north, up, normal = pixel_frames(np.array(lon), np.array(lat), zz, ne)
                if gpu:
                    hor = gpu.horizons(px[ip], py[ip], s_north, N_AZ, MAX_DIST_M)
                    if not horizons_only:
                        result[ip] = gpu.stats(hor, pos, east, north, up, normal, step_h, DARK_THRESHOLD)
                    if hz is not None:
                        hz_block[ip] = horizons_to_int16(hor.copy_to_host())
                else:
                    hor = horizons(z, x0, y0, res, px[ip], py[ip], s_north, N_AZ, MAX_DIST_M)
                    if not horizons_only:
                        result[ip] = visibility_stats(hor, pos, east, north, up, normal, sun, earth, step_h, DARK_THRESHOLD)
                    if hz is not None:
                        hz_block[ip] = horizons_to_int16(hor)
            window = rasterio.windows.Window(tb, ta, ww, hh)
            if dst is not None:
                dst.write(result.T.reshape(len(BANDS), hh, ww), window=window)
            if hz is not None:
                hz.write(np.ascontiguousarray(hz_block.T).reshape(N_AZ, hh, ww), window=window)
            write_progress(progress_tag, "running", i + 1, len(tiles), t0, extra)
    write_progress(progress_tag, "done", len(tiles), len(tiles), t0, extra)
    return hz_path if horizons_only else out_path


def selftest(backend: str = "cuda") -> None:
    """Run CPU and `backend` on the same real pixels (south pole, Shackleton area) and compare.

    Also checks physics: Shackleton's floor never sees the Sun, the connecting ridge is lit most
    of the time. Raises AssertionError on any mismatch. Takes ~1 min (mostly compilation).
    """
    from rasterio.crs import CRS
    from rasterio.warp import transform as warp_transform
    t0 = time.monotonic()
    res = 120.0
    z, tr, crs = load_terrain("south", res)
    x0, y0 = tr.c, tr.f

    def xy(lat, lon):
        rho = 2 * R_MOON_M * math.tan(math.radians(90 + lat) / 2)
        return rho * math.sin(math.radians(lon)), rho * math.cos(math.radians(lon))

    names = ["Shackleton floor", "connecting ridge", "Shackleton rim", "85S plains"]
    pts = [xy(-89.67, 129.8), xy(-89.45, -137.0), xy(-89.78, -150.0), xy(-85.0, 40.0)]
    px = np.array([p[0] for p in pts])
    py = np.array([p[1] for p in pts])
    sun, earth, minutes = body_vectors(datetime(2027, 1, 1, tzinfo=timezone.utc), 2.0, 360)
    geo = CRS.from_proj4("+proj=longlat +R=1737400 +no_defs")
    lon, lat = warp_transform(crs, geo, px.tolist(), py.tolist())
    cols = np.round((px - x0) / res - 0.5).astype(int)
    rows = np.round((y0 - py) / res - 0.5).astype(int)
    pos, east, north, up, normal = pixel_frames(np.array(lon), np.array(lat), z[rows, cols].astype(float),
                                                local_normals(z, res, rows, cols, 1.0, x0, y0))
    hc = horizons(z, x0, y0, res, px, py, 1.0, N_AZ, MAX_DIST_M)
    sc = visibility_stats(hc, pos, east, north, up, normal, sun, earth, 6.0, DARK_THRESHOLD)
    if backend == "cuda":
        if not cuda.is_available():
            raise SystemExit("no CUDA GPU found (driver / numba-cuda missing?)")
        g = GpuRunner(z, x0, y0, res, sun, earth)
        hg = g.horizons(px, py, 1.0, N_AZ, MAX_DIST_M)
        sg = g.stats(hg, pos, east, north, up, normal, 6.0, DARK_THRESHOLD)
        dh = float(np.degrees(np.nanmax(np.abs(hg.copy_to_host() - hc))))
    else:
        sg, dh = sc, 0.0
    print(f"backend {backend}: horizon max difference vs CPU {dh:.4f} deg")
    for i, n in enumerate(names):
        print(f"  {n:18s} sun mean CPU {sc[i, 0]:.4f} {backend} {sg[i, 0]:.4f} | earth any CPU {sc[i, 6]:.4f} {backend} {sg[i, 6]:.4f}")
    assert dh < 0.05, f"horizons differ by {dh} deg"
    for col in (0, 1, 5, 6, 10):
        assert np.allclose(sc[:, col], sg[:, col], atol=0.01 if col < 10 else 1.0), f"band {BANDS[col]} differs"
    assert sc[0, 0] == 0.0 and sc[1, 1] > 0.6, "physics check failed (Shackleton floor lit or ridge dark)"
    print(f"SELFTEST PASSED in {time.monotonic() - t0:.0f} s")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region", nargs="?", choices=list(REGIONS))
    ap.add_argument("--res", type=float, default=120.0)
    ap.add_argument("--start", default="2027-01-01")
    ap.add_argument("--years", type=float, default=18.6)
    ap.add_argument("--step-min", type=float, default=360.0)
    ap.add_argument("--bbox", default=None, help="xmin,ymin,xmax,ymax in map metres (test area)")
    ap.add_argument("--backend", choices=["auto", "cpu", "cuda"], default="auto",
                    help="cuda = NVIDIA GPU (numba.cuda); auto picks it when available")
    ap.add_argument("--save-horizons", action="store_true", help="also write the skylines (horizons_<...>.tif)")
    ap.add_argument("--horizons-only", action="store_true", help="write only the skylines, no statistics")
    ap.add_argument("--horizon-at", default=None, help="LAT,LON: print the stored skyline there, then exit")
    ap.add_argument("--horizon-file", default=None, help="horizons GeoTIFF for --horizon-at (default: matching pole)")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--selftest", action="store_true", help="compare CPU and --backend on real pixels, then exit")
    import sys
    argv = sys.argv[1:]
    for i, arg in enumerate(argv[:-1]):
        if arg in ("--bbox", "--horizon-at") and argv[i + 1].startswith("-"):
            argv[i:i + 2] = [f"{arg}={argv[i + 1]}"]
    a = ap.parse_args(argv)
    if a.selftest:
        selftest("cuda" if a.backend in ("auto", "cuda") else "cpu")
        return
    if a.horizon_at:
        lat, lon = (float(v) for v in a.horizon_at.split(","))
        path = Path(a.horizon_file) if a.horizon_file else OUT_DIR / f"horizons_{'south' if lat < 0 else 'north'}_{a.res:g}m.tif"
        got = read_horizon(path, lat, lon)
        if got is None:
            raise SystemExit(f"no skyline at {lat},{lon} in {path}")
        az, el = got
        print(f"skyline at {lat},{lon} from {path.name} ({az.size} azimuths, deg from north through east)")
        for k in range(0, az.size, max(1, az.size // 36)):
            print(f"  az {az[k]:6.1f}  elev {el[k]:6.2f}")
        print(f"  max {el.max():.2f} deg at az {az[el.argmax()]:.1f}, min {el.min():.2f} deg")
        return
    if a.status:
        for f in sorted(OUT_DIR.glob("progress_*.json")):
            d = json.loads(f.read_text())
            print(f"{d['run']:20s} {d['state']:8s} {d['percent']:6.2f}%  {d['elapsed_s']:8.1f} s  eta {d['eta_s']} s  "
                  f"({d.get('grid')}, {d.get('steps')} steps)" + (f"  ERROR {d['error']}" if d.get("error") else ""))
        return
    bbox = tuple(float(v) for v in a.bbox.split(",")) if a.bbox else None
    start = datetime.fromisoformat(a.start).replace(tzinfo=timezone.utc)
    if not a.region:
        ap.error("region (south or north) is required")
    tag = f"{a.region}_{a.res:g}m" + ("_test" if bbox else "")
    try:
        print(run(a.region, a.res, start, a.years, a.step_min, bbox, tag=tag, backend=a.backend,
                  save_horizons=a.save_horizons, horizons_only=a.horizons_only))
    except BaseException as exc:
        f = progress_path(tag + ("_horizons" if a.horizons_only else ""))
        prev = json.loads(f.read_text()) if f.exists() else {"run": tag}
        prev.update(state="failed", error=f"{type(exc).__name__}: {exc}")
        f.write_text(json.dumps(prev, indent=2))
        raise


if __name__ == "__main__":
    main()
