"""Step 14: which places on the Moon satisfy power and comms constraints during a mission window.

For every cell of the step 13 horizon grid (or a region, or one site) and a window [start, end]:
    sun_lit_fraction         fraction of the window with the Sun's centre above the skyline
                             (= at least half the disc visible, the dark threshold of step 12)
    sun_longest_dark_h       longest continuous period with the Sun's centre below the skyline
    sun_dark_periods         number of such periods (touching the window edges counts)
    earth_visible_fraction   the same for Earth (direct-to-Earth comms)
    earth_longest_blackout_h
    earth_blackout_periods
    pass                     1 where all the given constraints hold, else 0

Method (no time stepping):
1. Sun and Earth positions in the Moon-fixed frame (DE440 + MOON_ME, same kernels as step 12) are
   sampled every 6 h across the window and joined by cubic splines (error < 0.01 arcsec; one
   evaluation = one division + three cubics).
2. Per cell, g(t) = elevation of the body's centre - skyline at its azimuth (linear between the
   360 stored azimuths). The body's direction moves at most OMEGA (max angular rate over the
   window, x 1.3 margin), so no crossing g = 0 can happen sooner than:
       (e - H_max)/OMEGA            while the body is above the highest skyline point,
       (H_min - e)/OMEGA            while it is below the lowest one,
       |g| / (OMEGA (1 + S/cos H_max))  in between (S = steepest skyline slope, deg per deg).
   Steps of that size never jump over a crossing (except flickers shorter than MIN_STEP_MIN), are
   large when the body is far from the skyline and shrink only near it. Each sign change is then
   solved to 1 s by the Illinois method. Validated against 1-minute brute force (--validate).

Horizons: the step 13 files (out/horizons_global/), or --live to compute them on the spot with
step 13's own kernel (small regions; for tests before the GPU results arrive).

Run (pipeline venv):
    python steps/14_mission_window.py --start 2027-03-05 --days 4 --min-sun 0.95 --max-dark-h 6
    python steps/14_mission_window.py --start 2027-03-05 --days 60 --max-dark-h 100 --lat -90,-80
    python steps/14_mission_window.py --site -89.45,-137.0 --start 2027-03-05 --days 60 --live
    python steps/14_mission_window.py --validate 300 --start 2027-03-05 --days 60    # vs brute force
Output: out/mission_window/window_<start>_<days>d.tif (float32 bands, see BANDS), top sites CSV.
"""
from __future__ import annotations

import argparse
import csv
import importlib.util
import math
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import rasterio
from numba import njit, prange
from scipy.interpolate import CubicSpline

PIPELINE = Path(__file__).resolve().parents[1]
OUT_DIR = PIPELINE / "out" / "mission_window"


def _load(name, file):
    spec = importlib.util.spec_from_file_location(name, PIPELINE / "steps" / file)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


S12 = _load("step12", "12_visibility.py")
S13 = _load("step13", "13_global_horizons.py")

KNOT_MIN = 360.0           # spline knots every 6 h
MIN_STEP_MIN = 0.5         # crossings closer together than this may be skipped (flickers)
TOL_MIN = 1.0 / 60.0       # crossing times solved to 1 s
OMEGA_MARGIN = 1.3
BANDS = ["sun_lit_fraction", "sun_longest_dark_h", "sun_dark_periods",
         "earth_visible_fraction", "earth_longest_blackout_h", "earth_blackout_periods", "pass"]


