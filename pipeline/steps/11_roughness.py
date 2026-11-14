"""Step 11: surface roughness, the detrended RMS height within a circle around each pixel.

For every pixel, a plane is fitted by least squares to all DEM points within `radius` metres
(ground distance) and the roughness is the standard deviation of the heights about that plane.
Removing the plane means a smooth but tilted slope reads as smooth (tilt is in the slope map);
what remains is the bumpiness a lander footprint or a rover wheel feels at that scale.

Computed with FFT convolutions: for a disc of offsets k = (x, y) around the pixel,
    N = sum 1, S1 = sum z, S2 = sum z^2, Sx = sum x z, Sy = sum y z, Sxx = sum x^2 (= sum y^2)
    residual variance = (S2 - S1^2/N - Sx^2/Sxx - Sy^2/Sxx) / (N - 3)
which is exact for a full, symmetric disc. Pixels whose disc is not fully covered by valid data
(map edges, gaps) are nodata. The disc radius is set in ground metres using the polar
stereographic scale factor at the tile centre (it changes < 0.1 % across a tile).

Products (south polar LOLA maps; the 59-60 m maps are too coarse for a 100 m circle):
    south_5m, south_10m, south_20m, south_30m
Output: out/roughness/roughness_r<radius>m_<product>.tif  (int16, centimetres, nodata -32768),
same grid and projection as the DEM. Progress: out/roughness/progress_<...>.json; --status.

Run (pipeline venv):
    python steps/11_roughness.py --all                    # radius 100 m, every product
    python steps/11_roughness.py south_5m --radius 50
    python steps/11_roughness.py south_30m --rows 2048    # quick test
"""
from __future__ import annotations

import argparse
import json
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import rasterio
from rasterio.windows import Window
from scipy.signal import fftconvolve

PIPELINE = Path(__file__).resolve().parents[1]
POLAR = PIPELINE / "raw" / "dem" / "lola_polar"
OUT_DIR = PIPELINE / "out" / "roughness"
R_MOON_M = 1737400.0
NODATA = -32768
PRODUCTS = {
    "south_5m": POLAR / "LDEM_875S_5M.LBL",
    "south_10m": POLAR / "LDEM_85S_10M.LBL",
    "south_20m": POLAR / "LDEM_80S_20M.LBL",
    "south_30m": POLAR / "LDEM_75S_30M.LBL",
}
TILE = 4096


def disc_kernels(radius_px: float):
    """Disc weight w and the x*w, y*w kernels (x to +column, y to -row, in pixels), and Sxx."""
    r = int(np.floor(radius_px))
    yy, xx = np.mgrid[-r:r + 1, -r:r + 1]
    w = (xx * xx + yy * yy <= radius_px * radius_px).astype(np.float64)
    kx, ky = xx * w, -yy * w
    return w, kx, ky, float((xx * xx * w).sum()), r


def correlate(a: np.ndarray, k: np.ndarray) -> np.ndarray:
    """sum_k k(o) a(p + o) for every p (valid part only), via FFT convolution with flipped kernel."""
    return fftconvolve(a, k[::-1, ::-1], mode="valid")


def roughness_tile(z: np.ndarray, valid: np.ndarray, w, kx, ky, sxx) -> np.ndarray:
    """Detrended std (same units as z) for the tile interior; NaN where the disc is incomplete."""
    zc = np.where(valid, z - np.nanmean(np.where(valid, z, np.nan)), 0.0)
    n_full = w.sum()
    n = correlate(valid.astype(np.float64), w)
    s1 = correlate(zc, w)
    s2 = correlate(zc * zc, w)
    sx = correlate(zc, kx)
    sy = correlate(zc, ky)
    var = (s2 - s1 * s1 / n_full - (sx * sx + sy * sy) / sxx) / (n_full - 3)
    out = np.sqrt(np.maximum(var, 0.0))
    out[n < n_full - 0.5] = np.nan
    return out


def progress_path(tag: str) -> Path:
    return OUT_DIR / f"progress_{tag}.json"


