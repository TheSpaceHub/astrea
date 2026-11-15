"""Step 15: prepare step 13's skylines and the slope maps for fast mission-window queries (step 14).

Run once when the step 13 files arrive (resumable; files already prepared are skipped):

1. Skylines re-stored for queries: each horizons_32ppd_r<row>.tif (pixel-interleaved, deflate) is
   rewritten as out/horizons_prepared/az_32ppd_r<row>.tif, zstd-compressed (reads 1.7x faster than
   deflate at the same size). Bands equatorward of POLAR_LAT become band-interleaved (one band per
   azimuth), so a map query reads only the azimuths where the Sun or Earth can meet the skyline
   during its window (19-41 of 360 at the equator in tests: 4-9x less reading). Poleward of it the
   Sun circles the whole horizon and nearly every azimuth is needed, so those bands stay
   pixel-interleaved, the fastest layout for full reads. Every file is checked cell-for-cell.
2. Skyline summary: summary_32ppd_r<row>.tif, 2 int16 bands per cell, the lowest and highest
   skyline value (0.01 deg). Step 14 uses them to decide most cells without reading skylines:
   with a flat skyline at the highest value the cell can only be better off, at the lowest value
   only worse off.
3. Uncompressed cache (--cache, for a long-running API server): out/horizons_cache/sky_r<row>.npy,
   one (180, 11520, 360) int16 array per band (48 GB for the Moon), memory-mapped by step 14. A
   cell's 360 values are contiguous, so reading an undecided cell is one small read with no
   decompression, and the OS keeps the hot parts in RAM between queries.
4. Reduced skylines (--reduce, from the cache): per cell only the azimuth bins the Sun or Earth can
   ever need (see "reduced skylines" below), as up to MAX_ARCS runs, in out/horizons_reduced/r<row>/
   (lo, hi, narcs, arcs, offsets, values .npy). Step 14 keeps them on the GPU and rebuilds full
   360-value rows there; results are the same as with the full skylines.
5. Landable fraction (--landable, needs the step 10 slope maps, independent of the skylines):
   out/terrain/landable_fraction_32ppd.tif, one uint8 band per slope limit in SLOPE_LIMITS: the
   percentage of the cell's 59/60 m slope pixels at or below that limit (255 = no data). A cell
   with 0 % has no landable patch at that limit and is skipped by step 14 (--max-slope).

Run (pipeline venv):
    python steps/15_prepare_horizons.py                 # skylines -> by-azimuth + summaries
    python steps/15_prepare_horizons.py --landable      # slope limits map (once)
    python steps/15_prepare_horizons.py --reduce        # reduced skylines from the cache
    python steps/15_prepare_horizons.py --src out/horizons_test --dst out/horizons_test_prepared
"""
from __future__ import annotations

import os

os.environ.setdefault("NUMBA_CACHE_DIR", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".numba_cache", "step15"))  # own cache: steps loaded from here must not share step 13's

import argparse
import importlib.util
import json
import math
import time
from pathlib import Path

import numpy as np
import rasterio
from numba import njit, prange
from rasterio.windows import Window

PIPELINE = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("step13", PIPELINE / "steps" / "13_global_horizons.py")
S13 = importlib.util.module_from_spec(_spec)
import sys  # noqa: E402
sys.modules.setdefault("step13", S13)  # lets Numba's on-disk cache re-import the module by name
_spec.loader.exec_module(S13)

SRC_DIR = S13.OUT_DIR
DST_DIR = PIPELINE / "out" / "horizons_prepared"
NORMALS = PIPELINE / "out" / "normals"
LANDABLE = PIPELINE / "out" / "terrain" / "landable_fraction_32ppd.tif"
CACHE_DIR = PIPELINE / "out" / "horizons_cache"
SURFACE = PIPELINE / "out" / "terrain" / "surface_32ppd.tif"
SLDEM_DIR = PIPELINE / "raw" / "dem" / "sldem2015"
POLAR_DEM = PIPELINE / "raw" / "dem" / "lola_polar"
SLOPE_LIMITS = [5, 8, 10, 12, 15, 20, 25]  # degrees
ROW_CHUNK = 16
POLAR_LAT = 78.75  # band edge; bands entirely poleward of this keep the pixel-interleaved layout


def layout_for(row0: int) -> str:
    lat_top = 90 - row0 / S13.PPD
    lat_bot = 90 - (row0 + S13.BAND_ROWS) / S13.PPD
    return "pixel" if min(abs(lat_top), abs(lat_bot)) >= POLAR_LAT - 1e-9 else "band"


def az_path(dst: Path, row0: int) -> Path:
    return dst / f"az_32ppd_r{row0:04d}.tif"


def summary_path(dst: Path, row0: int) -> Path:
    return dst / f"summary_32ppd_r{row0:04d}.tif"