# ---------------------------------------------------------------- body tracks
class Track:
    """Cubic spline of a body's Moon-fixed position (km) on uniform knots; times in minutes from t0."""

    def __init__(self, t0: datetime, pos_km: np.ndarray):
        self.t0 = t0
        t = np.arange(pos_km.shape[0]) * KNOT_MIN
        sp = CubicSpline(t, pos_km, axis=0)
        self.coef = np.ascontiguousarray(np.transpose(sp.c, (1, 2, 0)))  # (piece, xyz, [u^3, u^2, u, 1])
        self.end_min = float(t[-1])
        tt = np.arange(0, t[-1], 30.0)
        d = sp(tt)
        v = sp(tt, 1)
        r = np.linalg.norm(d, axis=1)
        rate = np.linalg.norm(v - d * ((d * v).sum(1) / r ** 2)[:, None], axis=1) / r  # rad/min, transverse
        self.omega_deg_min = float(np.degrees(rate.max()) * OMEGA_MARGIN)
        # rates of the body's Moon-fixed longitude and latitude (deg/min), for the per-latitude
        # elevation bound |de/dt| <= (|dlat/dt| + cos(phi) cos(lat) |dlon/dt|) / cos(e)
        rho2 = d[:, 0] ** 2 + d[:, 1] ** 2
        dlon = (d[:, 0] * v[:, 1] - d[:, 1] * v[:, 0]) / rho2
        dlat = (v[:, 2] * rho2 - d[:, 2] * (d[:, 0] * v[:, 0] + d[:, 1] * v[:, 1])) / (r ** 2 * np.sqrt(rho2))
        self.lon_rate = float(np.degrees(np.abs(dlon * np.sqrt(rho2) / r).max()) * OMEGA_MARGIN)  # times cos(lat)
        self.lat_rate = float(np.degrees(np.abs(dlat).max()) * OMEGA_MARGIN)


def body_tracks(start: datetime, end: datetime):
    pad = timedelta(days=1)
    t0 = start - pad
    years = ((end + pad) - t0).total_seconds() / (365.25 * 86400)
    sun, earth, _ = S12.body_vectors(t0, years, KNOT_MIN)
    return Track(t0, sun), Track(t0, earth)


# ---------------------------------------------------------------- per-cell solver
@njit(cache=True, fastmath=True)
def _g(coef, t, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz, hor):
    """Body centre elevation minus skyline (degrees) at time t (minutes from the track origin)."""
    k = int(t / KNOT_MIN)
    if k < 0:
        k = 0
    if k > coef.shape[0] - 1:
        k = coef.shape[0] - 1
    u = t - k * KNOT_MIN
    x = ((coef[k, 0, 0] * u + coef[k, 0, 1]) * u + coef[k, 0, 2]) * u + coef[k, 0, 3] - px
    y = ((coef[k, 1, 0] * u + coef[k, 1, 1]) * u + coef[k, 1, 2]) * u + coef[k, 1, 3] - py
    z = ((coef[k, 2, 0] * u + coef[k, 2, 1]) * u + coef[k, 2, 2]) * u + coef[k, 2, 3] - pz
    r = math.sqrt(x * x + y * y + z * z)
    su = (x * ux + y * uy + z * uz) / r
    e = math.degrees(math.asin(min(1.0, max(-1.0, su))))
    az = math.degrees(math.atan2(x * ex + y * ey + z * ez, x * nx + y * ny + z * nz))
    if az < 0:
        az += 360.0
    n_az = hor.shape[0]
    fa = az * n_az / 360.0
    i0 = int(fa) % n_az
    w = fa - math.floor(fa)
    h = (1 - w) * hor[i0] + w * hor[(i0 + 1) % n_az]
    return e - h, e


