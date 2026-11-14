"""Step 10: surface normal vectors from a LOLA south polar DEM (default LDEM_75S_30M, 30 m).

Method: at every pixel a plane is fitted by least squares to the 3x3 neighbourhood. With
independent Gaussian height errors that fit is the maximum-likelihood estimate of the local
tangent plane, and its residual gives the uncertainty. Map distances are converted to ground
distances with the polar stereographic scale factor k = 1 + (rho / 2R)^2, and the map gradient
is rotated into local east/north (south polar stereographic: +x = 90E, +y = 0E, lon = atan2(x, y),
north = away from the pole). The unit normal in local east-north-up is
    n = (-dz/dE, -dz/dN, 1) / sqrt(1 + |grad z|^2).

Output: out/normals/normals_enu_30m.tif, same grid and projection as the DEM, tiled + compressed:
    band 1  east component of the unit normal   * 32767  (int16)
    band 2  north component of the unit normal  * 32767  (int16)
    band 3  1-sigma uncertainty of the slope angle, in 0.01 degrees (int16)
    up component = sqrt(1 - east^2 - north^2); nodata = -32768 (outer 1-pixel border).
Slope = acos(up); the direction the slope faces (downhill azimuth, from north through east)
= atan2(east, north).

Progress: out/normals/progress.json is rewritten after every strip (rows done, percent, rate,
ETA). Check it any time with:  python steps/10_normals.py --status

Run (pipeline venv):  python steps/10_normals.py            # whole DEM
                      python steps/10_normals.py --rows 4096  # first rows only (quick test)
"""
from __future__ import annotations

import argparse
import json
import math
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import rasterio
from rasterio.windows import Window

PIPELINE = Path(__file__).resolve().parents[1]
DEFAULT_DEM = PIPELINE / "raw" / "dem" / "lola_polar" / "LDEM_75S_30M.LBL"
OUT_DIR = PIPELINE / "out" / "normals"
PROGRESS = OUT_DIR / "progress.json"
R_MOON_M = 1737400.0
NODATA = -32768
UNIT = 32767


def plane_fit(h: np.ndarray, step: float):
    """3x3 least-squares plane fit on rows with a one-row/column halo.

    Returns map-frame gradients (dz/dx toward +x, dz/dy toward +y) and the residual variance
    of the fit (6 degrees of freedom) for the interior.
    """
    win = [[h[i:i + h.shape[0] - 2, j:j + h.shape[1] - 2] for j in range(3)] for i in range(3)]
    left = win[0][0] + win[1][0] + win[2][0]
    right = win[0][2] + win[1][2] + win[2][2]
    top = win[0][0] + win[0][1] + win[0][2]
    bottom = win[2][0] + win[2][1] + win[2][2]
    gx = (right - left) / (6 * step)
    gy = (top - bottom) / (6 * step)
    s = sum(w for row in win for w in row)
    s2 = sum(w * w for row in win for w in row)
    rvar = np.maximum(s2 - s * s / 9 - 6 * step * step * (gx * gx + gy * gy), 0) / 6
    return gx, gy, rvar


def normals_from_gradient(gx, gy, rvar, x, y, step):
    """Unit normals (east, north, up) and slope sigma (deg) from map-frame gradients."""
    rho = np.hypot(x, y)
    k = 1 + rho * rho / (4 * R_MOON_M * R_MOON_M)
    gx, gy = gx * k, gy * k
    safe = np.where(rho > 0, rho, 1.0)
    ux, uy = np.where(rho > 0, x / safe, 0.0), np.where(rho > 0, y / safe, 1.0)
    dz_de = gx * uy - gy * ux
    dz_dn = gx * ux + gy * uy
    norm = np.sqrt(1 + dz_de * dz_de + dz_dn * dz_dn)
    east, north = -dz_de / norm, -dz_dn / norm
    sigma_g = np.sqrt(rvar / 6) / (step / k)
    sigma_slope = np.degrees(sigma_g / (1 + dz_de * dz_de + dz_dn * dz_dn))
    return east, north, 1 / norm, sigma_slope