def prepare_band(src: Path, dst: Path) -> dict:
    row0 = int(src.stem.split("_r")[-1])
    out_az, out_sum = az_path(dst, row0), summary_path(dst, row0)
    if out_az.exists() and out_sum.exists():
        return {"file": src.name, "skipped": True}
    t0 = time.monotonic()
    with rasterio.open(src) as ds:
        prof = ds.profile.copy()
        H, W = ds.height, ds.width
        common = dict(driver="GTiff", width=W, height=H, crs=ds.crs, transform=ds.transform, nodata=S13.HORIZON_NODATA,
                      dtype="int16", tiled=True, blockxsize=512, blockysize=16, compress="zstd", zstd_level=9,
                      predictor=2, num_threads="all_cpus", bigtiff="yes")
        tags = ds.tags()
        part_az, part_sum = out_az.with_suffix(".partial"), out_sum.with_suffix(".partial")
        layout = layout_for(row0)
        with rasterio.open(part_az, "w", count=S13.N_AZ, interleave=layout, **common) as da, \
                rasterio.open(part_sum, "w", count=2, interleave="pixel", **common) as dsum:
            da.update_tags(**tags, layout=f"{layout}-interleaved, zstd")
            dsum.set_band_description(1, "skyline_min_centideg")
            dsum.set_band_description(2, "skyline_max_centideg")
            for r in range(0, H, ROW_CHUNK):
                h = min(ROW_CHUNK, H - r)
                win = Window(0, r, W, h)
                a = ds.read(window=win)  # (360, h, W)
                da.write(a, window=win)
                nod = (a == S13.HORIZON_NODATA).any(0)
                mn = np.where(nod, S13.HORIZON_NODATA, a.min(0)).astype(np.int16)
                mx = np.where(nod, S13.HORIZON_NODATA, a.max(0)).astype(np.int16)
                dsum.write(np.stack([mn, mx]), window=win)
    t_write = time.monotonic() - t0
    # verify: random cells, all azimuths, and one full random azimuth band
    rng = np.random.default_rng(row0)
    with rasterio.open(src) as s, rasterio.open(part_az) as d, rasterio.open(part_sum) as m:
        for _ in range(64):
            r, c = int(rng.integers(0, H)), int(rng.integers(0, W))
            a = s.read(window=Window(c, r, 1, 1))[:, 0, 0]
            b = d.read(window=Window(c, r, 1, 1))[:, 0, 0]
            mm = m.read(window=Window(c, r, 1, 1))[:, 0, 0]
            if not np.array_equal(a, b) or mm[0] != a.min() or mm[1] != a.max():
                raise SystemExit(f"verification failed for {src.name} at row {r}, col {c}")
        k = int(rng.integers(1, S13.N_AZ + 1))
        if not np.array_equal(s.read(k), d.read(k)):
            raise SystemExit(f"verification failed for {src.name}, azimuth band {k}")
    part_az.replace(out_az)
    part_sum.replace(out_sum)
    return {"file": src.name, "layout": layout_for(row0), "seconds": round(t_write, 1), "src_mb": round(src.stat().st_size / 1e6),
            "az_mb": round(out_az.stat().st_size / 1e6), "summary_mb": round(out_sum.stat().st_size / 1e6, 1)}


def read_speed(src: Path, dst: Path) -> None:
    """Time reading a 512-cell-wide strip: all 360 azimuths (source vs prepared) and 40 azimuths (prepared)."""
    row0 = int(src.stem.split("_r")[-1])
    win = Window(4096, 0, 2048, 180)
    out = []
    with rasterio.open(src) as s:
        t = time.perf_counter(); s.read(window=win); out.append(time.perf_counter() - t)
    with rasterio.open(az_path(dst, row0)) as d:
        t = time.perf_counter(); d.read(window=win); out.append(time.perf_counter() - t)
        t = time.perf_counter(); d.read(list(range(70, 90)) + list(range(260, 280)), window=win); out.append(time.perf_counter() - t)
    cells = win.width * win.height
    print(f"  read speed ({cells:,} cells): source all 360 az {out[0]:.2f} s | prepared all 360 az {out[1]:.2f} s | "
          f"prepared 40 az {out[2]:.2f} s")


def cache_path(cache: Path, row0: int) -> Path:
    return cache / f"sky_r{row0:04d}.npy"


def build_cache(src: Path, cache: Path) -> None:
    """Decompress every band once into memory-mappable .npy files (resumable, verified)."""
    cache.mkdir(parents=True, exist_ok=True)
    files = sorted(src.glob("horizons_32ppd_r*.tif"))
    t0 = time.monotonic()
    for f in files:
        row0 = int(f.stem.split("_r")[-1])
        out = cache_path(cache, row0)
        if out.exists():
            continue
        with rasterio.open(f) as ds:
            a = ds.read()  # (360, rows, W)
        arr = np.ascontiguousarray(np.transpose(a, (1, 2, 0)))  # (rows, W, 360)
        part = out.with_suffix(".partial.npy")
        np.save(part, arr)
        chk = np.load(part, mmap_mode="r")
        r, c = arr.shape[0] // 2, arr.shape[1] // 3
        if not np.array_equal(chk[r, c], a[:, r, c]):
            raise SystemExit(f"cache verification failed for {f.name}")
        part.replace(out)
        print(f"  {out.name}: {out.stat().st_size / 1e9:.2f} GB ({time.monotonic() - t0:.0f} s)", flush=True)
    print(f"cache ready in {cache} ({sum(p.stat().st_size for p in cache.glob('sky_r*.npy')) / 1e9:.1f} GB)")


# ---------------------------------------------------------------- reduced skylines (--reduce)
# Step 14 compares the Sun's / Earth's centre with the skyline, linearly interpolated between the 360
# stored azimuths, and a crossing can only happen where the body's elevation is inside the cell's
# skyline range [lo, hi]. Bin i enters the interpolation only for azimuths in [i - 1, i + 1], so it
# is needed only if the body can be there with elevation in [lo - m, hi + m]. Where the body can
# be is bounded without any time stepping, from the body's unit direction d seen from the cell
# (east/north/up frame, latitude phi, longitude L, azimuth A, elevation e):
#   Sun:   Moon-fixed d_z = cos(phi) cos(e) cos(A) + sin(phi) sin(e)  must reach [-sin dmax, sin dmax]
#   Earth: d_x = cos(e) (-sin A sin L - cos A sin(phi) cos L) + sin(e) cos(phi) cos L  must reach cos(rho_max)
# (dmax: largest |declination| of the Sun in the Moon-fixed frame, rho_max: largest angle between
# the Earth and +x, both over the API's ephemeris coverage, plus parallax and spline overshoot).
# Both are exact maxima/minima over the (A, e) box (cos e >= 0 makes them separable), so the test
# is exact, not sampled. Unneeded bins are rebuilt by linear interpolation between the stored
# neighbours: the values stay within [lo, hi], so wherever the body can be outside the band the
# sign of (elevation - skyline) is unchanged, and so is every crossing.
REDUCED_DIR = PIPELINE / "out" / "horizons_reduced"
MAX_ARCS = 4                 # stored azimuth runs per cell; more are joined across their smallest gaps
REDUCE_EL_MARGIN = 0.02      # deg, m above
REDUCE_AZ_PAD = 0.01         # deg, around each bin's [i - 1, i + 1] azimuth interval
OBS_R_KM = 1748.4            # highest observer radius (parallax)
KNOT_OVERSHOOT_DEG = 0.02    # between ephemeris samples / spline knots
COVERAGE_YEARS = (1850, 2150)  # services/api/app/core/kernels.py COVERAGE_START/END
NODATA = -32768             # = S13.HORIZON_NODATA (constants for compiled code)
SCALE = 0.01                # = S13.HORIZON_SCALE
REDUCED_FILES = ("lo", "hi", "narcs", "arcs", "offsets", "values")


