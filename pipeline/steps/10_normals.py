"""Step 10: surface normal vectors and slope maps from the LOLA / SLDEM2015 elevation maps.

Products (each at the DEM's native resolution and grid):
    south_5m, south_10m, south_20m, south_30m   LOLA south polar (87.5S, 85S, 80S, 75S to the pole)
    south_60m, north_60m                        LOLA polar caps (60 to 90 S / N)
    global_59m                                  SLDEM2015, 60S to 60N, 32 tiles stitched seamlessly
                                                (virtual mosaic, longitude wraps at 0/360)

Method: at every pixel a plane is fitted by least squares to the 3x3 neighbourhood. With
independent Gaussian height errors that fit is the maximum-likelihood estimate of the local
tangent plane, and its residual gives the uncertainty. Map gradients are converted to ground
gradients and rotated into local east/north:
  - polar stereographic: isotropic scale k = 1 + (rho / 2R)^2; "north" points away from the pole
    on the south maps and toward it on the north map (detected from each file's projection);
  - simple cylindrical (SLDEM2015): x = R*lon, y = R*lat, so east distances shrink by cos(lat).
The unit normal in local east-north-up is n = (-dz/dE, -dz/dN, 1) / sqrt(1 + |grad z|^2).

Outputs in out/normals/ (tiled, compressed GeoTIFF, same grid and projection as the DEM):
    normals_<product>.tif  band 1 east * 32767, band 2 north * 32767 (int16),
                           band 3 1-sigma slope uncertainty in 0.01 deg (int16);
                           up = sqrt(1 - east^2 - north^2)
    slope_<product>.tif    slope in 0.01 deg (int16)
    nodata = -32768 where the 3x3 window is incomplete (map edges, DEM gaps).
Downhill-facing azimuth (from north through east) = atan2(east, north).

Progress: out/normals/progress_<product>.json after every strip. Any time:
    python steps/10_normals.py --status           # every product + overall ETA

Run (pipeline venv):
    python steps/10_normals.py --all              # everything not done yet
    python steps/10_normals.py south_30m north_60m
    python steps/10_normals.py global_59m --rows 1024     # quick test (first rows only)
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from xml.sax.saxutils import escape

import numpy as np
import rasterio
from rasterio.crs import CRS
from rasterio.warp import transform as warp_transform
from rasterio.windows import Window

PIPELINE = Path(__file__).resolve().parents[1]
POLAR = PIPELINE / "raw" / "dem" / "lola_polar"
SLDEM = PIPELINE / "raw" / "dem" / "sldem2015"
OUT_DIR = PIPELINE / "out" / "normals"
R_MOON_M = 1737400.0
NODATA = -32768
UNIT = 32767
MIN_FREE_GB = 25
GEO = CRS.from_proj4("+proj=longlat +R=1737400 +no_defs")

PRODUCTS = {
    "south_5m": {"dem": POLAR / "LDEM_875S_5M.LBL", "height_m": 1.0},
    "south_10m": {"dem": POLAR / "LDEM_85S_10M.LBL", "height_m": 1.0},
    "south_20m": {"dem": POLAR / "LDEM_80S_20M.LBL", "height_m": 1.0},
    "south_30m": {"dem": POLAR / "LDEM_75S_30M.LBL", "height_m": 1.0},
    "south_60m": {"dem": POLAR / "LDEM_60S_60M.LBL", "height_m": 1.0},
    "north_60m": {"dem": POLAR / "LDEM_60N_60M.LBL", "height_m": 1.0},
    "global_59m": {"dem": None, "height_m": 1000.0, "wrap": True},
}


def build_sldem_vrt() -> Path:
    """Stitch the 32 SLDEM2015 512 px/deg tiles into one virtual mosaic (no data copied)."""
    tiles = sorted(SLDEM.glob("SLDEM2015_512_*_FLOAT.LBL"))
    if len(tiles) != 32:
        raise FileNotFoundError(f"expected 32 SLDEM2015 tiles in {SLDEM}, found {len(tiles)}")
    info = []
    for t in tiles:
        with rasterio.open(t) as ds:
            info.append((t, ds.transform, ds.width, ds.height, ds.crs, ds.nodata))
    res = info[0][1].a
    x0 = min(i[1].c for i in info)
    y0 = max(i[1].f for i in info)
    W = round((max(i[1].c + i[2] * res for i in info) - x0) / res)
    H = round((y0 - min(i[1].f - i[3] * res for i in info)) / res)
    sources = []
    for t, tr, w, h, _, _ in info:
        xo, yo = round((tr.c - x0) / res), round((y0 - tr.f) / res)
        sources.append(f'<SimpleSource><SourceFilename relativeToVRT="0">{escape(str(t))}</SourceFilename>'
                       f'<SourceBand>1</SourceBand><SrcRect xOff="0" yOff="0" xSize="{w}" ySize="{h}"/>'
                       f'<DstRect xOff="{xo}" yOff="{yo}" xSize="{w}" ySize="{h}"/></SimpleSource>')
    xml = (f'<VRTDataset rasterXSize="{W}" rasterYSize="{H}"><SRS>{escape(info[0][4].to_wkt())}</SRS>'
           f'<GeoTransform>{x0!r}, {res!r}, 0, {y0!r}, 0, {-res!r}</GeoTransform>'
           f'<VRTRasterBand dataType="Float32" band="1"><NoDataValue>{info[0][5]!r}</NoDataValue>'
           + "".join(sources) + "</VRTRasterBand></VRTDataset>")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    path = OUT_DIR / "sldem2015_512.vrt"
    path.write_text(xml)
    return path


class Geometry:
    """Map-to-ground conversion for one DEM: per strip, the factors that turn map gradients
    (dz/dx along +x, dz/dy along +y, per map metre) into dz/dEast and dz/dNorth per ground metre."""

    def __init__(self, ds):
        name = ds.crs.to_wkt().upper()
        self.kind = "polar" if "POLAR" in name or "STEREO" in name else "cylindrical"
        self.tr = ds.transform
        if self.kind == "polar":
            lon, lat = warp_transform(ds.crs, GEO, [0.0, 0.0], [0.0, 100000.0])
            self.away_is_north = lat[1] > lat[0]
            n = np.array([0.0, 1.0]) * (1 if self.away_is_north else -1)
            e = np.array([n[1], -n[0]])
            lon2, _ = warp_transform(ds.crs, GEO, [1000.0 * e[0]], [100000.0 + 1000.0 * e[1]])
            self.east_sign = 1.0 if ((lon2[0] - lon[1] + 540) % 360 - 180) > 0 else -1.0
        else:
            lon, lat = warp_transform(ds.crs, GEO, [0.0, R_MOON_M * math.pi / 4, 0.0], [0.0, 0.0, R_MOON_M * math.pi / 6])
            dlon = (lon[1] - lon[0] + 540) % 360 - 180
            if abs(dlon - 45) > 1e-3 or abs(lat[2] - lat[0] - 30) > 1e-3:
                raise ValueError(f"unexpected cylindrical projection: dlon {dlon}, dlat {lat[2] - lat[0]}")

    def check(self, ds) -> dict:
        """Verify east/north on real pixels: a step along 'east' must raise longitude and a step
        along 'north' must raise latitude, at a spread of points (raises if not)."""
        H, W = ds.height, ds.width
        out = {}
        for frac in [(0.3, 0.3), (0.7, 0.2), (0.5, 0.8), (0.2, 0.9)]:
            r, c = int(frac[0] * H), int(frac[1] * W)
            x = self.tr.c + (c + 0.5) * self.tr.a
            y = self.tr.f + (r + 0.5) * self.tr.e
            (ex, ey), (nx, ny), _ = self.vectors(np.array([[x]]), np.array([[y]]))
            ex, ey, nx, ny = (float(v.ravel()[0]) for v in (ex, ey, nx, ny))
            lon, lat = warp_transform(ds.crs, GEO, [x, x + 50 * ex, x + 50 * nx], [y, y + 50 * ey, y + 50 * ny])
            dlon = (lon[1] - lon[0] + 540) % 360 - 180
            if not (dlon > 0 and abs(lat[1] - lat[0]) < abs(dlon) * 0.05 + 1e-9 and lat[2] > lat[0]):
                raise AssertionError(f"east/north check failed at row {r}, col {c}: dlon {dlon}, dlat_n {lat[2] - lat[0]}")
            out[f"{lat[0]:.2f},{lon[0]:.2f}"] = "ok"
        return out

    def vectors(self, X, Y):
        """Unit map vectors toward east and north, and (ke, kn): map metres per ground metre."""
        if self.kind == "polar":
            rho = np.hypot(X, Y)
            safe = np.where(rho > 0, rho, 1.0)
            s = 1.0 if self.away_is_north else -1.0
            nx = np.where(rho > 0, s * X / safe, 0.0)
            ny = np.where(rho > 0, s * Y / safe, 1.0)
            ex, ey = self.east_sign * ny, -self.east_sign * nx
            k = 1 + rho * rho / (4 * R_MOON_M * R_MOON_M)
            return (ex, ey), (nx, ny), (k, k)
        ones, zeros = np.ones_like(X), np.zeros_like(X)
        coslat = np.cos(Y / R_MOON_M)
        return (ones, zeros), (zeros, ones), (1 / coslat, ones)


def plane_fit(h: np.ndarray, step: float):
    """3x3 least-squares plane fit on an array with a 1-pixel halo on every side.

    Returns map gradients (toward +x, toward +y) and the fit's residual variance (6 dof).
    NaN anywhere in a window makes that pixel NaN.
    """
    win = [[h[i:i + h.shape[0] - 2, j:j + h.shape[1] - 2] for j in range(3)] for i in range(3)]
    gx = ((win[0][2] + win[1][2] + win[2][2]) - (win[0][0] + win[1][0] + win[2][0])) / (6 * step)
    gy = ((win[0][0] + win[0][1] + win[0][2]) - (win[2][0] + win[2][1] + win[2][2])) / (6 * step)
    s = sum(w for row in win for w in row)
    s2 = sum(w * w for row in win for w in row)
    rvar = np.maximum(s2 - s * s / 9 - 6 * step * step * (gx * gx + gy * gy), 0) / 6
    return gx, gy, rvar


def ground_normals(gx, gy, rvar, X, Y, geom: Geometry, step: float):
    (ex, ey), (nx, ny), (ke, kn) = geom.vectors(X, Y)
    dz_de = (gx * ex + gy * ey) * ke
    dz_dn = (gx * nx + gy * ny) * kn
    g2 = dz_de * dz_de + dz_dn * dz_dn
    norm = np.sqrt(1 + g2)
    east, north, up = -dz_de / norm, -dz_dn / norm, 1 / norm
    sigma_g = np.sqrt(rvar / 6) / step * np.maximum(ke, kn)
    sigma_slope = np.degrees(sigma_g / (1 + g2))
    slope = np.degrees(np.arctan(np.sqrt(g2)))
    return east, north, up, slope, sigma_slope


def progress_path(product: str) -> Path:
    """Progress file; test runs (product name with a _testN suffix) get their own."""
    return OUT_DIR / f"progress_{product}.json"


def write_progress(product, state, done, total, t0, px_per_row, extra=None):
    elapsed = time.monotonic() - t0
    rate = done / elapsed if elapsed > 0 and done else 0.0
    eta = (total - done) / rate if rate else None
    data = {"product": product, "state": state, "rows_done": done, "rows_total": total,
            "percent": round(100 * done / total, 2), "elapsed_s": round(elapsed, 1),
            "rows_per_s": round(rate, 1), "mpx_per_s": round(rate * px_per_row / 1e6, 1),
            "eta_s": round(eta, 1) if eta is not None else None,
            "eta_utc": (datetime.now(timezone.utc) + timedelta(seconds=eta)).strftime("%Y-%m-%dT%H:%M:%SZ") if eta else None,
            "updated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
    data.update(extra or {})
    p = progress_path(product)
    p.with_suffix(".tmp").write_text(json.dumps(data, indent=2))
    p.with_suffix(".tmp").replace(p)


def profile_for(src, H, count):
    return dict(driver="GTiff", width=src.width, height=H, count=count, dtype="int16", crs=src.crs,
                transform=src.transform, nodata=NODATA, tiled=True, blockxsize=512, blockysize=512,
                compress="deflate", predictor=2, zlevel=6, num_threads="all_cpus", bigtiff="yes")


def run(product: str, max_rows: int | None = None, strip: int = 1024) -> dict:
    spec = PRODUCTS[product]
    dem = spec["dem"] or build_sldem_vrt()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    suffix = f"_test{max_rows}" if max_rows else ""
    out_n = OUT_DIR / f"normals_{product}{suffix}.tif"
    out_s = OUT_DIR / f"slope_{product}{suffix}.tif"
    free_gb = shutil.disk_usage(OUT_DIR).free / 1e9
    t0 = time.monotonic()
    with rasterio.open(dem) as src:
        H = min(src.height, max_rows) if max_rows else src.height
        W = src.width
        need_gb = H * W * 5.8 / 1e9
        if free_gb - need_gb < MIN_FREE_GB:
            raise OSError(f"{product}: needs ~{need_gb:.0f} GB, only {free_gb:.0f} GB free (keeping {MIN_FREE_GB} GB spare)")
        geom = Geometry(src)
        checks = geom.check(src)
        tr = src.transform
        step = tr.a
        scale = (src.scales[0] if src.scales and src.scales[0] else 1.0) * spec["height_m"]
        nod = src.nodata
        wrap = spec.get("wrap", False)
        extra = {"dem": Path(dem).name, "normals": str(out_n), "slope": str(out_s), "kind": geom.kind,
                 "grid": f"{W}x{src.height} at {step:.2f} m", "orientation_checks": checks}
        tag = product + suffix
        write_progress(tag, "running", 0, H, t0, W, extra)
        x_cols = tr.c + (np.arange(W) + 0.5) * step
        with rasterio.open(out_n, "w", **profile_for(src, H, 3)) as dn, rasterio.open(out_s, "w", **profile_for(src, H, 1)) as ds_:
            for b, d in enumerate(["normal_east_x32767", "normal_north_x32767", "slope_sigma_centideg"], 1):
                dn.set_band_description(b, d)
            dn.update_tags(method="3x3 least-squares plane fit (MLE)", frame="local east-north-up; up = sqrt(1 - e^2 - n^2)",
                           source=Path(dem).name, projection_kind=geom.kind)
            ds_.set_band_description(1, "slope_centideg")
            ds_.update_tags(source=Path(dem).name, units="0.01 degree")
            for r0 in range(0, H, strip):
                r1 = min(r0 + strip, H)
                a0, a1 = max(r0 - 1, 0), min(r1 + 1, src.height)
                h = src.read(1, window=Window(0, a0, W, a1 - a0)).astype(np.float64)
                if nod is not None:
                    h[(h == nod) | (h < -1e30)] = np.nan
                h *= scale
                if r0 == 0:
                    h = np.vstack([np.full((1, W), np.nan), h])
                if a1 == src.height and r1 == src.height:
                    h = np.vstack([h, np.full((1, W), np.nan)])
                pad = (h[:, -1:], h[:, :1]) if wrap else (np.full((h.shape[0], 1), np.nan),) * 2
                h = np.hstack([pad[0], h, pad[1]])
                gx, gy, rvar = plane_fit(h, step)
                rows = np.arange(r0, r1)
                Y = (tr.f + (rows + 0.5) * tr.e)[:, None] * np.ones((1, W))
                X = np.ones((r1 - r0, 1)) * x_cols[None, :]
                first = r0 - (a0 if r0 > 0 else -1) - 1
                gx, gy, rvar = gx[first:first + r1 - r0], gy[first:first + r1 - r0], rvar[first:first + r1 - r0]
                e, n, _, sl, sig = ground_normals(gx, gy, rvar, X, Y, geom, step)
                bad = ~np.isfinite(e)
                with np.errstate(invalid="ignore"):
                    block = np.stack([np.where(bad, NODATA, np.rint(e * UNIT)),
                                      np.where(bad, NODATA, np.rint(n * UNIT)),
                                      np.where(bad, NODATA, np.minimum(np.rint(sig * 100), 32767))]).astype(np.int16)
                    slope_block = np.where(bad, NODATA, np.rint(sl * 100)).astype(np.int16)
                dn.write(block, window=Window(0, r0, W, r1 - r0))
                ds_.write(slope_block[None], window=Window(0, r0, W, r1 - r0))
                write_progress(tag, "running", r1, H, t0, W, extra)
    write_progress(tag, "done", H, H, t0, W, extra)
    return json.loads(progress_path(tag).read_text())


def status() -> None:
    rows, rem_px, rate_px = [], 0.0, []
    for p in PRODUCTS:
        f = progress_path(p)
        if not f.exists():
            rows.append(f"{p:11s} not started")
            continue
        d = json.loads(f.read_text())
        rows.append(f"{p:11s} {d['state']:8s} {d['percent']:6.2f}%  {d['elapsed_s']:7.1f} s  "
                    f"{d.get('mpx_per_s', 0):6.1f} Mpx/s  eta {d['eta_s'] if d['eta_s'] is not None else '-'} s"
                    + (f"  ERROR {d['error']}" if d.get("error") else ""))
        if d.get("mpx_per_s"):
            rate_px.append(d["mpx_per_s"])
    print("\n".join(rows))
    left = [p for p in PRODUCTS if not progress_path(p).exists() or json.loads(progress_path(p).read_text())["state"] != "done"]
    if rate_px and left:
        px = 0.0
        for p in left:
            dem = PRODUCTS[p]["dem"]
            f = progress_path(p)
            frac = json.loads(f.read_text())["percent"] / 100 if f.exists() else 0.0
            if dem:
                with rasterio.open(dem) as ds:
                    px += ds.width * ds.height * (1 - frac)
            else:
                px += 184320 * 61440 * (1 - frac)
        r = sorted(rate_px)[len(rate_px) // 2] * 1e6
        print(f"overall: {len(left)} product(s) left, ~{px / 1e9:.1f} billion px, ~{px / r / 60:.1f} min at {r / 1e6:.0f} Mpx/s")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("products", nargs="*", help=f"any of: {', '.join(PRODUCTS)}")
    ap.add_argument("--all", action="store_true", help="every product not already done")
    ap.add_argument("--rows", type=int, default=None, help="only the first N rows (test)")
    ap.add_argument("--strip", type=int, default=1024, help="rows per strip (multiple of 512)")
    ap.add_argument("--status", action="store_true", help="progress of all products")
    a = ap.parse_args()
    if a.status:
        status()
        return
    todo = list(a.products)
    if a.all:
        todo = [p for p in PRODUCTS if not (progress_path(p).exists()
                and json.loads(progress_path(p).read_text())["state"] == "done")]
    for p in todo:
        if p not in PRODUCTS:
            raise SystemExit(f"unknown product {p}; choose from {', '.join(PRODUCTS)}")
    for p in todo:
        try:
            d = run(p, a.rows, a.strip)
            print(f"{p}: done in {d['elapsed_s']} s")
        except BaseException as exc:
            f = progress_path(p + (f"_test{a.rows}" if a.rows else ""))
            prev = json.loads(f.read_text()) if f.exists() else {"product": p}
            prev.update(state="failed", error=f"{type(exc).__name__}: {exc}")
            f.write_text(json.dumps(prev, indent=2))
            raise


if __name__ == "__main__":
    main()