@njit(cache=True, fastmath=True)
def _solve_body(coef, omega, lon_rate, lat_rate, cosphi, t_a, t_b, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz,
                hor, out):
    """Scan [t_a, t_b] with guaranteed-safe steps; out = [up_fraction, longest_down_min, n_down, n_evals, n_cross]."""
    hmax = -90.0
    hmin = 90.0
    smax = 0.0
    n_az = hor.shape[0]
    for i in range(n_az):
        v = hor[i]
        if v > hmax:
            hmax = v
        if v < hmin:
            hmin = v
        d = abs(hor[(i + 1) % n_az] - v) * n_az / 360.0
        if d > smax:
            smax = d
    erate0 = lat_rate + cosphi * lon_rate  # elevation rate bound times cos(e)
    ch = math.cos(math.radians(min(max(abs(hmax), abs(hmin)) + 1.0, 85.0)))
    lband = min(omega, erate0 / ch) + smax * omega / ch
    t = t_a
    g, e = _g(coef, t, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz, hor)
    evals = 1
    up = g >= 0
    seg_start = t_a
    up_total = 0.0
    longest = 0.0
    n_down = 0
    n_cross = 0
    while t < t_b:
        if e > hmax:
            step = (e - hmax) / min(omega, erate0 / max(math.cos(math.radians(e)), 1e-6))
        elif e < hmin:
            step = (hmin - e) / min(omega, erate0 / max(math.cos(math.radians(e)), 1e-6))
        else:
            step = abs(g) / lband
        step = max(step, MIN_STEP_MIN)
        t2 = min(t + step, t_b)
        g2, e2 = _g(coef, t2, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz, hor)
        evals += 1
        if (g2 >= 0) != up:
            # Illinois (modified regula falsi) on [t, t2] to TOL_MIN
            a, fa, b, fb = t, g, t2, g2
            side = 0
            c = b
            for _ in range(60):
                if b - a <= TOL_MIN:
                    break
                c = (a * fb - b * fa) / (fb - fa) if fb != fa else 0.5 * (a + b)
                if c <= a or c >= b:
                    c = 0.5 * (a + b)
                fc, ec = _g(coef, c, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz, hor)
                evals += 1
                if (fc >= 0) == (fb >= 0):
                    b, fb = c, fc
                    if side == -1:
                        fa *= 0.5
                    side = -1
                else:
                    a, fa = c, fc
                    if side == 1:
                        fb *= 0.5
                    side = 1
            tc = 0.5 * (a + b)
            n_cross += 1
            if up:
                up_total += tc - seg_start
            else:
                dur = tc - seg_start
                n_down += 1
                if dur > longest:
                    longest = dur
            seg_start = tc
            up = not up
        t, g, e = t2, g2, e2
    if up:
        up_total += t_b - seg_start
    else:
        dur = t_b - seg_start
        n_down += 1
        if dur > longest:
            longest = dur
    out[0] = up_total / (t_b - t_a)
    out[1] = longest
    out[2] = n_down
    out[3] = evals
    out[4] = n_cross


@njit(parallel=True, cache=True, fastmath=True)
def solve_cells(lat, lon, height_m, hor_i16, scale, sun_c, sun_w, sun_lon, sun_lat, earth_c, earth_w, earth_lon,
                earth_lat, t_a, t_b, res):
    """res (n, 10): sun [frac, longest_min, n_dark, evals, cross], earth [same]."""
    n = lat.shape[0]
    R = 1737.4
    for p in prange(n):
        hor = hor_i16[p].astype(np.float64) * scale
        if hor_i16[p, 0] == -32768:
            for k in range(10):
                res[p, k] = np.nan
            continue
        la = math.radians(lat[p])
        lo = math.radians(lon[p])
        cl, sl, co, so = math.cos(la), math.sin(la), math.cos(lo), math.sin(lo)
        ux, uy, uz = cl * co, cl * so, sl
        ex, ey, ez = -so, co, 0.0
        nx, ny, nz = -sl * co, -sl * so, cl
        rr = R + height_m[p] / 1000.0
        px, py, pz = ux * rr, uy * rr, uz * rr
        o = np.empty(5)
        _solve_body(sun_c, sun_w, sun_lon, sun_lat, cl, t_a, t_b, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz, hor, o)
        for k in range(5):
            res[p, k] = o[k]
        _solve_body(earth_c, earth_w, earth_lon, earth_lat, cl, t_a, t_b, px, py, pz, ux, uy, uz, ex, ey, ez, nx, ny, nz, hor, o)
        for k in range(5):
            res[p, 5 + k] = o[k]


# ---------------------------------------------------------------- inputs
def window_minutes(track: Track, start: datetime, end: datetime):
    return (start - track.t0).total_seconds() / 60.0, (end - track.t0).total_seconds() / 60.0