def reduced_band_dir(folder: Path, row0: int) -> Path:
    return folder / f"r{row0:04d}"


def reduced_band_done(folder: Path, row0: int) -> bool:
    return (reduced_band_dir(folder, row0) / "values.npy").exists()


def body_limits(folder: Path = REDUCED_DIR) -> dict:
    """sin(dmax) for the Sun and cos(rho_max) for the Earth (see above), from DE440 over the API's
    coverage at 6 h steps; cached in <folder>/limits.json."""
    import json
    path = folder / "limits.json"
    if path.exists():
        return json.loads(path.read_text())
    from datetime import datetime, timezone
    spec = importlib.util.spec_from_file_location("step12", PIPELINE / "steps" / "12_visibility.py")
    s12 = importlib.util.module_from_spec(spec)
    sys.modules.setdefault("step12", s12)
    spec.loader.exec_module(s12)
    dec = rho = 0.0
    dmin_s = dmin_e = math.inf
    y0, y1 = COVERAGE_YEARS
    for y in range(y0, y1, 25):
        years = min(25.0, y1 - y - 1e-3)
        sun, earth, _ = s12.body_vectors(datetime(y, 1, 1, tzinfo=timezone.utc), years, 360.0)
        rs, re_ = np.linalg.norm(sun, axis=1), np.linalg.norm(earth, axis=1)
        dec = max(dec, float(np.degrees(np.arcsin(np.abs(sun[:, 2]) / rs)).max()))
        rho = max(rho, float(np.degrees(np.arccos(np.clip(earth[:, 0] / re_, -1, 1))).max()))
        dmin_s, dmin_e = min(dmin_s, float(rs.min())), min(dmin_e, float(re_.min()))
    par_s = math.degrees(math.asin(OBS_R_KM / dmin_s))
    par_e = math.degrees(math.asin(OBS_R_KM / dmin_e))
    d_lim = dec + par_s + KNOT_OVERSHOOT_DEG
    r_lim = rho + par_e + KNOT_OVERSHOOT_DEG
    out = {"sun_dec_max_deg": dec, "sun_parallax_deg": par_s, "sun_limit_deg": d_lim,
           "earth_rho_max_deg": rho, "earth_parallax_deg": par_e, "earth_limit_deg": r_lim,
           "sin_sun_limit": math.sin(math.radians(d_lim)), "cos_earth_limit": math.cos(math.radians(r_lim)),
           "coverage_years": list(COVERAGE_YEARS), "el_margin_deg": REDUCE_EL_MARGIN, "az_pad_deg": REDUCE_AZ_PAD}
    folder.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out, indent=1))
    return out


def _bin_tables():
    """Per azimuth bin i: cos/sin of the ends of [i - 1 - pad, i + 1 + pad] and whether it contains 0 / 180 deg."""
    i = np.arange(S13.N_AZ, dtype=np.float64)
    a0 = np.radians(i - 1 - REDUCE_AZ_PAD)
    a1 = np.radians(i + 1 + REDUCE_AZ_PAD)
    has0 = (i <= 1 + REDUCE_AZ_PAD) | (i >= 359 - REDUCE_AZ_PAD)
    has180 = np.abs(i - 180) <= 1 + REDUCE_AZ_PAD
    return np.cos(a0), np.sin(a0), np.cos(a1), np.sin(a1), has0, has180, a0, a1


@njit(cache=True)
def _smax(a, b, s0, c0, s1, c1):
    """max of a sin e + b cos e over [e0, e1] (inside [-90, 90] deg), from sin/cos at the ends."""
    v = max(a * s0 + b * c0, a * s1 + b * c1)
    if a * c0 - b * s0 > 0 and a * c1 - b * s1 < 0:  # rising at e0, falling at e1: the peak is inside
        v = math.sqrt(a * a + b * b)
    return v


@njit(cache=True)
def _smin(a, b, s0, c0, s1, c1):
    v = min(a * s0 + b * c0, a * s1 + b * c1)
    if a * c0 - b * s0 < 0 and a * c1 - b * s1 > 0:
        v = -math.sqrt(a * a + b * b)
    return v


@njit(cache=True)
def _needed_cell(lat, lon, lo_deg, hi_deg, sin_dlim, cos_rlim, cA0, sA0, cA1, sA1, has0, has180, a0, a1, out):
    phi = math.radians(lat)
    L = math.radians(lon)
    sp, cp, sL, cL = math.sin(phi), math.cos(phi), math.sin(L), math.cos(L)
    e0 = math.radians(max(lo_deg - REDUCE_EL_MARGIN, -90.0))
    e1 = math.radians(min(hi_deg + REDUCE_EL_MARGIN, 90.0))
    s0, c0, s1, c1 = math.sin(e0), math.cos(e0), math.sin(e1), math.cos(e1)
    kx = -sp * cL          # Earth: K(A) = kx cos A + ky sin A = M cos(A - g)
    ky = -sL
    M = math.sqrt(kx * kx + ky * ky)
    g = math.atan2(ky, kx)
    for i in range(out.shape[0]):
        kmax = 1.0 if has0[i] else max(cA0[i], cA1[i])
        kmin = -1.0 if has180[i] else min(cA0[i], cA1[i])
        need = (_smax(sp, cp * kmax, s0, c0, s1, c1) >= -sin_dlim) and (_smin(sp, cp * kmin, s0, c0, s1, c1) <= sin_dlim)
        if not need:
            K = max(kx * cA0[i] + ky * sA0[i], kx * cA1[i] + ky * sA1[i])
            for gg in (g - 2 * math.pi, g, g + 2 * math.pi):
                if a0[i] <= gg <= a1[i]:
                    K = M
            need = _smax(cp * cL, K, s0, c0, s1, c1) >= cos_rlim
        out[i] = need


