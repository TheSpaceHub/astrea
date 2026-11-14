"""Coarsen the 59/60 m slope maps of step 10 to ~0.5 km cells (8 x 8 source pixels per cell).

Each output cell summarises the 64 fine slopes inside it, so steep spots are not averaged away:
    band 1  slope_mean_centideg   mean of the 59/60 m slopes
    band 2  slope_p95_centideg    95th percentile (robust "steepest" value)
    band 3  slope_max_centideg    maximum
int16, hundredths of a degree, nodata -32768 (cells with fewer than half of their 64 pixels valid).
Same projection as the source, pixel size x 8: global 473.8 m (60S-60N), polar caps 480 m.

Output: out/normals/slope_<region>_500m.tif. Run (pipeline venv):
    python analysis/slope_coarsen.py
"""
from __future__ import annotations

import time
from pathlib import Path

import numpy as np
import rasterio
from rasterio.windows import Window

NORMALS = Path(__file__).resolve().parents[1] / "out" / "normals"
SOURCES = {"global": "slope_global_59m.tif", "south": "slope_south_60m.tif", "north": "slope_north_60m.tif"}
F = 8
NODATA = -32768
BANDS = ["slope_mean_centideg", "slope_p95_centideg", "slope_max_centideg"]
STRIP = 128  # output rows per read (1024 source rows)


def coarsen_block(a: np.ndarray, nodata: float) -> np.ndarray:
    """a: (rows*F, cols*F) int16 -> (3, rows, cols) int16."""
    r, c = a.shape[0] // F, a.shape[1] // F
    b = a[:r * F, :c * F].reshape(r, F, c, F).transpose(0, 2, 1, 3).reshape(r, c, F * F).astype(np.float32)
    b[b == nodata] = np.nan
    b.sort(axis=-1)  # NaNs go last, so the first n entries are the valid values in order
    n = np.isfinite(b).sum(-1)
    m = np.maximum(n, 1)
    mean = np.nansum(b, -1) / m
    mx = np.take_along_axis(b, (m - 1)[..., None], -1)[..., 0]
    pos = 0.95 * (m - 1)  # linear interpolation between order statistics (numpy's default)
    lo = np.floor(pos).astype(np.int64)
    hi = np.minimum(lo + 1, m - 1)
    w = (pos - lo).astype(np.float32)
    p95 = (1 - w) * np.take_along_axis(b, lo[..., None], -1)[..., 0] + w * np.take_along_axis(b, hi[..., None], -1)[..., 0]
    out = np.stack([mean, p95, mx])
    ok = (n >= F * F // 2)[None] & np.isfinite(out)
    return np.where(ok, np.rint(out), NODATA).astype(np.int16)


def run(region: str) -> Path:
    src_path = NORMALS / SOURCES[region]
    t0 = time.monotonic()
    with rasterio.open(src_path) as src:
        H, W = src.height // F, src.width // F
        out_path = NORMALS / f"slope_{region}_500m.tif"
        profile = dict(driver="GTiff", width=W, height=H, count=3, dtype="int16", crs=src.crs,
                       transform=src.transform * src.transform.scale(F, F), nodata=NODATA, tiled=True,
                       blockxsize=256, blockysize=256, compress="deflate", predictor=2, num_threads="all_cpus",
                       bigtiff="if_safer")
        with rasterio.open(out_path, "w", **profile) as dst:
            for k, name in enumerate(BANDS, 1):
                dst.set_band_description(k, name)
            dst.update_tags(source=src_path.name, block=f"{F}x{F} source pixels", units="0.01 deg",
                            pixel_m=f"{src.res[0] * F:.1f}")
            for r0 in range(0, H, STRIP):
                r1 = min(H, r0 + STRIP)
                a = src.read(1, window=Window(0, r0 * F, W * F, (r1 - r0) * F))
                dst.write(coarsen_block(a, src.nodata), window=Window(0, r0, W, r1 - r0))
                print(f"\r  {region}: {100 * r1 / H:5.1f}%  ({time.monotonic() - t0:.0f} s)", end="", flush=True)
    print(f"\n  wrote {out_path.name}: {W} x {H}, {src.res[0] * F:.1f} m, {out_path.stat().st_size / 1e6:.0f} MB")
    return out_path


if __name__ == "__main__":
    import warnings
    warnings.filterwarnings("ignore", message="All-NaN slice")
    warnings.filterwarnings("ignore", message="Mean of empty slice")
    for region in SOURCES:
        run(region)