def load_cells(rows: np.ndarray, cols: np.ndarray, live: bool, z: np.ndarray):
    """Skylines (n, 360) int16 for grid cells, from the step 13 files or computed live."""
    lat, lon = S13.cell_latlon(rows, cols)
    if live:
        h = S13.horizons_cpu(z, lat, lon, S13.N_AZ, S13.MAX_DIST_M, S13.CELL_M)
        return lat, lon, S13.to_int16(h)
    out = np.full((rows.size, S13.N_AZ), S13.HORIZON_NODATA, dtype=np.int16)
    for a in np.unique((rows // S13.BAND_ROWS) * S13.BAND_ROWS):
        path = S13.band_path(int(a))
        if not path.exists():
            raise SystemExit(f"missing {path.name} (step 13 output); use --live for small tests")
        sel = np.nonzero((rows // S13.BAND_ROWS) * S13.BAND_ROWS == a)[0]
        r0, r1 = rows[sel].min(), rows[sel].max() + 1
        c0, c1 = cols[sel].min(), cols[sel].max() + 1
        with rasterio.open(path) as ds:
            block = ds.read(window=rasterio.windows.Window(c0, r0 - a, c1 - c0, r1 - r0))
        out[sel] = block[:, rows[sel] - r0, cols[sel] - c0].T
    return lat, lon, out


def track_args(tracks):
    sun, earth = tracks
    return (sun.coef, sun.omega_deg_min, sun.lon_rate, sun.lat_rate,
            earth.coef, earth.omega_deg_min, earth.lon_rate, earth.lat_rate)


def run_cells(rows, cols, tracks, start, end, live, z):
    sun, earth = tracks
    lat, lon, hor = load_cells(rows, cols, live, z)
    t_a, t_b = window_minutes(sun, start, end)
    res = np.empty((rows.size, 10))
    solve_cells(lat, lon, z[rows, cols].astype(np.float64), hor, S13.HORIZON_SCALE, *track_args(tracks), t_a, t_b, res)
    return lat, lon, hor, res


def passes(res, a):
    ok = np.isfinite(res[:, 0])
    if a.min_sun is not None:
        ok &= res[:, 0] >= a.min_sun
    if a.max_dark_h is not None:
        ok &= res[:, 1] / 60.0 <= a.max_dark_h
    if a.min_earth is not None:
        ok &= res[:, 5] >= a.min_earth
    if a.max_blackout_h is not None:
        ok &= res[:, 6] / 60.0 <= a.max_blackout_h
    return ok


# ---------------------------------------------------------------- modes
def parse_time(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "")).replace(tzinfo=timezone.utc)


def mode_map(a, start, end):
    z = S13.load_terrain()
    lat0, lat1 = sorted(float(v) for v in a.lat.split(",")) if a.lat else (-90.0, 90.0)
    lon0, lon1 = sorted(float(v) for v in a.lon.split(",")) if a.lon else (-180.0, 180.0)
    r0, r1 = int((90 - lat1) * S13.PPD), int(math.ceil((90 - lat0) * S13.PPD))
    c0, c1 = int((lon0 + 180) * S13.PPD), int(math.ceil((lon1 + 180) * S13.PPD))
    r1, c1 = min(r1, S13.H), min(c1, S13.W)
    Hh, Ww = r1 - r0, c1 - c0
    t0 = time.monotonic()
    tracks = body_tracks(start, end)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    tag = f"window_{start:%Y%m%dT%H%M}_{a.days:g}d" + ("_live" if a.live else "")
    path = OUT_DIR / f"{tag}.tif"
    from rasterio.crs import CRS
    from rasterio.transform import from_origin
    profile = dict(driver="GTiff", width=Ww, height=Hh, count=len(BANDS), dtype="float32",
                   crs=CRS.from_proj4(S13.GEO_WKT),
                   transform=from_origin(-180 + c0 / S13.PPD, 90 - r0 / S13.PPD, 1 / S13.PPD, 1 / S13.PPD),
                   nodata=np.nan, tiled=True, blockxsize=256, blockysize=256, compress="deflate", predictor=3,
                   bigtiff="if_safer")
    best = []
    total_evals = 0
    chunk_rows = max(1, 200_000 // Ww)
    with rasterio.open(path, "w", **profile) as dst:
        for b, name in enumerate(BANDS, 1):
            dst.set_band_description(b, name)
        dst.update_tags(start=start.isoformat(), end=end.isoformat(), min_sun=str(a.min_sun),
                        max_dark_h=str(a.max_dark_h), min_earth=str(a.min_earth), max_blackout_h=str(a.max_blackout_h),
                        horizons="live (step 13 kernel)" if a.live else "step 13 files")
        for rr in range(r0, r1, chunk_rows):
            re_ = min(r1, rr + chunk_rows)
            rows = np.repeat(np.arange(rr, re_), Ww)
            cols = np.tile(np.arange(c0, c1), re_ - rr)
            lat, lon, _, res = run_cells(rows, cols, tracks, start, end, a.live, z)
            ok = passes(res, a)
            total_evals += np.nansum(res[:, 3]) + np.nansum(res[:, 8])
            img = np.stack([res[:, 0], res[:, 1] / 60, res[:, 2], res[:, 5], res[:, 6] / 60, res[:, 7],
                            np.where(np.isfinite(res[:, 0]), ok, np.nan)]).astype(np.float32)
            dst.write(img.reshape(len(BANDS), re_ - rr, Ww), window=rasterio.windows.Window(0, rr - r0, Ww, re_ - rr))
            for i in np.nonzero(ok)[0]:
                best.append((res[i, 0], -res[i, 1], res[i, 5], lat[i], lon[i], res[i, 1] / 60, res[i, 6] / 60))
            done = (re_ - r0) / Hh
            el = time.monotonic() - t0
            print(f"\r  {100 * done:5.1f}%  {el:6.0f} s  eta {el / done - el:6.0f} s  passing cells {len(best):,}",
                  end="", flush=True)
    n = Hh * Ww
    print(f"\n{n:,} cells in {time.monotonic() - t0:.0f} s ({total_evals / n:.0f} evaluations per cell, Sun + Earth); "
          f"{len(best):,} pass -> {path}")
    best.sort(reverse=True)
    picked = []
    for s in best:  # keep sites at least --spacing-km apart
        if all(_dist_km(s[3], s[4], p[3], p[4]) >= a.spacing_km for p in picked):
            picked.append(s)
        if len(picked) >= a.top:
            break
    csv_path = path.with_suffix(".top.csv")
    with open(csv_path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["lat_deg", "lon_deg", "sun_lit_fraction", "sun_longest_dark_h", "earth_visible_fraction",
                    "earth_longest_blackout_h"])
        for s in picked:
            w.writerow([f"{s[3]:.4f}", f"{s[4]:.4f}", f"{s[0]:.4f}", f"{s[5]:.2f}", f"{s[2]:.4f}", f"{s[6]:.2f}"])
    for s in picked[:10]:
        print(f"  {s[3]:+8.3f} {s[4]:+9.3f}  sun {100 * s[0]:5.1f}%  longest dark {s[5]:6.1f} h  "
              f"earth {100 * s[2]:5.1f}%  longest blackout {s[6]:6.1f} h")
    print(f"top {len(picked)} sites ({a.spacing_km:g} km apart) -> {csv_path}")


def _dist_km(la1, lo1, la2, lo2):
    p1, p2 = math.radians(la1), math.radians(la2)
    d = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lo2 - lo1) / 2) ** 2
    return 2 * 1737.4 * math.asin(math.sqrt(d))


def crossing_times(track, start, end, lat, lon, height_m, hor_deg):
    """Exact event list for one site (Python, for --site): [(time, 'rise'|'set')]."""
    la, lo = math.radians(lat), math.radians(lon)
    up = np.array([math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la)])
    east = np.array([-math.sin(lo), math.cos(lo), 0.0])
    north = np.cross(up, east)
    p = up * (1737.4 + height_m / 1000)
    t_a, t_b = window_minutes(track, start, end)
    args = (*p, *up, *east, *north, hor_deg)
    events = []
    t = t_a
    g, e = _g(track.coef, t, *args)
    hmax, hmin = hor_deg.max(), hor_deg.min()
    smax = np.abs(np.diff(np.append(hor_deg, hor_deg[0]))).max()
    w = track.omega_deg_min
    erate0 = track.lat_rate + math.cos(math.radians(lat)) * track.lon_rate
    ch = math.cos(math.radians(min(max(abs(hmax), abs(hmin)) + 1, 85)))
    lband = min(w, erate0 / ch) + smax * w / ch
    while t < t_b:
        ce = max(math.cos(math.radians(e)), 1e-6)
        step = (e - hmax) / min(w, erate0 / ce) if e > hmax else (hmin - e) / min(w, erate0 / ce) if e < hmin else abs(g) / lband
        t2 = min(t + max(step, MIN_STEP_MIN), t_b)
        g2, e2 = _g(track.coef, t2, *args)
        if (g2 >= 0) != (g >= 0):
            a_, b_ = t, t2
            for _ in range(40):
                m = 0.5 * (a_ + b_)
                if (_g(track.coef, m, *args)[0] >= 0) == (g >= 0):
                    a_ = m
                else:
                    b_ = m
            events.append((track.t0 + timedelta(minutes=0.5 * (a_ + b_)), "rise" if g2 >= 0 else "set"))
        t, g, e = t2, g2, e2
    return events, g  # g at the window start tells the initial state


def mode_site(a, start, end):
    lat, lon = (float(v) for v in a.site.split(","))
    z = S13.load_terrain()
    row = min(S13.H - 1, max(0, int((90 - lat) * S13.PPD)))
    col = int(((lon + 180) % 360) * S13.PPD) % S13.W
    tracks = body_tracks(start, end)
    clat, clon, hor, res = run_cells(np.array([row]), np.array([col]), tracks, start, end, a.live, z)
    hdeg = hor[0].astype(np.float64) * S13.HORIZON_SCALE
    print(f"site {clat[0]:+.4f}, {clon[0]:+.4f} (cell {row},{col}), height {z[row, col]:.0f} m; "
          f"window {start:%Y-%m-%d %H:%M} + {a.days:g} d; skyline {'live' if a.live else 'stored'}, "
          f"max {hdeg.max():.2f} deg")
    for k, (name, verb) in enumerate((("Sun", "dark"), ("Earth", "blackout"))):
        r = res[0, 5 * k:5 * k + 5]
        print(f"  {name}: {'lit' if k == 0 else 'visible'} {100 * r[0]:.2f}% of the window, longest {verb} "
              f"{r[1] / 60:.2f} h, {int(r[2])} {verb} period(s), {int(r[4])} crossings ({int(r[3])} evaluations)")
        events, _ = crossing_times(tracks[k], start, end, clat[0], clon[0], float(z[row, col]), hdeg)
        for t, kind in events[:40]:
            print(f"      {t:%Y-%m-%d %H:%M:%S} UTC  {name.lower()}{kind}")
    ok = passes(res, a)[0]
    if any(v is not None for v in (a.min_sun, a.max_dark_h, a.min_earth, a.max_blackout_h)):
        print("  constraints:", "PASS" if ok else "FAIL")


def mode_validate(a, start, end):
    """Random real cells (live skylines, 40 % polar): solver vs brute force at 1-minute steps."""
    z = S13.load_terrain()
    rng = np.random.default_rng(11)
    n = a.validate
    lat = np.concatenate([rng.uniform(-89.9, 89.9, n - 2 * (n * 2 // 10)),
                          rng.uniform(-89.95, -80, n * 2 // 10), rng.uniform(80, 89.95, n * 2 // 10)])
    lon = rng.uniform(-180, 180, lat.size)
    rows = np.minimum(S13.H - 1, ((90 - lat) * S13.PPD).astype(int))
    cols = (((lon + 180) % 360) * S13.PPD).astype(int) % S13.W
    tracks = body_tracks(start, end)
    t0 = time.monotonic()
    clat, clon, hor, res = run_cells(rows, cols, tracks, start, end, True, z)
    t_solve = time.monotonic()
    solve_cells(clat, clon, z[rows, cols].astype(np.float64), hor, S13.HORIZON_SCALE, *track_args(tracks),
                *window_minutes(tracks[0], start, end), res)
    t_solve = time.monotonic() - t_solve
    t_a, t_b = window_minutes(tracks[0], start, end)
    tb = np.arange(t_a, t_b, 1.0)
    worst = np.zeros(4)
    mism = 0
    for i in range(lat.size):
        hdeg = hor[i].astype(np.float64) * S13.HORIZON_SCALE
        la, lo = math.radians(clat[i]), math.radians(clon[i])
        up = np.array([math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la)])
        east = np.array([-math.sin(lo), math.cos(lo), 0.0])
        north = np.cross(up, east)
        p = up * (1737.4 + z[rows[i], cols[i]] / 1000)
        for k, tr in enumerate(tracks):
            g = np.array([_g(tr.coef, t, *p, *up, *east, *north, hdeg)[0] for t in tb])
            upm = g >= 0
            frac = upm.mean()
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
            d_frac = abs(frac - res[i, 5 * k]) * (t_b - t_a)  # minutes
            d_long = abs(longest - res[i, 5 * k + 1])
            worst[2 * k] = max(worst[2 * k], d_frac)
            worst[2 * k + 1] = max(worst[2 * k + 1], d_long)
            tol = 1.0 + res[i, 5 * k + 4]  # 1-minute brute force: up to 1 min rounding per crossing
            if len(runs) != res[i, 5 * k + 2] or d_long > 2 or d_frac > tol:
                mism += 1
                print(f"   mismatch {clat[i]:+.3f},{clon[i]:+.3f} {('sun', 'earth')[k]}: brute {len(runs)} periods, "
                      f"longest {longest} min, frac {frac:.5f} | solver {int(res[i, 5 * k + 2])}, "
                      f"{res[i, 5 * k + 1]:.1f} min, {res[i, 5 * k]:.5f}")
    ev = res[:, 3] + res[:, 8]
    print(f"{lat.size} cells x 2 bodies vs brute force ({tb.size:,} one-minute steps each): {mism} mismatches; "
          f"worst |lit time| diff Sun {worst[0]:.1f} min, Earth {worst[2]:.1f} min; worst |longest dark| diff "
          f"Sun {worst[1]:.1f} min, Earth {worst[3]:.1f} min")
    print(f"evaluations per cell (Sun + Earth): median {np.median(ev):.0f}, p95 {np.percentile(ev, 95):.0f}, "
          f"max {ev.max():.0f}; solver time {t_solve / lat.size * 1e6:.1f} us per cell "
          f"(whole Moon ~{t_solve / lat.size * S13.W * S13.H / 60:.0f} min on this machine, plus reading the skylines)")
    assert mism == 0, "solver disagrees with brute force"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--start", required=True, help="window start, UTC (YYYY-MM-DD or YYYY-MM-DDTHH:MM)")
    ap.add_argument("--days", type=float, required=True, help="window length in days")
    ap.add_argument("--min-sun", type=float, default=None, help="minimum lit fraction (0-1)")
    ap.add_argument("--max-dark-h", type=float, default=None, help="maximum continuous darkness (hours)")
    ap.add_argument("--min-earth", type=float, default=None, help="minimum Earth-visible fraction (0-1)")
    ap.add_argument("--max-blackout-h", type=float, default=None, help="maximum continuous comms blackout (hours)")
    ap.add_argument("--lat", default=None, help="LAT0,LAT1 region (default whole Moon)")
    ap.add_argument("--lon", default=None, help="LON0,LON1 region (default all)")
    ap.add_argument("--site", default=None, help="LAT,LON: one site, with its rise/set times")
    ap.add_argument("--live", action="store_true", help="compute skylines on the spot (small regions, tests)")
    ap.add_argument("--top", type=int, default=50)
    ap.add_argument("--spacing-km", type=float, default=10.0)
    ap.add_argument("--validate", type=int, default=0, help="N random cells vs brute force, then exit")
    argv = sys.argv[1:]
    for i, arg in enumerate(argv[:-1]):
        if arg in ("--lat", "--lon", "--site") and argv[i + 1].startswith("-"):
            argv[i:i + 2] = [f"{arg}={argv[i + 1]}"]
    a = ap.parse_args(argv)
    start = parse_time(a.start)
    end = start + timedelta(days=a.days)
    if a.validate:
        mode_validate(a, start, end)
    elif a.site:
        mode_site(a, start, end)
    else:
        mode_map(a, start, end)


if __name__ == "__main__":
    main()