@njit(cache=True)
def _arcs_of(mask, arcs):
    """Circular runs of True in mask -> arcs[k] = (start, length) in circular order, at most MAX_ARCS
    (the runs across the smallest gaps are joined, which only stores more bins). Returns their number."""
    n = mask.shape[0]
    z = -1
    for i in range(n):
        if not mask[i]:
            z = i
            break
    if z < 0:
        arcs[0, 0] = 0
        arcs[0, 1] = n
        return 1
    st = np.empty(n // 2 + 1, dtype=np.int64)
    ln = np.empty(n // 2 + 1, dtype=np.int64)
    r = 0
    inrun = False
    for j in range(z + 1, z + n + 1):  # starts after a False bin, ends on it: no run crosses the scan's ends
        v = mask[j % n]
        if v and not inrun:
            st[r] = j % n
            ln[r] = 0
            inrun = True
        if v:
            ln[r] += 1
        elif inrun:
            r += 1
            inrun = False
    while r > MAX_ARCS:
        best = 0
        bg = n + 1
        for k in range(r):
            k2 = (k + 1) % r
            gap = (st[k2] - (st[k] + ln[k])) % n
            if gap < bg:
                bg = gap
                best = k
        k2 = (best + 1) % r
        ln[best] = (st[k2] - st[best]) % n + ln[k2]  # run best now reaches the end of run k2
        for k in range(k2, r - 1):                    # drop run k2, keeping circular order
            st[k] = st[k + 1]
            ln[k] = ln[k + 1]
        r -= 1
    for k in range(r):
        arcs[k, 0] = st[k]
        arcs[k, 1] = ln[k]
    return r


@njit(parallel=True, cache=True)
def _reduce_band(sky, lat, lon, sin_dlim, cos_rlim, tabs_c0, tabs_s0, tabs_c1, tabs_s1, has0, has180, a0, a1,
                 lo, hi, narcs, arcs, counts):
    n = sky.shape[0]
    for p in prange(n):
        h = sky[p]
        mn = h[0]
        mx = h[0]
        nod = False
        for i in range(h.shape[0]):
            v = h[i]
            if v == NODATA:
                nod = True
            mn = min(mn, v)
            mx = max(mx, v)
        if nod:
            lo[p] = NODATA
            hi[p] = NODATA
            allnod = True
            for i in range(h.shape[0]):
                if h[i] != NODATA:
                    allnod = False
            if allnod:
                narcs[p] = 0
                counts[p] = 0
            else:  # partly unknown skyline: keep it whole, exactly as stored
                narcs[p] = 1
                arcs[p, 0, 0] = 0
                arcs[p, 0, 1] = h.shape[0]
                counts[p] = h.shape[0]
            continue
        lo[p] = mn
        hi[p] = mx
        mask = np.zeros(h.shape[0], dtype=np.bool_)
        _needed_cell(lat[p], lon[p], mn * SCALE, mx * SCALE, sin_dlim, cos_rlim,
                     tabs_c0, tabs_s0, tabs_c1, tabs_s1, has0, has180, a0, a1, mask)
        k = _arcs_of(mask, arcs[p])
        narcs[p] = k
        c = 0
        for j in range(k):
            c += arcs[p, j, 1]
        counts[p] = c


@njit(parallel=True, cache=True)
def _gather_band(sky, narcs, arcs, offsets, values):
    for p in prange(sky.shape[0]):
        o = offsets[p]
        for k in range(narcs[p]):
            s = arcs[p, k, 0]
            for j in range(arcs[p, k, 1]):
                values[o] = sky[p, (s + j) % sky.shape[1]]
                o += 1


def _expand_py(lo, narcs, arcs, values, off, out):
    """One cell's 360 skyline values from its stored arcs: stored bins as stored, the bins between
    two arcs linearly interpolated between the arcs' end values (circularly), no arcs -> lo
    everywhere. Plain Python on scalars, compiled for the CPU here and for the GPU by step 14."""
    n = out.shape[0]
    if narcs == 0:
        for i in range(n):
            out[i] = lo
        return
    p = off
    for k in range(narcs):
        s = arcs[k, 0]
        for j in range(arcs[k, 1]):
            out[(s + j) % n] = values[p]
            p += 1
    for k in range(narcs):
        s = arcs[k, 0]
        e = (s + arcs[k, 1] - 1) % n
        k2 = k + 1
        if k2 == narcs:
            k2 = 0
        s2 = arcs[k2, 0]
        gap = (s2 - e + n) % n
        if gap == 0:
            gap = n  # one arc: from its end round to its own start
        va = float(out[e])
        vb = float(out[s2])
        for j in range(1, gap):
            out[(e + j) % n] = math.floor(va + (vb - va) * j / gap + 0.5)


expand_cell = njit(cache=True)(_expand_py)


@njit(parallel=True, cache=True)
def expand_cells(idx, lo, narcs, arcs, offsets, values, out):
    """out[q] = full skyline of band cell idx[q]."""
    for q in prange(idx.shape[0]):
        c = idx[q]
        expand_cell(lo[c], narcs[c], arcs[c], values, offsets[c], out[q])


def load_reduced_band(folder: Path, row0: int, mmap: bool = True) -> dict:
    d = reduced_band_dir(folder, row0)
    # np.asarray: plain ndarray views of the memory maps (compiled code takes them, nothing is read yet)
    return {k: np.asarray(np.load(d / f"{k}.npy", mmap_mode="r" if mmap else None)) for k in REDUCED_FILES}


def coarse_dir(stride: int) -> Path:
    return PIPELINE / "out" / f"horizons_coarse_s{stride}"


def write_coarse(stride: int, reduced: Path = REDUCED_DIR, out: Path | None = None) -> Path:
    """A small skyline pack for a server without the full reduced skylines (e.g. a CPU backup): only
    the centre cell of every stride x stride block (the cells grid_rc solves for maps at that
    stride), in the reduced format over the coarse grid, plus meta.json. Step 14's "coarse" store
    reads it and answers any other cell with its nearest stored cell."""
    out = out or coarse_dir(stride)
    out.mkdir(parents=True, exist_ok=True)
    off = stride // 2
    rows = np.arange(off, S13.H, stride)
    cols = np.arange(off, S13.W, stride)
    hc, wc = rows.size, cols.size
    lo = np.full(hc * wc, S13.HORIZON_NODATA, np.int16)
    hi = np.full(hc * wc, S13.HORIZON_NODATA, np.int16)
    narcs = np.zeros(hc * wc, np.uint8)
    arcs = np.zeros((hc * wc, MAX_ARCS, 2), np.uint16)
    counts = np.zeros(hc * wc, np.int64)
    chunks = []
    t0 = time.monotonic()
    for a in range(0, S13.H, S13.BAND_ROWS):
        ri = np.nonzero((rows >= a) & (rows < a + S13.BAND_ROWS))[0]
        if not ri.size or not reduced_band_done(reduced, a):
            continue
        b = load_reduced_band(reduced, a)
        band_idx = ((rows[ri] - a)[:, None] * S13.W + cols[None, :]).ravel()
        dst = (ri[:, None] * wc + np.arange(wc)[None, :]).ravel()
        lo[dst], hi[dst], narcs[dst], arcs[dst] = b["lo"][band_idx], b["hi"][band_idx], b["narcs"][band_idx], b["arcs"][band_idx]
        start = b["offsets"][band_idx].astype(np.int64)
        cnt = b["offsets"][band_idx + 1].astype(np.int64) - start
        counts[dst] = cnt
        take = np.repeat(start - np.concatenate([[0], np.cumsum(cnt)[:-1]]), cnt) + np.arange(int(cnt.sum()))
        chunks.append((dst, np.asarray(b["values"])[take]))
        print(f"\r  coarse s{stride}: band r{a:04d} ({time.monotonic() - t0:.0f} s)", end="", flush=True)
    print()
    offsets = np.zeros(hc * wc + 1, np.int64)
    np.cumsum(counts, out=offsets[1:])
    values = np.empty(int(offsets[-1]), np.int16)
    for dst, vals in chunks:  # each band's cells are contiguous and in order in the coarse grid
        values[offsets[dst[0]]:offsets[dst[0]] + vals.size] = vals
    for k, v in (("lo", lo), ("hi", hi), ("narcs", narcs), ("arcs", arcs), ("offsets", offsets.astype(np.uint32)),
                 ("values", values)):
        np.save(out / f"{k}.npy", v)
    (out / "meta.json").write_text(json.dumps({"stride": stride, "off": off, "rows": hc, "cols": wc,
                                               "H": S13.H, "W": S13.W}))
    mb = sum(f.stat().st_size for f in out.glob("*")) / 1e6
    print(f"  wrote {out} ({hc} x {wc} cells, {mb:.0f} MB)")
    return out


def reduce_band(src_npy: Path, folder: Path, row0: int, lim: dict) -> dict:
    """Reduce one band of the uncompressed cache (rows, W, 360) -> <folder>/r<row0>/ (verified)."""
    out_dir = reduced_band_dir(folder, row0)
    if reduced_band_done(folder, row0):
        return {"row0": row0, "skipped": True}
    t0 = time.monotonic()
    sky3 = np.load(src_npy)  # (rows, W, 360), ~1.5 GB
    rows, W, naz = sky3.shape
    sky = sky3.reshape(rows * W, naz)
    t_read = time.monotonic() - t0
    rr = np.repeat(np.arange(row0, row0 + rows), W)
    cc = np.tile(np.arange(W), rows)
    lat, lon = S13.cell_latlon(rr, cc)
    n = rows * W
    lo = np.empty(n, np.int16)
    hi = np.empty(n, np.int16)
    narcs = np.empty(n, np.uint8)
    arcs = np.zeros((n, MAX_ARCS, 2), np.uint16)
    counts = np.empty(n, np.int64)
    tabs = _bin_tables()
    _reduce_band(sky, lat, lon, lim["sin_sun_limit"], lim["cos_earth_limit"], *tabs, lo, hi, narcs, arcs, counts)
    offsets = np.zeros(n + 1, np.int64)
    np.cumsum(counts, out=offsets[1:])
    if offsets[-1] >= 2 ** 32:
        raise SystemExit("band too large for uint32 offsets")
    values = np.empty(int(offsets[-1]), np.int16)
    _gather_band(sky, narcs, arcs, offsets, values)
    offsets = offsets.astype(np.uint32)
    # verify: every cell's stored bins are its own values, lo/hi are its min/max (or no data), and the
    # rebuilt skyline equals the original on the needed bins and stays within [lo, hi] elsewhere
    rng = np.random.default_rng(row0)
    chk = np.unique(np.concatenate([rng.integers(0, n, 20000), np.nonzero(lo == S13.HORIZON_NODATA)[0][:200]]))
    full = np.empty((chk.size, naz), np.int16)
    expand_cells(chk.astype(np.int64), lo, narcs, arcs, offsets, values, full)
    tabs_ = _bin_tables()
    mask = np.zeros(naz, np.bool_)
    for q, c in enumerate(chk):
        h = sky[c]
        if (h == S13.HORIZON_NODATA).any():
            ok = lo[c] == S13.HORIZON_NODATA and np.array_equal(full[q], h)
        else:
            _needed_cell(lat[c], lon[c], h.min() * S13.HORIZON_SCALE, h.max() * S13.HORIZON_SCALE,
                         lim["sin_sun_limit"], lim["cos_earth_limit"], *tabs_, mask)
            ok = (lo[c] == h.min() and hi[c] == h.max() and np.array_equal(full[q][mask], h[mask])
                  and full[q].min() >= h.min() and full[q].max() <= h.max())
        if not ok:
            raise SystemExit(f"reduced band r{row0:04d}: verification failed at cell {c}")
    tmp = out_dir.with_name(out_dir.name + ".partial")
    tmp.mkdir(parents=True, exist_ok=True)
    for k, v in (("lo", lo), ("hi", hi), ("narcs", narcs), ("arcs", arcs), ("offsets", offsets)):
        np.save(tmp / f"{k}.npy", v)
    np.save(tmp / "values.npy", values)  # written last: its presence marks a complete band
    if out_dir.exists():
        import shutil
        shutil.rmtree(out_dir)
    tmp.replace(out_dir)
    valid = lo != S13.HORIZON_NODATA
    return {"row0": row0, "seconds": round(time.monotonic() - t0, 1), "read_s": round(t_read, 1),
            "mean_bins": float(counts[valid].mean()) if valid.any() else 0.0,
            "mb": round(sum(f.stat().st_size for f in out_dir.iterdir()) / 1e6)}


def build_reduced(cache: Path, folder: Path) -> None:
    files = sorted(cache.glob("sky_r*.npy"))
    if not files:
        raise SystemExit(f"no uncompressed skylines (sky_r*.npy) in {cache}: run --cache first")
    lim = body_limits(folder)
    print(f"limits: Sun |dec| <= {lim['sun_limit_deg']:.4f} deg, Earth off +x <= {lim['earth_limit_deg']:.4f} deg "
          f"({lim['coverage_years'][0]}-{lim['coverage_years'][1]}, DE440, with parallax and overshoot)", flush=True)
    t0 = time.monotonic()
    for f in files:
        info = reduce_band(f, folder, int(f.stem.split("_r")[-1]), lim)
        if info.get("skipped"):
            print(f"  r{info['row0']:04d}: done already", flush=True)
        else:
            print(f"  r{info['row0']:04d}: {info['mean_bins']:.1f} of 360 bins stored on average, {info['mb']} MB, "
                  f"{info['seconds']} s (read {info['read_s']} s), verified ({time.monotonic() - t0:.0f} s)", flush=True)
    total = sum(p.stat().st_size for p in folder.rglob("*.npy"))
    print(f"reduced skylines in {folder}: {total / 1e9:.2f} GB")


def _block_plane_rms(z: np.ndarray, f: int) -> np.ndarray:
    """RMS of heights about the least-squares plane in each f x f block (z: rows x cols, metres;
    NaN anywhere in a block -> NaN). Pixel coordinates suffice: an affine change of axes keeps planes."""
    hh, ww = z.shape[0] // f, z.shape[1] // f
    b = z[:hh * f, :ww * f].reshape(hh, f, ww, f).astype(np.float64)
    o = np.arange(f) - (f - 1) / 2.0
    n = f * f
    sxx = n * (o ** 2).mean()  # sum over the block of x^2 (= sum of y^2)
    s1 = b.sum((1, 3))
    s2 = (b * b).sum((1, 3))
    sx = (b * o[None, None, None, :]).sum((1, 3))
    sy = (b * o[None, :, None, None]).sum((1, 3))
    var = (s2 - s1 * s1 / n - (sx * sx + sy * sy) / sxx) / (n - 3)
    return np.sqrt(np.maximum(var, 0.0))


def build_surface() -> Path:
    """1 km (32 px/deg) slope and roughness for the API's maps:
        band 1 slope_mean_cdeg   mean of the 59/60 m slopes in the cell (0.01 deg)
        band 2 slope_max_cdeg    steepest 59/60 m slope in the cell (0.01 deg)
        band 3 roughness_cm      RMS height about the cell's best-fit plane, from the 16 x 16 elevation
                                 points (59/60 m) inside the cell (cm): bumpiness at the 1 km scale
    Sources: step 10 slope maps; SLDEM2015 (60S-60N) and LOLA 60 m polar maps."""
    from rasterio.crs import CRS
    from rasterio.enums import Resampling
    from rasterio.transform import from_origin
    from rasterio.warp import reproject
    from rasterio.warp import transform as warp_transform
    t0 = time.monotonic()
    f = 512 // S13.PPD
    geo = CRS.from_proj4(S13.GEO_WKT)
    out = np.full((3, S13.H, S13.W), np.nan, dtype=np.float32)
    dst_tr = from_origin(-180.0, 90.0, 1.0 / S13.PPD, 1.0 / S13.PPD)
    # slope, 60S-60N: exact 16 x 16 blocks of the 512 px/deg slope map (starts at lon 0)
    with rasterio.open(NORMALS / "slope_global_59m.tif") as ds:
        lon0, lat0 = warp_transform(ds.crs, geo, [ds.transform.c + 0.5 * ds.res[0]], [ds.transform.f - 0.5 * ds.res[1]])
        col_shift = round((((lon0[0] - 0.5 / 512) + 180) % 360) * S13.PPD)
        row_off = round((90 - (lat0[0] + 0.5 / 512)) * S13.PPD)
        strip = 64 * f
        for r in range(0, ds.height, strip):
            a = ds.read(1, window=Window(0, r, ds.width, min(strip, ds.height - r))).astype(np.float32)
            a[a == ds.nodata] = np.nan
            hh, ww = a.shape[0] // f, a.shape[1] // f
            b = a[:hh * f, :ww * f].reshape(hh, f, ww, f)
            rows = slice(row_off + r // f, row_off + r // f + hh)
            with np.errstate(all="ignore"):
                out[0, rows] = np.roll(np.nanmean(b, (1, 3)), col_shift, axis=1)
                out[1, rows] = np.roll(np.nanmax(b, (1, 3)), col_shift, axis=1)
        print(f"  slope 60S-60N done ({time.monotonic() - t0:.0f} s)", flush=True)
    # slope, polar caps: averaged / max onto the lat/lon cells
    for name, rows in (("slope_north_60m.tif", slice(0, 30 * S13.PPD)), ("slope_south_60m.tif", slice(150 * S13.PPD, S13.H))):
        with rasterio.open(NORMALS / name) as ds:
            a = ds.read(1).astype(np.float32)
            a[a == ds.nodata] = np.nan
            for band, rs in ((0, Resampling.average), (1, Resampling.max)):
                part = np.full((rows.stop - rows.start, S13.W), np.nan, dtype=np.float32)
                reproject(a, part, src_transform=ds.transform, src_crs=ds.crs, src_nodata=np.nan,
                          dst_transform=dst_tr * dst_tr.translation(0, rows.start), dst_crs=geo,
                          dst_nodata=np.nan, resampling=rs, num_threads=8)
                out[band, rows] = part
        print(f"  {name} done ({time.monotonic() - t0:.0f} s)", flush=True)
    # roughness, 60S-60N: plane-fit RMS in each 16 x 16 block of every SLDEM tile (exact cells)
    tiles = sorted(SLDEM_DIR.glob("SLDEM2015_512_*_FLOAT.LBL"))
    for i, t in enumerate(tiles):
        parts = t.stem.split("_")
        lat_a = int(parts[2][:-1]) * (1 if parts[2][-1] == "N" else -1)
        lat_b = int(parts[3][:-1]) * (1 if parts[3][-1] == "N" else -1)
        lon0 = int(parts[4])
        with rasterio.open(t) as ds:
            a = ds.read(1)
        a = np.where(np.isfinite(a) & (a > -1e30), a * 1000.0, np.nan)
        rms = _block_plane_rms(a, f)
        row0 = round((90 - max(lat_a, lat_b)) * S13.PPD)
        col0 = round(((lon0 + 180) % 360) * S13.PPD)
        out[2, row0:row0 + rms.shape[0], col0:col0 + rms.shape[1]] = rms
        print(f"\r  roughness SLDEM {i + 1}/{len(tiles)} ({time.monotonic() - t0:.0f} s)", end="", flush=True)
    print()
    # roughness, polar caps: plane-fit RMS in 16 x 16 blocks (960 m) of the 60 m maps, then onto lat/lon
    for name, rows in (("LDEM_60N_60M.LBL", slice(0, 30 * S13.PPD)), ("LDEM_60S_60M.LBL", slice(150 * S13.PPD, S13.H))):
        with rasterio.open(POLAR_DEM / name) as ds:
            a = ds.read(1).astype(np.float64)
            a = np.where(a == ds.nodata, np.nan, a * ds.scales[0])
            rms = _block_plane_rms(a, f).astype(np.float32)
            tr = ds.transform * ds.transform.scale(f, f)
            part = np.full((rows.stop - rows.start, S13.W), np.nan, dtype=np.float32)
            reproject(rms, part, src_transform=tr, src_crs=ds.crs, src_nodata=np.nan,
                      dst_transform=dst_tr * dst_tr.translation(0, rows.start), dst_crs=geo,
                      dst_nodata=np.nan, resampling=Resampling.bilinear, num_threads=8)
        out[2, rows] = part
        print(f"  roughness {name} done ({time.monotonic() - t0:.0f} s)", flush=True)
    scale = np.array([1.0, 1.0, 100.0], dtype=np.float32)[:, None, None]  # slopes already 0.01 deg; m -> cm
    q = np.where(np.isfinite(out), np.clip(np.rint(out * scale), -32767, 32767), -32768).astype(np.int16)
    with rasterio.open(SURFACE, "w", driver="GTiff", width=S13.W, height=S13.H, count=3, dtype="int16", crs=geo,
                       transform=dst_tr, nodata=-32768, tiled=True, blockxsize=512, blockysize=512, compress="zstd",
                       zstd_level=9, predictor=2, num_threads="all_cpus") as d:
        for k, n in enumerate(("slope_mean_cdeg", "slope_max_cdeg", "roughness_cm"), 1):
            d.set_band_description(k, n)
        d.write(q)
    v = q[2][q[2] != -32768] / 100.0
    s0 = q[0][q[0] != -32768] / 100.0
    print(f"wrote {SURFACE} ({SURFACE.stat().st_size / 1e6:.0f} MB) in {time.monotonic() - t0:.0f} s; "
          f"mean slope median {np.median(s0):.1f} deg; roughness median {np.median(v):.1f} m, p99 {np.percentile(v, 99):.1f} m")
    return SURFACE


def build_landable() -> Path:
    """Percentage of 59/60 m slope pixels at or below each limit, per 32 px/deg cell."""
    from rasterio.crs import CRS
    from rasterio.enums import Resampling
    from rasterio.transform import from_origin
    from rasterio.warp import reproject
    from rasterio.warp import transform as warp_transform
    t0 = time.monotonic()
    nl = len(SLOPE_LIMITS)
    lim = np.array(SLOPE_LIMITS, dtype=np.float32)[:, None, None] * 100  # centidegrees
    frac = np.full((nl, S13.H, S13.W), np.nan, dtype=np.float32)
    # 1) SLDEM2015 slope, 60S-60N, 512 px/deg in simple cylindrical: exact 16 x 16 blocks
    with rasterio.open(NORMALS / "slope_global_59m.tif") as ds:
        f = 512 // S13.PPD
        geo = CRS.from_proj4(S13.GEO_WKT)
        lon0, lat0 = warp_transform(ds.crs, geo, [ds.transform.c + 0.5 * ds.res[0]], [ds.transform.f - 0.5 * ds.res[1]])
        col_shift = round((((lon0[0] - 0.5 / 512) + 180) % 360) * S13.PPD)
        row_off = round((90 - (lat0[0] + 0.5 / 512)) * S13.PPD)
        strip = 64 * f
        for r in range(0, ds.height, strip):
            a = ds.read(1, window=Window(0, r, ds.width, min(strip, ds.height - r))).astype(np.float32)
            valid = a != ds.nodata
            hh, ww = a.shape[0] // f, a.shape[1] // f
            v = valid[:hh * f, :ww * f].reshape(hh, f, ww, f)
            n = v.sum((1, 3)).astype(np.float32)
            a4 = a[:hh * f, :ww * f].reshape(hh, f, ww, f)
            for k in range(nl):
                below = ((a4 <= lim[k, 0, 0]) & v).sum((1, 3))
                blk = np.where(n >= f * f / 2, 100.0 * below / np.maximum(n, 1), np.nan)
                rows = slice(row_off + r // f, row_off + r // f + hh)
                frac[k, rows] = np.roll(blk, col_shift, axis=1)
            print(f"\r  SLDEM slope {100 * min(1, (r + strip) / ds.height):5.1f}%  ({time.monotonic() - t0:.0f} s)", end="", flush=True)
    print()
    # 2) polar 60 m slopes, poleward of 60 deg: fraction of pixels below each limit, averaged onto cells
    dst_tr = from_origin(-180.0, 90.0, 1.0 / S13.PPD, 1.0 / S13.PPD)
    for name, rows in (("slope_north_60m.tif", slice(0, 30 * S13.PPD)), ("slope_south_60m.tif", slice(150 * S13.PPD, S13.H))):
        with rasterio.open(NORMALS / name) as ds:
            a = ds.read(1).astype(np.float32)
            valid = a != ds.nodata
            for k in range(nl):
                src = np.where(valid, (a <= lim[k, 0, 0]).astype(np.float32), np.nan)
                part = np.full((rows.stop - rows.start, S13.W), np.nan, dtype=np.float32)
                reproject(src, part, src_transform=ds.transform, src_crs=ds.crs, src_nodata=np.nan,
                          dst_transform=dst_tr * dst_tr.translation(0, rows.start), dst_crs=CRS.from_proj4(S13.GEO_WKT),
                          dst_nodata=np.nan, resampling=Resampling.average, num_threads=8)
                frac[k, rows] = 100.0 * part
        print(f"  {name} done ({time.monotonic() - t0:.0f} s)")
    out = np.where(np.isfinite(frac), np.clip(np.rint(frac), 0, 100), 255).astype(np.uint8)
    LANDABLE.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(LANDABLE, "w", driver="GTiff", width=S13.W, height=S13.H, count=nl, dtype="uint8",
                       crs=CRS.from_proj4(S13.GEO_WKT), transform=dst_tr, nodata=255, tiled=True, blockxsize=512,
                       blockysize=512, compress="zstd", zstd_level=9, predictor=2, num_threads="all_cpus") as d:
        for k, s in enumerate(SLOPE_LIMITS, 1):
            d.set_band_description(k, f"pct_slope_le_{s}deg")
        d.write(out)
        d.update_tags(source="step 10 slope maps at 59/60 m (SLDEM2015, LOLA 60N/60S)", units="percent of cell")
    print(f"wrote {LANDABLE} ({LANDABLE.stat().st_size / 1e6:.0f} MB) in {time.monotonic() - t0:.0f} s")
    for k, s in enumerate(SLOPE_LIMITS):
        v = out[k][out[k] != 255]
        print(f"  slope <= {s:2d} deg: cells with no landable pixel {100 * (v == 0).mean():5.1f}%, "
              f"median landable {np.median(v):.0f}%")
    return LANDABLE


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", default=str(SRC_DIR), help="step 13 output folder")
    ap.add_argument("--dst", default=str(DST_DIR))
    ap.add_argument("--landable", action="store_true", help="build the slope-limit map, then exit")
    ap.add_argument("--cache", action="store_true", help="build the uncompressed skyline cache from --src, then exit")
    ap.add_argument("--surface", action="store_true", help="build the 1 km slope + roughness map, then exit")
    ap.add_argument("--cache-dir", default=str(CACHE_DIR))
    ap.add_argument("--reduce", action="store_true", help="build the reduced skylines from the --cache-dir files, then exit")
    ap.add_argument("--reduced-dir", default=str(REDUCED_DIR))
    ap.add_argument("--coarse", type=int, metavar="STRIDE",
                    help="write the small skyline pack (every STRIDE-th cell of --reduced-dir), then exit")
    ap.add_argument("--coarse-dir", help="output folder for --coarse (default out/horizons_coarse_s<STRIDE>)")
    a = ap.parse_args()
    if a.coarse:
        write_coarse(a.coarse, Path(a.reduced_dir), Path(a.coarse_dir) if a.coarse_dir else None)
        return
    if a.landable:
        build_landable()
        return
    if a.surface:
        build_surface()
        return
    if a.cache:
        build_cache(Path(a.src), Path(a.cache_dir))
        return
    if a.reduce:
        build_reduced(Path(a.cache_dir), Path(a.reduced_dir))
        return
    src, dst = Path(a.src), Path(a.dst)
    dst.mkdir(parents=True, exist_ok=True)
    files = sorted(src.glob("horizons_32ppd_r*.tif"))
    if not files:
        raise SystemExit(f"no step 13 files (horizons_32ppd_r*.tif) in {src}")
    print(f"{len(files)} of {S13.H // S13.BAND_ROWS} band files present in {src}")
    for f in files:
        info = prepare_band(f, dst)
        if info.get("skipped"):
            print(f"  {f.name}: already prepared")
        else:
            print(f"  {f.name}: {info['src_mb']} MB -> {info['layout']}-interleaved zstd {info['az_mb']} MB + summary {info['summary_mb']} MB "
                  f"in {info['seconds']} s, verified")
    read_speed(files[0], dst)


if __name__ == "__main__":
    main()
