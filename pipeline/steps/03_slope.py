"""Step 03: slope (degrees) from a LOLA south polar stereographic DEM.

Input is a DEM downloaded by step 01 (open the .LBL; GDAL reads the .IMG next to it):
    raw/dem/lola_polar/LDEM_60S_60M.LBL   covers to 60S, 60 m  (use this one to reach 75S)
    raw/dem/lola_polar/LDEM_80S_20M.LBL   covers to 80S only, 20 m

    python steps/03_slope.py raw/.../LDEM_60S_60M.LBL                       # crop to 75S, native res
    python steps/03_slope.py raw/.../LDEM_60S_60M.LBL --res 240             # resample to 240 m first
    python steps/03_slope.py raw/.../LDEM_60S_60M.LBL --compare ../data/pendiente_polo_sur.npz

Output (same layout as data/pendiente_polo_sur.npz, so both are interchangeable):
    out/slope.npz  -> pendiente_deg[ny, nx] float32, x_km[nx], y_km[ny] (y descending, row 0 = top)
    out/slope.png  -> 8-bit preview, 0..32.5 deg

Coordinates stay in south polar stereographic (lat_0=-90, lon_0=0, R=1737.4 km):
+x points to 90E, +y points to 0E, so the top of the image is longitude 0, as in the PGDA/LOLA maps.
Heights are raw * scale (ignore GDAL's 1737.4 km offset; it cancels in the gradient anyway).
Pixel spacing is corrected by the stereographic scale factor k = sec^2(colat/2) (1.7 % at 75S).
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np

PIPELINE = Path(__file__).resolve().parents[1]
OUT = PIPELINE / "out"
R_MOON_KM = 1737.4
VMAX = 32.5  # colour bar maximum of the reference map


def rho_for_lat(lat_deg: float) -> float:
    """Polar stereographic radius (km) of a south latitude."""
    return 2 * R_MOON_KM * np.tan(np.radians(90 + lat_deg) / 2)


def read_dem(path: Path, max_lat: float, res_m: float | None):
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.windows import from_bounds

    with rasterio.open(path) as ds:
        r_m = rho_for_lat(max_lat) * 1000
        win = from_bounds(-r_m, -r_m, r_m, r_m, ds.transform).round_offsets().round_lengths()
        win = win.intersection(rasterio.windows.Window(0, 0, ds.width, ds.height))
        native = abs(ds.transform.a)
        if res_m and res_m > native:
            f = res_m / native
            shape = (max(1, round(win.height / f)), max(1, round(win.width / f)))
        else:
            shape = (int(win.height), int(win.width))
        raw = ds.read(1, window=win, out_shape=shape, resampling=Resampling.average, masked=True)
        scale = ds.scales[0] if ds.scales and ds.scales[0] else 1.0
        wt = ds.window_transform(win) * rasterio.Affine.scale(win.width / shape[1], win.height / shape[0])
        units = (ds.units[0] or "").lower() if ds.units else ""
    h = raw.astype(np.float32).filled(np.nan) * np.float32(scale)
    if "km" in units or path.name.upper().startswith("SLDEM"):
        h *= 1000  # SLDEM2015 is in km
    nx, ny = shape[1], shape[0]
    x_m = wt.c + wt.a * (np.arange(nx) + 0.5)
    y_m = wt.f + wt.e * (np.arange(ny) + 0.5)
    return h, x_m, y_m


def slope_deg(h: np.ndarray, x_m: np.ndarray, y_m: np.ndarray) -> np.ndarray:
    dx = abs(x_m[1] - x_m[0])
    dy = abs(y_m[1] - y_m[0])
    gy, gx = np.gradient(h, dy, dx)  # per map metre; row axis sign is irrelevant for magnitude
    X, Y = np.meshgrid(x_m / 1000, y_m / 1000)
    colat = 2 * np.arctan(np.hypot(X, Y) / (2 * R_MOON_KM))
    k = 1 / np.cos(colat / 2) ** 2  # map metres per ground metre
    s = np.degrees(np.arctan(np.hypot(gx, gy) * k)).astype(np.float32)
    return s


def mask_disk(s: np.ndarray, x_km: np.ndarray, y_km: np.ndarray, max_lat: float) -> None:
    X, Y = np.meshgrid(x_km, y_km)
    s[np.hypot(X, Y) > rho_for_lat(max_lat)] = np.nan


def save(s, x_km, y_km, out: Path) -> None:
    from PIL import Image

    out.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(out / "slope.npz", pendiente_deg=s, x_km=x_km.astype(np.float32), y_km=y_km.astype(np.float32))
    img = np.nan_to_num(np.clip(s / VMAX, 0, 1) * 255, nan=0).astype(np.uint8)
    Image.fromarray(img).save(out / "slope.png")
    print(f"wrote {out / 'slope.npz'} and slope.png  ({s.shape[1]}x{s.shape[0]} px, {abs(x_km[1] - x_km[0]) * 1000:.0f} m)")


def compare(s, x_km, y_km, ref_path: Path) -> None:
    """Resample our slope onto the reference grid and report agreement and any spatial shift."""
    ref = np.load(ref_path)
    rs, rx, ry = ref["pendiente_deg"], ref["x_km"], ref["y_km"]
    # nearest-neighbour lookup of a block-averaged copy at the reference spacing
    f = max(1, int(round(abs(rx[1] - rx[0]) / abs(x_km[1] - x_km[0]))))
    if f > 1:
        ny, nx = (s.shape[0] // f) * f, (s.shape[1] // f) * f
        s2 = np.nanmean(s[:ny, :nx].reshape(ny // f, f, nx // f, f), axis=(1, 3))
        x2 = x_km[:nx].reshape(-1, f).mean(1)
        y2 = y_km[:ny].reshape(-1, f).mean(1)
    else:
        s2, x2, y2 = s, x_km, y_km
    ix = np.clip(np.rint((rx - x2[0]) / (x2[1] - x2[0])).astype(int), 0, len(x2) - 1)
    iy = np.clip(np.rint((ry - y2[0]) / (y2[1] - y2[0])).astype(int), 0, len(y2) - 1)
    ours = s2[np.ix_(iy, ix)]
    ours = np.minimum(ours, VMAX)  # the reference colour bar saturates at ~32.4
    ok = np.isfinite(ours) & np.isfinite(rs)
    a, b = ours[ok], rs[ok]
    print(f"compare on {ok.sum():,} px: corr={np.corrcoef(a, b)[0, 1]:.3f}  "
          f"mean ours={a.mean():.2f} ref={b.mean():.2f}  MAE={np.abs(a - b).mean():.2f} deg")
    # shift via FFT cross-correlation on the central region
    c = slice(len(ry) // 4, 3 * len(ry) // 4)
    A = np.nan_to_num(ours[c, c] - np.nanmean(ours[c, c]))
    B = np.nan_to_num(rs[c, c] - np.nanmean(rs[c, c]))
    xc = np.fft.ifft2(np.fft.fft2(A) * np.conj(np.fft.fft2(B))).real
    dy, dx = np.unravel_index(np.argmax(xc), xc.shape)
    dy = dy - xc.shape[0] if dy > xc.shape[0] // 2 else dy
    dx = dx - xc.shape[1] if dx > xc.shape[1] // 2 else dx
    px = abs(rx[1] - rx[0])
    # positive dx: reference features sit further +x (east-of-0E side) than ours; positive dy: further down (row axis)
    print(f"reference offset vs DEM: dx={-dx} px ({-dx * px:+.2f} km), dy={-dy} px ({-dy * px:+.2f} km)  -> 0,0 means the grids match")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("dem", type=Path, help="LOLA polar DEM (.LBL) or any GDAL raster in south polar stereographic metres")
    ap.add_argument("--max-lat", type=float, default=-75.0, help="crop to this latitude (default -75)")
    ap.add_argument("--res", type=float, help="resample to this pixel size in metres before the gradient")
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--compare", type=Path, help="reference npz (e.g. ../data/pendiente_polo_sur.npz)")
    args = ap.parse_args()

    h, x_m, y_m = read_dem(args.dem, args.max_lat, args.res)
    s = slope_deg(h, x_m, y_m)
    x_km, y_km = x_m / 1000, y_m / 1000
    mask_disk(s, x_km, y_km, args.max_lat)
    save(s, x_km, y_km, args.out)
    if args.compare:
        compare(s, x_km, y_km, args.compare)


if __name__ == "__main__":
    main()