def write_progress(tag, state, done, total, t0, extra=None):
    elapsed = time.monotonic() - t0
    rate = done / elapsed if elapsed > 0 and done else 0.0
    eta = (total - done) / rate if rate else None
    d = {"product": tag, "state": state, "tiles_done": done, "tiles_total": total,
         "percent": round(100 * done / total, 2), "elapsed_s": round(elapsed, 1),
         "eta_s": round(eta, 1) if eta is not None else None,
         "eta_utc": (datetime.now(timezone.utc) + timedelta(seconds=eta)).strftime("%Y-%m-%dT%H:%M:%SZ") if eta else None,
         "updated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
    d.update(extra or {})
    p = progress_path(tag)
    p.with_suffix(".tmp").write_text(json.dumps(d, indent=2))
    p.with_suffix(".tmp").replace(p)


def run(product: str, radius_m: float, max_rows: int | None) -> dict:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    tag = f"r{radius_m:g}m_{product}" + (f"_test{max_rows}" if max_rows else "")
    out = OUT_DIR / f"roughness_{tag}.tif"
    t0 = time.monotonic()
    with rasterio.open(PRODUCTS[product]) as src:
        H = min(src.height, max_rows) if max_rows else src.height
        W = src.width
        tr = src.transform
        step = tr.a
        scale = src.scales[0] if src.scales and src.scales[0] else 1.0
        tiles = [(r0, c0) for r0 in range(0, H, TILE) for c0 in range(0, W, TILE)]
        extra = {"dem": PRODUCTS[product].name, "output": str(out), "radius_m": radius_m}
        write_progress(tag, "running", 0, len(tiles), t0, extra)
        profile = dict(driver="GTiff", width=W, height=H, count=1, dtype="int16", crs=src.crs, transform=tr,
                       nodata=NODATA, tiled=True, blockxsize=512, blockysize=512, compress="deflate",
                       predictor=2, zlevel=6, num_threads="all_cpus", bigtiff="yes")
        with rasterio.open(out, "w", **profile) as dst:
            dst.set_band_description(1, f"detrended_rms_height_r{radius_m:g}m_cm")
            dst.update_tags(method="std about the least-squares plane within a disc", radius_m=str(radius_m),
                            units="centimetre", source=PRODUCTS[product].name)
            for i, (r0, c0) in enumerate(tiles):
                r1, c1 = min(r0 + TILE, H), min(c0 + TILE, W)
                xc = tr.c + ((c0 + c1) / 2) * step
                yc = tr.f - ((r0 + r1) / 2) * step
                k = 1 + (xc * xc + yc * yc) / (4 * R_MOON_M * R_MOON_M)
                w, kx, ky, sxx, rp = disc_kernels(radius_m * k / step)
                a0, a1 = r0 - rp, r1 + rp
                b0, b1 = c0 - rp, c1 + rp
                ra0, ra1, rb0, rb1 = max(a0, 0), min(a1, src.height), max(b0, 0), min(b1, src.width)
                z = np.full((a1 - a0, b1 - b0), np.nan)
                z[ra0 - a0:ra1 - a0, rb0 - b0:rb1 - b0] = src.read(1, window=Window(rb0, ra0, rb1 - rb0, ra1 - ra0)).astype(np.float64)
                valid = np.isfinite(z) & (z != src.nodata)
                z = np.where(valid, z * scale, np.nan)
                rough = roughness_tile(z, valid, w, kx, ky, sxx)
                with np.errstate(invalid="ignore"):
                    block = np.where(np.isfinite(rough), np.minimum(np.rint(rough * 100), 32767), NODATA).astype(np.int16)
                dst.write(block[None], window=Window(c0, r0, c1 - c0, r1 - r0))
                write_progress(tag, "running", i + 1, len(tiles), t0, extra)
    write_progress(tag, "done", len(tiles), len(tiles), t0, extra)
    return json.loads(progress_path(tag).read_text())


def status() -> None:
    files = sorted(OUT_DIR.glob("progress_*.json")) if OUT_DIR.exists() else []
    if not files:
        print("no roughness runs yet")
    for f in files:
        d = json.loads(f.read_text())
        print(f"{d['product']:24s} {d['state']:8s} {d['percent']:6.2f}%  {d['elapsed_s']:7.1f} s  eta {d['eta_s']} s"
              + (f"  ERROR {d['error']}" if d.get("error") else ""))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("products", nargs="*")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--radius", type=float, default=100.0, help="circle radius in ground metres")
    ap.add_argument("--rows", type=int, default=None, help="only the first N rows (test)")
    ap.add_argument("--status", action="store_true")
    a = ap.parse_args()
    if a.status:
        status()
        return
    todo = list(PRODUCTS) if a.all else a.products
    for p in todo:
        if p not in PRODUCTS:
            raise SystemExit(f"unknown product {p}; choose from {', '.join(PRODUCTS)}")
    for p in todo:
        tag = f"r{a.radius:g}m_{p}" + (f"_test{a.rows}" if a.rows else "")
        try:
            d = run(p, a.radius, a.rows)
            print(f"{p}: done in {d['elapsed_s']} s")
        except BaseException as exc:
            f = progress_path(tag)
            prev = json.loads(f.read_text()) if f.exists() else {"product": tag}
            prev.update(state="failed", error=f"{type(exc).__name__}: {exc}")
            f.write_text(json.dumps(prev, indent=2))
            raise


if __name__ == "__main__":
    main()
