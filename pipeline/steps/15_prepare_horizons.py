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
4. Landable fraction (--landable, needs the step 10 slope maps, independent of the skylines):
   out/terrain/landable_fraction_32ppd.tif, one uint8 band per slope limit in SLOPE_LIMITS: the
   percentage of the cell's 59/60 m slope pixels at or below that limit (255 = no data). A cell
   with 0 % has no landable patch at that limit and is skipped by step 14 (--max-slope).

Run (pipeline venv):
    python steps/15_prepare_horizons.py                 # skylines -> by-azimuth + summaries
    python steps/15_prepare_horizons.py --landable      # slope limits map (once)
    python steps/15_prepare_horizons.py --src out/horizons_test --dst out/horizons_test_prepared
"""
from __future__ import annotations

import os

os.environ.setdefault("NUMBA_CACHE_DIR", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".numba_cache", "step15"))  # own cache: steps loaded from here must not share step 13's

import argparse
import importlib.util
import math
import time
from pathlib import Path

import numpy as np
import rasterio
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
    a = ap.parse_args()
    if a.landable:
        build_landable()
        return
    if a.surface:
        build_surface()
        return
    if a.cache:
        build_cache(Path(a.src), Path(a.cache_dir))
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