def write_progress(state: str, done: int, total: int, t0: float, extra: dict | None = None) -> None:
    elapsed = time.monotonic() - t0
    rate = done / elapsed if elapsed > 0 and done else 0.0
    eta = (total - done) / rate if rate else None
    data = {
        "state": state, "rows_done": done, "rows_total": total,
        "percent": round(100 * done / total, 2), "elapsed_s": round(elapsed, 1),
        "rows_per_s": round(rate, 1), "eta_s": round(eta, 1) if eta is not None else None,
        "eta_utc": (datetime.now(timezone.utc) + timedelta(seconds=eta)).strftime("%Y-%m-%dT%H:%M:%SZ") if eta else None,
        "updated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    data.update(extra or {})
    tmp = PROGRESS.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2))
    tmp.replace(PROGRESS)


def run(dem: Path, out: Path, max_rows: int | None, strip: int) -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    t0 = time.monotonic()
    with rasterio.open(dem) as src:
        H = min(src.height, max_rows) if max_rows else src.height
        W = src.width
        tr = src.transform
        step = tr.a
        scale = src.scales[0] if src.scales and src.scales[0] else 1.0
        profile = dict(driver="GTiff", width=W, height=H, count=3, dtype="int16", crs=src.crs,
                       transform=tr, nodata=NODATA, tiled=True, blockxsize=512, blockysize=512,
                       compress="deflate", predictor=2, zlevel=6, num_threads="all_cpus", bigtiff="yes")
        write_progress("running", 0, H, t0, {"dem": dem.name, "output": str(out)})
        x_cols = tr.c + (np.arange(W) + 0.5) * step
        with rasterio.open(out, "w", **profile) as dst:
            for b, desc in enumerate(["normal_east_x32767", "normal_north_x32767", "slope_sigma_centideg"], 1):
                dst.set_band_description(b, desc)
            dst.update_tags(method="3x3 least-squares plane fit (MLE), polar stereographic scale corrected",
                            frame="local east-north-up; up = sqrt(1 - e^2 - n^2)", source=dem.name)
            for r0 in range(0, H, strip):
                r1 = min(r0 + strip, H)
                a0, a1 = max(r0 - 1, 0), min(r1 + 1, src.height)
                raw = src.read(1, window=Window(0, a0, W, a1 - a0))
                h = raw.astype(np.float64) * scale
                gx, gy, rvar = plane_fit(h, step)
                rows = np.arange(a0 + 1, a1 - 1)
                y = tr.f - (rows + 0.5) * step
                X, Y = np.meshgrid(x_cols[1:-1], y)
                e, n, _, sig = normals_from_gradient(gx, gy, rvar, X, Y, step)
                bad = np.zeros(gx.shape, dtype=bool)
                for i in range(3):
                    for j in range(3):
                        bad |= raw[i:i + gx.shape[0], j:j + gx.shape[1]] == NODATA
                computed = np.stack([
                    np.where(bad, NODATA, np.rint(e * UNIT)),
                    np.where(bad, NODATA, np.rint(n * UNIT)),
                    np.where(bad, NODATA, np.minimum(np.rint(sig * 100), 32767)),
                ]).astype(np.int16)
                block = np.full((3, r1 - r0, W), NODATA, dtype=np.int16)
                lo, hi = max(r0, a0 + 1), min(r1, a1 - 1)
                if hi > lo:
                    block[:, lo - r0:hi - r0, 1:-1] = computed[:, lo - (a0 + 1):hi - (a0 + 1), :]
                dst.write(block, window=Window(0, r0, W, r1 - r0))
                write_progress("running", r1, H, t0, {"dem": dem.name, "output": str(out)})
    write_progress("done", H, H, t0, {"dem": dem.name, "output": str(out)})


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dem", type=Path, default=DEFAULT_DEM)
    ap.add_argument("--out", type=Path, default=None)
    ap.add_argument("--rows", type=int, default=None, help="only the first N rows (test)")
    ap.add_argument("--strip", type=int, default=1024, help="rows per strip (multiple of 512)")
    ap.add_argument("--status", action="store_true", help="print progress of a running/finished job")
    a = ap.parse_args()
    if a.status:
        print(PROGRESS.read_text() if PROGRESS.exists() else "no run yet")
        return
    out = a.out or OUT_DIR / ("normals_enu_30m.tif" if not a.rows else f"normals_enu_30m_test{a.rows}.tif")
    try:
        run(a.dem, out, a.rows, a.strip)
    except BaseException as exc:
        PROGRESS.parent.mkdir(parents=True, exist_ok=True)
        prev = json.loads(PROGRESS.read_text()) if PROGRESS.exists() else {}
        prev.update(state="failed", error=f"{type(exc).__name__}: {exc}")
        PROGRESS.write_text(json.dumps(prev, indent=2))
        raise


if __name__ == "__main__":
    main()
