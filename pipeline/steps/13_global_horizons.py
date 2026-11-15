"""Step 13: horizon (skyline) of every point on the whole Moon at 32 pixels/degree (~0.95 km).

Real data only: LOLA/Kaguya SLDEM2015 (60S-60N, 512 px/deg) and the LOLA 60 m polar maps
(60-90 deg N and S), merged into one global height map, and horizons ray-marched on it.

Grid: geographic lat/lon, 32 px/deg, 11520 x 5760 cells, longitudes -180..180, latitudes 90..-90,
cell centres at (k + 0.5) / 32 deg. Heights in metres relative to the 1737.4 km sphere.

Horizon: for each cell and each of N_AZ = 360 azimuths (deg from local north through east, same
convention as step 12), rays follow great circles from the cell (observer 2 m above the ground)
out to MAX_DIST_M, step = max(one cell, 1 % of the distance). Elevation angle uses the exact
spherical geometry: a point at height hs and angular distance delta is seen at
    atan2((hs - h0) - (R + hs) * 2 sin^2(delta / 2), (R + hs) * sin(delta)).
The same horizon is used by step 12 at the poles; the two are compared in --selftest.

Output: out/horizons_global/horizons_32ppd_r<row>.tif, one file per band of BAND_ROWS rows
(32 files). Each: N_AZ int16 bands, band b = azimuth (b-1) deg, value = horizon elevation in
0.01 deg, nodata -32768, pixel-interleaved (one read returns a whole skyline). Files are written
to .partial and renamed when complete, so a stopped run resumes where it stopped.

Run (pipeline venv; the terrain file is built once from the raw DEMs, or copied in):
    python steps/13_global_horizons.py --build-terrain      # needs SLDEM2015 + polar 60 m maps
    python steps/13_global_horizons.py --selftest           # CPU vs GPU, and vs step 12 at the poles
    python steps/13_global_horizons.py                      # full run (GPU if available)
    python steps/13_global_horizons.py --status             # progress, any time
    python steps/13_global_horizons.py --horizon-at -89.45,-137.0
    python steps/13_global_horizons.py --rows 2880-2884     # quick test on a few rows
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
if not hasattr(np, "row_stack"):  # numba-cuda <= 0.30 still references np.row_stack (removed in NumPy 2.4)
    np.row_stack = np.vstack
import rasterio
from numba import cuda, njit, prange
from numba import float32 as f32
from rasterio.enums import Resampling

PIPELINE = Path(__file__).resolve().parents[1]
RAW = PIPELINE / "raw" / "dem"
SLDEM = RAW / "sldem2015"
POLAR = RAW / "lola_polar"
TERRAIN = PIPELINE / "out" / "terrain" / "moon_terrain_32ppd.tif"
OUT_DIR = PIPELINE / "out" / "horizons_global"
PROGRESS = OUT_DIR / "progress.json"

PPD = 32
W, H = 360 * PPD, 180 * PPD
R_MOON_M = 1737400.0
CELL_M = 2 * math.pi * R_MOON_M / W  # ~947.6 m along the equator and along meridians
N_AZ = 360
MAX_DIST_M = 150_000.0
OBSERVER_H_M = 2.0
HORIZON_SCALE = 0.01
HORIZON_NODATA = -32768
BAND_ROWS = 180
GEO_WKT = "+proj=longlat +R=1737400 +no_defs"


# ---------------------------------------------------------------- terrain
def build_terrain() -> Path:
    """Merge SLDEM2015 (|lat| <= 60) and the 60 m polar maps (|lat| > 60) into the 32 px/deg grid.

    SLDEM tiles are block-averaged 16 x 16 (512 -> 32 px/deg, exact alignment); the polar maps are
    averaged onto the lat/lon cells by GDAL. Checked: every cell filled, and the seam at 60 deg."""
    from rasterio.crs import CRS
    from rasterio.transform import from_origin
    from rasterio.warp import reproject

    tiles = sorted(SLDEM.glob("SLDEM2015_512_*_FLOAT.LBL"))
    if len(tiles) != 32:
        raise SystemExit(f"expected 32 SLDEM2015 tiles in {SLDEM}, found {len(tiles)}")
    z = np.full((H, W), np.nan, dtype=np.float32)
    t0 = time.monotonic()
    for i, t in enumerate(tiles):
        # name: SLDEM2015_512_<lat0><N|S>_<lat1><N|S>_<lon0>_<lon1>_FLOAT (lon 0..360 east)
        parts = t.stem.split("_")
        lat_a = int(parts[2][:-1]) * (1 if parts[2][-1] == "N" else -1)
        lat_b = int(parts[3][:-1]) * (1 if parts[3][-1] == "N" else -1)
        lon0 = int(parts[4])
        with rasterio.open(t) as ds:
            a = ds.read(1)
            bad = ~np.isfinite(a) | (a < -1e30)
            a = np.where(bad, np.nan, a * 1000.0)  # km -> m
        f = 512 // PPD
        hh, ww = a.shape[0] // f, a.shape[1] // f
        blk = np.nanmean(a[:hh * f, :ww * f].reshape(hh, f, ww, f), axis=(1, 3)).astype(np.float32)
        row0 = round((90 - max(lat_a, lat_b)) * PPD)
        col0 = round(((lon0 + 180) % 360) * PPD)
        z[row0:row0 + hh, col0:col0 + ww] = blk
        print(f"  SLDEM {i + 1}/32 {t.stem}  ({time.monotonic() - t0:.0f} s)", flush=True)
    dst_tr = from_origin(-180.0, 90.0, 1.0 / PPD, 1.0 / PPD)
    geo = CRS.from_proj4(GEO_WKT)
    for name, rows in (("LDEM_60N_60M.LBL", slice(0, 30 * PPD)), ("LDEM_60S_60M.LBL", slice(150 * PPD, H))):
        with rasterio.open(POLAR / name) as ds:
            src = ds.read(1).astype(np.float32)
            src = np.where(src == ds.nodata, np.nan, src * ds.scales[0])
            part = np.full((rows.stop - rows.start, W), np.nan, dtype=np.float32)
            reproject(src, part, src_transform=ds.transform, src_crs=ds.crs, src_nodata=np.nan,
                      dst_transform=dst_tr * dst_tr.translation(0, rows.start), dst_crs=geo,
                      dst_nodata=np.nan, resampling=Resampling.average, num_threads=8)
        z[rows] = part
        print(f"  polar {name} done ({time.monotonic() - t0:.0f} s)", flush=True)
    holes = np.argwhere(np.isnan(z))
    if len(holes) > 1000:
        raise SystemExit(f"terrain has {len(holes)} empty cells; check the raw DEMs")
    for r, c in holes:  # isolated gaps only: fill with the mean of the valid neighbours
        la, lo = cell_latlon(np.array([r]), np.array([c]))
        nb = z[max(0, r - 1):r + 2, [(c - 1) % W, c, (c + 1) % W]]
        if np.isfinite(nb).sum() < 3:
            raise SystemExit(f"terrain gap at {la[0]:.3f}, {lo[0]:.3f} is not isolated; check the raw DEMs")
        z[r, c] = np.nanmean(nb)
        print(f"  filled isolated empty cell at lat {la[0]:.3f}, lon {lo[0]:.3f} from its neighbours")
    seam = [float(np.nanmean(np.abs(z[r - 1] - z[r]))) for r in (30 * PPD, 150 * PPD)]
    inner = float(np.nanmean(np.abs(np.diff(z[40 * PPD:41 * PPD], axis=0))))
    print(f"  seam check: mean |row jump| at 60N {seam[0]:.1f} m, 60S {seam[1]:.1f} m (typical {inner:.1f} m)")
    TERRAIN.parent.mkdir(parents=True, exist_ok=True)
    profile = dict(driver="GTiff", width=W, height=H, count=1, dtype="float32", crs=geo, transform=dst_tr,
                   nodata=None, tiled=True, blockxsize=512, blockysize=512, compress="deflate", predictor=3,
                   num_threads="all_cpus")
    with rasterio.open(TERRAIN, "w", **profile) as dst:
        dst.write(z, 1)
        dst.update_tags(units="metre above 1737.4 km sphere", grid="32 px/deg geographic, cell centres",
                        sources="SLDEM2015 512 px/deg (|lat|<=60, 16x16 block mean); LOLA LDEM_60N/60S_60M (average)")
    print(f"wrote {TERRAIN} ({TERRAIN.stat().st_size / 1e6:.0f} MB) in {time.monotonic() - t0:.0f} s")
    return TERRAIN


def load_terrain() -> np.ndarray:
    if not TERRAIN.exists():
        raise SystemExit(f"missing {TERRAIN}: run --build-terrain, or copy the file there")
    with rasterio.open(TERRAIN) as ds:
        if (ds.width, ds.height) != (W, H):
            raise SystemExit(f"{TERRAIN} is {ds.width}x{ds.height}, expected {W}x{H}")
        return np.ascontiguousarray(ds.read(1), dtype=np.float32)


def cell_latlon(rows: np.ndarray, cols: np.ndarray):
    return 90.0 - (rows + 0.5) / PPD, -180.0 + (cols + 0.5) / PPD


# ---------------------------------------------------------------- CPU kernel (float64)
@njit(cache=True, fastmath=True)
def _sample(z, lat, lon):
    """Bilinear height at (lat, lon) radians; longitude wraps, latitude clamps at the poles."""
    nr, nc = z.shape
    c = (lon * (180.0 / math.pi) + 180.0) * PPD - 0.5
    r = (90.0 - lat * (180.0 / math.pi)) * PPD - 0.5
    if r < 0.0:
        r = 0.0
    if r > nr - 1.0:
        r = nr - 1.0
    i = int(math.floor(r))
    if i > nr - 2:
        i = nr - 2
    fr = r - i
    jf = math.floor(c)
    fc = c - jf
    j = int(jf) % nc
    j1 = (j + 1) % nc
    return ((1 - fr) * ((1 - fc) * z[i, j] + fc * z[i, j1]) + fr * ((1 - fc) * z[i + 1, j] + fc * z[i + 1, j1]))


@njit(parallel=True, cache=True, fastmath=True)
def horizons_cpu(z, lat_deg, lon_deg, n_az, max_dist, step0):
    n = lat_deg.shape[0]
    out = np.empty((n, n_az), dtype=np.float32)
    R = R_MOON_M
    for p in prange(n):
        la = math.radians(lat_deg[p])
        lo = math.radians(lon_deg[p])
        cl, sl, co, so = math.cos(la), math.sin(la), math.cos(lo), math.sin(lo)
        ux, uy, uz = cl * co, cl * so, sl
        ex, ey, ez = -so, co, 0.0
        nx, ny, nz = -sl * co, -sl * so, cl
        h0 = _sample(z, la, lo) + OBSERVER_H_M
        for a in range(n_az):
            az = 2 * math.pi * a / n_az
            sa, ca = math.sin(az), math.cos(az)
            tx, ty, tz = sa * ex + ca * nx, sa * ey + ca * ny, sa * ez + ca * nz
            best = -0.5 * math.pi
            d = step0
            while d < max_dist:
                dl = d / R
                cd, sd = math.cos(dl), math.sin(dl)
                qx, qy, qz = ux * cd + tx * sd, uy * cd + ty * sd, uz * cd + tz * sd
                hs = _sample(z, math.atan2(qz, math.hypot(qx, qy)), math.atan2(qy, qx))
                s2 = math.sin(0.5 * dl)
                ang = math.atan2((hs - h0) - (R + hs) * 2.0 * s2 * s2, (R + hs) * sd)
                if ang > best:
                    best = ang
                d += max(step0, 0.01 * d)
            out[p, a] = best
    return out


# ---------------------------------------------------------------- CUDA kernel (float32)
# One thread per (cell, azimuth). Positions use unit vectors (no asin near the poles) and the
# elevation formula avoids subtracting two ~R numbers, so float32 keeps ~0.001 deg. Launches
# are sized to ~0.5 s so a GPU that also drives a display never hits the Windows ~2 s watchdog.
_DEG = np.float32(math.pi / 180.0)
_RAD2DEG = np.float32(180.0 / math.pi)


@cuda.jit(device=True, inline=True)
def _sample_gpu(z, lat, lon):
    nr = z.shape[0]
    nc = z.shape[1]
    c = (lon * _RAD2DEG + f32(180.0)) * f32(PPD) - f32(0.5)
    r = (f32(90.0) - lat * _RAD2DEG) * f32(PPD) - f32(0.5)
    r = min(max(r, f32(0.0)), f32(nr - 1))
    i = min(int(math.floor(r)), nr - 2)
    fr = r - f32(i)
    jf = math.floor(c)
    fc = c - jf
    j = int(jf) % nc
    if j < 0:
        j += nc
    j1 = (j + 1) % nc
    return ((f32(1) - fr) * ((f32(1) - fc) * z[i, j] + fc * z[i, j1])
            + fr * ((f32(1) - fc) * z[i + 1, j] + fc * z[i + 1, j1]))


@cuda.jit
def horizons_gpu(z, lat_deg, lon_deg, n_az, max_dist, step0, out):
    tid = cuda.grid(1)
    n = lat_deg.shape[0]
    if tid >= n * n_az:
        return
    p = tid // n_az
    a = tid - p * n_az
    R = R_MOON_M
    la = math.radians(lat_deg[p])
    lo = math.radians(lon_deg[p])
    cl, sl, co, so = math.cos(la), math.sin(la), math.cos(lo), math.sin(lo)
    ux, uy, uz = cl * co, cl * so, sl
    ex, ey, ez = -so, co, 0.0
    nx, ny, nz = -sl * co, -sl * so, cl
    h0 = _sample_gpu(z, f32(la), f32(lo)) + f32(OBSERVER_H_M)
    az = 2.0 * math.pi * a / n_az
    sa, ca = math.sin(az), math.cos(az)
    tx, ty, tz = sa * ex + ca * nx, sa * ey + ca * ny, sa * ez + ca * nz
    best = f32(-0.5 * math.pi)
    d = step0
    while d < max_dist:
        dl = d / R
        cd, sd = math.cos(dl), math.sin(dl)
        qx, qy, qz = ux * cd + tx * sd, uy * cd + ty * sd, uz * cd + tz * sd
        hs = _sample_gpu(z, f32(math.atan2(qz, math.sqrt(qx * qx + qy * qy))), f32(math.atan2(qy, qx)))
        s2 = math.sin(0.5 * dl)
        ang = f32(math.atan2((hs - h0) - (R + hs) * 2.0 * s2 * s2, (R + hs) * sd))
        if ang > best:
            best = ang
        d += max(step0, 0.01 * d)
    out[p, a] = best


class GpuRunner:
    def __init__(self, z, target_launch_s=0.5):
        self.z = cuda.to_device(z)
        self.chunk = 4096
        self.target = target_launch_s

    def horizons(self, lat, lon):
        n = lat.size
        out = np.empty((n, N_AZ), dtype=np.float32)
        i = 0
        while i < n:
            j = min(n, i + self.chunk)
            d_out = cuda.device_array((j - i, N_AZ), dtype=np.float32)
            threads = 256
            blocks = ((j - i) * N_AZ + threads - 1) // threads
            start = time.perf_counter()
            horizons_gpu[blocks, threads](self.z, cuda.to_device(lat[i:j].astype(np.float32)),
                                          cuda.to_device(lon[i:j].astype(np.float32)), np.int32(N_AZ),
                                          np.float32(MAX_DIST_M), np.float32(CELL_M), d_out)
            cuda.synchronize()
            took = time.perf_counter() - start
            out[i:j] = d_out.copy_to_host()
            if took < self.target / 2:
                self.chunk = min(self.chunk * 2, 1 << 20)
            elif took > self.target * 2 and self.chunk > 64:
                self.chunk //= 2
            i = j
        return out


def compute(z, lat, lon, gpu):
    if gpu is not None:
        return gpu.horizons(lat, lon)
    return horizons_cpu(z, lat, lon, N_AZ, MAX_DIST_M, CELL_M)


def to_int16(hor_rad: np.ndarray) -> np.ndarray:
    d = np.degrees(hor_rad) / HORIZON_SCALE
    return np.where(np.isfinite(d), np.clip(np.rint(d), -32767, 32767), HORIZON_NODATA).astype(np.int16)


# ---------------------------------------------------------------- driver
def band_path(row0: int) -> Path:
    return OUT_DIR / f"horizons_32ppd_r{row0:04d}.tif"


def write_progress(state, done_rows, total_rows, t0, rows_this_run, extra=None):
    elapsed = time.monotonic() - t0
    rate = rows_this_run / elapsed if elapsed > 0 and rows_this_run else 0.0
    eta = (total_rows - done_rows) / rate if rate else None
    d = {"state": state, "rows_done": done_rows, "rows_total": total_rows,
         "percent": round(100 * done_rows / total_rows, 2), "elapsed_s": round(elapsed, 1),
         "eta_s": round(eta, 1) if eta is not None else None,
         "eta_utc": (datetime.now(timezone.utc) + timedelta(seconds=eta)).strftime("%Y-%m-%dT%H:%M:%SZ") if eta else None,
         "updated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
    d.update(extra or {})
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    tmp = PROGRESS.with_suffix(".tmp")
    tmp.write_text(json.dumps(d, indent=2))
    for _ in range(5):
        try:
            tmp.replace(PROGRESS)
            break
        except OSError:
            time.sleep(0.05)


def run(backend="auto", rows=None) -> None:
    from rasterio.crs import CRS
    from rasterio.transform import from_origin
    z = load_terrain()
    if backend == "auto":
        backend = "cuda" if cuda.is_available() else "cpu"
    gpu = GpuRunner(z) if backend == "cuda" else None
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    if rows:
        r0, r1 = rows
        bands = [(r0, r1)]
        test = True
    else:
        bands = [(r, min(H, r + BAND_ROWS)) for r in range(0, H, BAND_ROWS)]
        test = False
    total = sum(b - a for a, b in bands)
    done = sum(b - a for a, b in bands if not test and band_path(a).exists())
    t0 = time.monotonic()
    this_run = 0
    extra = {"backend": backend, "grid": f"{W}x{H} at {PPD} px/deg", "output": str(OUT_DIR), "n_azimuths": N_AZ}
    write_progress("running", done, total, t0, this_run, extra)
    geo = CRS.from_proj4(GEO_WKT)
    cols = np.arange(W)
    rows_per_chunk = 4
    for a, b in bands:
        final = OUT_DIR / f"horizons_32ppd_test_r{a:04d}_{b:04d}.tif" if test else band_path(a)
        if final.exists() and not test:
            continue
        part = final.with_suffix(".partial")
        profile = dict(driver="GTiff", width=W, height=b - a, count=N_AZ, dtype="int16", crs=geo,
                       transform=from_origin(-180.0, 90.0 - a / PPD, 1.0 / PPD, 1.0 / PPD),
                       nodata=HORIZON_NODATA, tiled=True, blockxsize=256, blockysize=16 if b - a >= 16 else 16,
                       interleave="pixel", compress="deflate", predictor=2, num_threads="all_cpus", bigtiff="yes")
        with rasterio.open(part, "w", **profile) as dst:
            dst.update_tags(units=f"{HORIZON_SCALE} deg", azimuth="band b = (b-1) deg from local north through east",
                            n_azimuths=str(N_AZ), max_dist_m=str(MAX_DIST_M), observer_height_m=str(OBSERVER_H_M),
                            curvature="exact spherical", terrain=TERRAIN.name, ppd=str(PPD))
            for r in range(a, b, rows_per_chunk):
                r1 = min(b, r + rows_per_chunk)
                rr = np.repeat(np.arange(r, r1), W)
                cc = np.tile(cols, r1 - r)
                lat, lon = cell_latlon(rr, cc)
                hz = to_int16(compute(z, lat, lon, gpu))
                dst.write(np.ascontiguousarray(hz.T).reshape(N_AZ, r1 - r, W),
                          window=rasterio.windows.Window(0, r - a, W, r1 - r))
                this_run += r1 - r
                write_progress("running", done + this_run, total, t0, this_run, extra)
        part.replace(final)
    write_progress("done", total, total, t0, this_run, extra)
    print(f"done: {total} rows in {time.monotonic() - t0:.0f} s -> {OUT_DIR}")


def read_horizon(lat_deg: float, lon_deg: float):
    """Skyline at the cell containing (lat, lon): (azimuths deg from north through east, elevations deg)."""
    row = min(H - 1, max(0, int((90.0 - lat_deg) * PPD)))
    col = int(((lon_deg + 180.0) % 360.0) * PPD) % W
    a = (row // BAND_ROWS) * BAND_ROWS
    path = band_path(a)
    if not path.exists():
        return None
    with rasterio.open(path) as ds:
        v = ds.read(window=rasterio.windows.Window(col, row - a, 1, 1))[:, 0, 0]
    if (v == HORIZON_NODATA).any():
        return None
    return np.arange(v.size) * 360.0 / v.size, v * HORIZON_SCALE


def status() -> None:
    if not PROGRESS.exists():
        print("no run yet")
        return
    d = json.loads(PROGRESS.read_text())
    files = sorted(OUT_DIR.glob("horizons_32ppd_r*.tif"))
    size = sum(f.stat().st_size for f in files) / 1e9
    print(f"{d['state']:8s} {d['percent']:6.2f}%  rows {d['rows_done']}/{d['rows_total']}  "
          f"elapsed {d['elapsed_s']:.0f} s  eta {d['eta_s']} s ({d.get('eta_utc')})  "
          f"backend {d.get('backend')}  {len(files)}/{H // BAND_ROWS} files, {size:.1f} GB"
          + (f"  ERROR {d['error']}" if d.get("error") else ""))


def selftest(backend: str) -> None:
    """1) GPU vs CPU on real cells (incl. near the poles and the date line); 2) this lat/lon horizon
    vs step 12's polar-stereographic horizon at the same points (independent geometry code);
    3) physics: crater floors see a raised skyline, peaks a lowered one."""
    t0 = time.monotonic()
    z = load_terrain()
    rng = np.random.default_rng(3)
    lat = np.concatenate([rng.uniform(-89.9, 89.9, 120), [89.97, -89.97, 0.01, -45.0], rng.uniform(-80, -66, 40)])
    lon = np.concatenate([rng.uniform(-180, 180, 120), [10.0, -170.0, 179.99, -179.99], rng.uniform(-180, 180, 40)])
    hc = horizons_cpu(z, lat, lon, N_AZ, MAX_DIST_M, CELL_M)
    if backend == "cuda":
        if not cuda.is_available():
            raise SystemExit("no CUDA GPU found (driver / numba-cuda missing?)")
        hg = GpuRunner(z).horizons(lat, lon)
        dd = np.degrees(np.abs(hg - hc))
        dg, d999 = float(dd.max()), float(np.percentile(dd, 99.9))
        print(f"GPU vs CPU: horizon difference p99.9 {d999:.4f} deg, max {dg:.4f} deg over {lat.size} cells x {N_AZ} "
              f"azimuths (GPU float32; the worst values are right at the poles)")
        assert d999 < 0.05 and dg < 0.25, f"GPU and CPU horizons differ (p99.9 {d999} deg, max {dg} deg)"
    # step 12 comparison: its polar kernel on the polar map resampled to the same cell size
    lbl = POLAR / "LDEM_60S_60M.LBL"
    if lbl.exists():
        import importlib.util
        spec = importlib.util.spec_from_file_location("vis12", Path(__file__).with_name("12_visibility.py"))
        v12 = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(v12)
        from rasterio.crs import CRS
        from rasterio.warp import transform as warp_transform
        zp, tr, crs = v12.load_terrain("south", CELL_M)
        sel = slice(124, None)
        x, y = warp_transform(CRS.from_proj4(GEO_WKT), crs, lon[sel].tolist(), lat[sel].tolist())
        hp = v12.horizons(zp, tr.c, tr.f, CELL_M, np.array(x), np.array(y), 1.0, N_AZ, MAX_DIST_M)
        # (a) geometry: the same smooth synthetic landscape (Gaussian mountains, 0.5-4 km high,
        # 8-40 km wide) evaluated exactly on both grids, so only the ray geometry differs
        mrng = np.random.default_rng(7)
        m_lat = np.radians(mrng.uniform(-86, -62, 400))
        m_lon = np.radians(mrng.uniform(-180, 180, 400))
        m_h = mrng.uniform(500, 4000, 400)
        m_s = mrng.uniform(8e3, 40e3, 400) / R_MOON_M
        mv = np.stack([np.cos(m_lat) * np.cos(m_lon), np.cos(m_lat) * np.sin(m_lon), np.sin(m_lat)], 1)

        def landscape(la_deg, lo_deg):
            la, lo = np.radians(la_deg), np.radians(lo_deg)
            v = np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], 1)
            out = np.zeros(la.size)
            for k in range(0, la.size, 200_000):
                ang = np.arccos(np.clip(v[k:k + 200_000] @ mv.T, -1, 1))
                out[k:k + 200_000] = (m_h * np.exp(-0.5 * (ang / m_s) ** 2)).sum(1)
            return out.astype(np.float32)

        rows_cap = np.nonzero(90.0 - (np.arange(H) + 0.5) / PPD < -59.0)[0]
        zt = np.zeros_like(z)
        g_lat, g_lon = cell_latlon(np.repeat(rows_cap, W), np.tile(np.arange(W), rows_cap.size))
        zt[rows_cap] = landscape(g_lat, g_lon).reshape(rows_cap.size, W)
        pr, pc = np.mgrid[0:zp.shape[0], 0:zp.shape[1]]
        sx, sy = tr.c + (pc.ravel() + 0.5) * CELL_M, tr.f - (pr.ravel() + 0.5) * CELL_M
        rho = np.hypot(sx, sy)
        p_lat = -90.0 + 2 * np.degrees(np.arctan(rho / (2 * R_MOON_M)))
        p_lon = np.degrees(np.arctan2(sx, sy))
        zs = landscape(p_lat, p_lon).reshape(zp.shape)
        hs = horizons_cpu(zt, lat[sel], lon[sel], N_AZ, MAX_DIST_M, CELL_M)
        hps = v12.horizons(zs, tr.c, tr.f, CELL_M, np.array(x), np.array(y), 1.0, N_AZ, MAX_DIST_M)
        diff = np.degrees(np.abs(hps - hs))
        print(f"geometry vs step 12, same synthetic landscape ({len(x)} cells, 66-80 S): median {np.median(diff):.4f} deg, "
              f"p95 {np.percentile(diff, 95):.4f} deg, max {diff.max():.4f} deg")
        assert np.median(diff) < 0.02 and np.percentile(diff, 95) < 0.1, "lat/lon and polar horizon geometry disagree"
        # (b) information only: real global terrain (finer in longitude near the poles) vs step 12's grid
        diff = np.degrees(hc[sel] - hp)
        print(f"real global terrain vs step 12's 947 m polar grid: median {np.median(diff):+.3f} deg "
              f"(global grid keeps more peak detail near the poles), p95 |d| {np.percentile(np.abs(diff), 95):.3f} deg")
    else:
        print(f"(skipping step 12 comparison: {lbl.name} not downloaded)")
    # physics: Shackleton floor is ringed by a high rim; a high peak has negative horizons
    flo = horizons_cpu(z, np.array([-89.67]), np.array([129.8]), N_AZ, MAX_DIST_M, CELL_M)[0]
    print(f"Shackleton floor: min horizon {np.degrees(flo.min()):.2f} deg (rim all around, must be > 0)")
    assert np.degrees(flo.min()) > 0, "crater floor should see a raised skyline in every direction"
    rr, cc = np.unravel_index(np.argmax(z), z.shape)
    la, lo = cell_latlon(np.array([rr]), np.array([cc]))
    pk = horizons_cpu(z, la, lo, N_AZ, MAX_DIST_M, CELL_M)[0]
    print(f"highest cell ({la[0]:.2f}, {lo[0]:.2f}, {z[rr, cc]:.0f} m): max horizon {np.degrees(pk.max()):.2f} deg (must be < 0)")
    assert np.degrees(pk.max()) < 0, "the highest point on the Moon should see below the flat horizon everywhere"
    print(f"SELFTEST PASSED in {time.monotonic() - t0:.0f} s")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--build-terrain", action="store_true", help="build the global height map from the raw DEMs")
    ap.add_argument("--backend", choices=["auto", "cpu", "cuda"], default="auto")
    ap.add_argument("--rows", default=None, help="A-B: only grid rows A..B-1 (test; written to a _test_ file)")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument("--horizon-at", default=None, help="LAT,LON: print the computed skyline there")
    argv = sys.argv[1:]
    for i, arg in enumerate(argv[:-1]):
        if arg == "--horizon-at" and argv[i + 1].startswith("-"):
            argv[i:i + 2] = [f"{arg}={argv[i + 1]}"]
    a = ap.parse_args(argv)
    if a.build_terrain:
        build_terrain()
        return
    if a.status:
        status()
        return
    if a.selftest:
        selftest("cuda" if a.backend in ("auto", "cuda") and cuda.is_available() else a.backend if a.backend != "auto" else "cpu")
        return
    if a.horizon_at:
        lat, lon = (float(v) for v in a.horizon_at.split(","))
        got = read_horizon(lat, lon)
        if got is None:
            raise SystemExit(f"no stored skyline at {lat},{lon} yet (its band file is not finished)")
        az, el = got
        for k in range(0, az.size, 10):
            print(f"  az {az[k]:6.1f}  elev {el[k]:6.2f}")
        print(f"  max {el.max():.2f} deg at az {az[el.argmax()]:.1f}, min {el.min():.2f} deg")
        return
    rows = tuple(int(v) for v in a.rows.split("-")) if a.rows else None
    try:
        run(a.backend, rows)
    except BaseException as exc:
        if PROGRESS.exists():
            d = json.loads(PROGRESS.read_text())
            d.update(state="failed", error=f"{type(exc).__name__}: {exc}")
            PROGRESS.write_text(json.dumps(d, indent=2))
        raise


if __name__ == "__main__":
    main()
