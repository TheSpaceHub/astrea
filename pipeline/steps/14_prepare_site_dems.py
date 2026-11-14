"""Step 14: Extract real local DEM tiles (near 4 km, mid 40 km) and 100 m/px LROC WAC
orthophotos for every catalog landing site from the raw NASA/JAXA datasets in pipeline/raw/.

Sources used (highest resolution available per latitude):
  - 87.5S..90S : LOLA Polar LDEM_875S_5M   (5 m/px)
  - 80S..87.5S : LOLA Polar LDEM_80S_20M  (20 m/px)
  - 60S..80S   : LOLA Polar LDEM_60S_60M  (60 m/px)
  - 60S..60N   : SLDEM2015 512 px/deg     (~59 m/px LOLA + Kaguya TC)
  - Color      : LROC WAC_CSHADE_100M     (100 m/px)

Outputs to apps/web/public/textures/sites/<site-id>/:
  near.f32     (401x401 float32-le, 4 km extent, 10 m spacing, relative to centre)
  mid.f32      (401x401 float32-le, 40 km extent, 100 m spacing, relative to centre)
  wac-40km.jpg (512x512 real LROC WAC orthophoto covering the 40 km mid tile)
  meta.json    (source metadata & native resolution)
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import rasterio
from PIL import Image
from rasterio.warp import transform as warp_transform
from rasterio.windows import Window

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "pipeline" / "raw"
SITES_JSON = ROOT / "packages" / "catalog" / "src" / "sites.json"
OUT_ROOT = ROOT / "apps" / "web" / "public" / "textures" / "sites"

MOON_R_M = 1_737_400.0
SKIP_SITES = {"apollo-17", "esqueleton-point"}
NAC_DTM_BASE = "https://pds.lroc.asu.edu/data/LRO-L-LROC-5-RDR-V1.0/LROLRC_2001/DATA/SDP/NAC_DTM"
NAC_DTM_SITES: dict[str, str] = {
    "apollo-11": "APOLLO11",
    "apollo-12": "APOLLO12",
    "apollo-14": "APOLLO14",
    "apollo-15": "APOLLO15",
    "apollo-16": "APOLLO16",
    "change-3": "CHANGE3",
    "change-4": "CHANGE4",
    "change-6": "CHANGE6",
}


def tangent_lat_lon(lat0_deg: float, lon0_deg: float, east_m: np.ndarray, north_m: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Local east/north (m) on the tangent plane -> selenographic (lat_deg, lon_deg in [-180, 180))."""
    la = math.radians(lat0_deg)
    lo = math.radians(lon0_deg)
    cl, sl = math.cos(la), math.sin(la)
    co, so = math.cos(lo), math.sin(lo)
    x = MOON_R_M * cl * co - east_m * so - north_m * sl * co
    y = MOON_R_M * cl * so + east_m * co - north_m * sl * so
    z = MOON_R_M * sl + north_m * cl
    lat = np.degrees(np.arctan2(z, np.hypot(x, y)))
    lon = np.degrees(np.arctan2(y, x))
    return lat, lon


def make_grid(lat0: float, lon0: float, extent_m: float, size: int) -> tuple[np.ndarray, np.ndarray]:
    half = extent_m / 2.0
    e = np.linspace(-half, half, size, dtype=np.float64)
    n = np.linspace(half, -half, size, dtype=np.float64)  # row 0 = north edge
    ee, nn = np.meshgrid(e, n)
    return tangent_lat_lon(lat0, lon0, ee, nn)


def bilinear_sample_window(ds: rasterio.DatasetReader, xs: np.ndarray, ys: np.ndarray, band: int = 1, scale_override: float | None = None) -> np.ndarray:
    """Sample a rasterio dataset at projected (xs, ys) coordinates using bilinear interpolation."""
    inv = ~ds.transform
    cols, rows = inv * (xs, ys)
    c_min = max(0, int(np.floor(cols.min())) - 2)
    c_max = min(ds.width - 1, int(np.ceil(cols.max())) + 2)
    r_min = max(0, int(np.floor(rows.min())) - 2)
    r_max = min(ds.height - 1, int(np.ceil(rows.max())) + 2)
    win = Window(c_min, r_min, c_max - c_min + 1, r_max - r_min + 1)
    arr = ds.read(band, window=win).astype(np.float64)
    if scale_override is not None:
        arr *= scale_override
    elif ds.scales and ds.scales[band - 1]:
        arr *= float(ds.scales[band - 1])

    lc = np.clip(cols - c_min, 0.0, arr.shape[1] - 1.0001)
    lr = np.clip(rows - r_min, 0.0, arr.shape[0] - 1.0001)
    c0 = np.floor(lc).astype(np.int32)
    r0 = np.floor(lr).astype(np.int32)
    fc = lc - c0
    fr = lr - r0
    v00 = arr[r0, c0]
    v10 = arr[r0, c0 + 1]
    v01 = arr[r0 + 1, c0]
    v11 = arr[r0 + 1, c0 + 1]
    return (v00 * (1.0 - fc) + v10 * fc) * (1.0 - fr) + (v01 * (1.0 - fc) + v11 * fc) * fr


def sample_sldem_lat_lon(lat_deg: np.ndarray, lon_deg: np.ndarray) -> tuple[np.ndarray, str]:
    """Sample SLDEM2015 (512 px/deg, SIMPLE CYLINDRICAL, heights in km -> m)."""
    lat_c = float(lat_deg.mean())
    lon_360 = float(lon_deg.mean()) % 360.0
    if lat_c >= 30:
        lat_tag, lat_max = "30N_60N", 60.0
    elif lat_c >= 0:
        lat_tag, lat_max = "00N_30N", 30.0
    elif lat_c >= -30:
        lat_tag, lat_max = "30S_00S", 0.0
    else:
        lat_tag, lat_max = "60S_30S", -30.0

    lon_bin = int(lon_360 // 45) * 45
    lon_tag = f"{lon_bin:03d}_{lon_bin + 45:03d}"
    lbl = RAW / "dem" / "sldem2015" / f"SLDEM2015_512_{lat_tag}_{lon_tag}_FLOAT.LBL"
    if not lbl.exists():
        raise FileNotFoundError(f"Missing SLDEM tile: {lbl}")

    ppd = 512.0
    lon_arr = np.mod(lon_deg, 360.0)
    # Handle antimeridian wrap inside a tile if needed
    cols = (lon_arr - lon_bin) * ppd - 0.5
    rows = (lat_max - lat_deg) * ppd - 0.5

    with rasterio.open(lbl) as ds:
        c_min = max(0, int(np.floor(cols.min())) - 2)
        c_max = min(ds.width - 1, int(np.ceil(cols.max())) + 2)
        r_min = max(0, int(np.floor(rows.min())) - 2)
        r_max = min(ds.height - 1, int(np.ceil(rows.max())) + 2)
        win = Window(c_min, r_min, c_max - c_min + 1, r_max - r_min + 1)
        arr = ds.read(1, window=win).astype(np.float64) * 1000.0  # km -> m

    lc = np.clip(cols - c_min, 0.0, arr.shape[1] - 1.0001)
    lr = np.clip(rows - r_min, 0.0, arr.shape[0] - 1.0001)
    c0 = np.floor(lc).astype(np.int32)
    r0 = np.floor(lr).astype(np.int32)
    fc = lc - c0
    fr = lr - r0
    out = (
        (arr[r0, c0] * (1.0 - fc) + arr[r0, c0 + 1] * fc) * (1.0 - fr)
        + (arr[r0 + 1, c0] * (1.0 - fc) + arr[r0 + 1, c0 + 1] * fc) * fr
    )
    return out, lbl.name


def sample_dem(lat_deg: np.ndarray, lon_deg: np.ndarray, lat0: float) -> tuple[np.ndarray, str, int]:
    """Return (heights_m, source_name, native_res_m)."""
    if lat0 <= -87.5:
        lbl = RAW / "dem" / "lola_polar" / "LDEM_875S_5M.LBL"
        native_m = 5
    elif lat0 <= -80.0:
        lbl = RAW / "dem" / "lola_polar" / "LDEM_80S_20M.LBL"
        native_m = 20
    elif lat0 <= -60.0:
        lbl = RAW / "dem" / "lola_polar" / "LDEM_60S_60M.LBL"
        native_m = 60
    else:
        h, name = sample_sldem_lat_lon(lat_deg, lon_deg)
        return h, name, 59

    with rasterio.open(lbl) as ds:
        xs, ys = warp_transform(ds.crs.geodetic_crs, ds.crs, lon_deg.ravel(), lat_deg.ravel())
        xs = np.asarray(xs, dtype=np.float64).reshape(lat_deg.shape)
        ys = np.asarray(ys, dtype=np.float64).reshape(lat_deg.shape)
        return bilinear_sample_window(ds, xs, ys, band=1), lbl.name, native_m


def sample_wac(lat_deg: np.ndarray, lon_deg: np.ndarray, lat0: float, lon0: float) -> np.ndarray:
    """Sample real 100 m/px LROC WAC_CSHADE mosaic as uint8 (H, W, 3)."""
    if lat0 <= -60.0:
        tif = RAW / "wac_cshade" / "WAC_CSHADE_P900S0000_100M.TIF"
    elif lat0 >= 60.0:
        tif = RAW / "wac_cshade" / "WAC_CSHADE_P900N0000_100M.TIF"
    else:
        lon_360 = lon0 % 360.0
        q = [450, 1350, 2250, 3150][int(lon_360 // 90) % 4]
        hemi = "N" if lat0 >= 0 else "S"
        tif = RAW / "wac_cshade" / f"WAC_CSHADE_E300{hemi}{q:04d}_100M.TIF"

    with rasterio.open(tif) as ds:
        if -60.0 < lat0 < 60.0:
            xs = np.radians(np.mod(lon_deg, 360.0)) * MOON_R_M
            ys = np.radians(lat_deg) * MOON_R_M
        else:
            xs, ys = warp_transform(ds.crs.geodetic_crs, ds.crs, lon_deg.ravel(), lat_deg.ravel())
            xs = np.asarray(xs, dtype=np.float64).reshape(lat_deg.shape)
            ys = np.asarray(ys, dtype=np.float64).reshape(lat_deg.shape)
        channels = []
        for b in (1, 2, 3):
            if b <= ds.count:
                v = bilinear_sample_window(ds, xs, ys, band=b, scale_override=1.0)
                channels.append(np.clip(np.round(v), 0, 255).astype(np.uint8))
        if len(channels) == 1:
            channels = [channels[0], channels[0], channels[0]]
        return np.stack(channels, axis=-1)


def sample_nac_dtm(name: str, lat_deg: np.ndarray, lon_deg: np.ndarray, base_h: np.ndarray) -> tuple[np.ndarray, str, int]:
    """Sample a 2 m/px LROC NAC DTM via GDAL /vsicurl/, datum-aligned and feathered onto base_h."""
    local_tif = RAW / "dem" / "nac" / f"NAC_DTM_{name}.TIF"
    uri = str(local_tif) if local_tif.exists() else f"/vsicurl/{NAC_DTM_BASE}/{name}/NAC_DTM_{name}.TIF"
    with rasterio.open(uri) as ds:
        xs, ys = warp_transform(ds.crs.geodetic_crs, ds.crs, lon_deg.ravel(), lat_deg.ravel())
        xs = np.asarray(xs, dtype=np.float64).reshape(lat_deg.shape)
        ys = np.asarray(ys, dtype=np.float64).reshape(lat_deg.shape)
        cols, rows = (~ds.transform) * (xs, ys)
        in_bounds = (cols >= 0.0) & (cols <= ds.width - 1.0001) & (rows >= 0.0) & (rows <= ds.height - 1.0001)
        if not np.any(in_bounds):
            raise RuntimeError(f"NAC_DTM_{name} does not overlap target grid")

        c_min = max(0, int(np.floor(cols[in_bounds].min())) - 1)
        c_max = min(ds.width - 1, int(np.ceil(cols[in_bounds].max())) + 1)
        r_min = max(0, int(np.floor(rows[in_bounds].min())) - 1)
        r_max = min(ds.height - 1, int(np.ceil(rows[in_bounds].max())) + 1)
        win = Window(c_min, r_min, c_max - c_min + 1, r_max - r_min + 1)
        arr = ds.read(1, window=win).astype(np.float64)
        nodata = ds.nodata
        bad = ~np.isfinite(arr) | (np.abs(arr) > 50000.0)
        if nodata is not None and np.isfinite(nodata):
            bad |= np.isclose(arr, float(nodata), rtol=1e-5, atol=1e-3)

        lc = np.where(in_bounds, np.clip(cols - c_min, 0.0, arr.shape[1] - 1.0001), 0.0)
        lr = np.where(in_bounds, np.clip(rows - r_min, 0.0, arr.shape[0] - 1.0001), 0.0)
        c0 = np.floor(lc).astype(np.int32)
        r0 = np.floor(lr).astype(np.int32)
        fc, fr = lc - c0, lr - r0

        valid = in_bounds & (~bad[r0, c0]) & (~bad[r0, c0 + 1]) & (~bad[r0 + 1, c0]) & (~bad[r0 + 1, c0 + 1])
        if np.sum(valid) < 100:
            raise RuntimeError(f"NAC_DTM_{name} has too few valid pixels ({int(np.sum(valid))})")

        v00 = np.where(valid, arr[r0, c0], 0.0)
        v10 = np.where(valid, arr[r0, c0 + 1], 0.0)
        v01 = np.where(valid, arr[r0 + 1, c0], 0.0)
        v11 = np.where(valid, arr[r0 + 1, c0 + 1], 0.0)
        nac_h = (v00 * (1.0 - fc) + v10 * fc) * (1.0 - fr) + (v01 * (1.0 - fc) + v11 * fc) * fr

        # Align NAC vertical datum to SLDEM2015 and feather-blend at the valid-mask border.
        offset = float(np.median(base_h[valid] - nac_h[valid]))
        nac_aligned = np.where(valid, nac_h + offset, base_h)
        w = valid.astype(np.float64)
        for _ in range(18):
            p = np.pad(w, 1, mode="edge")
            w = (
                p[:-2, :-2] + p[:-2, 1:-1] + p[:-2, 2:]
                + p[1:-1, :-2] + p[1:-1, 1:-1] + p[1:-1, 2:]
                + p[2:, :-2] + p[2:, 1:-1] + p[2:, 2:]
            ) / 9.0
            w = np.where(valid, w, 0.0)
        blended = base_h * (1.0 - w) + nac_aligned * w
        res_m = max(1, int(round(abs(ds.res[0]))))
        return blended, f"NAC_DTM_{name}.TIF", res_m


def compute_horizon_map(
    near_h: np.ndarray, near_ext: float,
    mid_h: np.ndarray, mid_ext: float,
    grid_n: int = 128, n_az: int = 16,
) -> np.ndarray:
    """Compute horizon elevation angle (deg, quantized to uint8 in [-5..+45 deg]) for 16 azimuths.
    Marches over near_h (4 km) and mid_h (40 km) including lunar curvature drop d^2 / (2R).
    """
    n_near = near_h.shape[0]
    n_mid = mid_h.shape[0]
    half_g = near_ext * 0.5
    e0 = np.linspace(-half_g, half_g, grid_n, dtype=np.float64)
    n0 = np.linspace(half_g, -half_g, grid_n, dtype=np.float64)
    ee, nn = np.meshgrid(e0, n0)  # (grid_n, grid_n)

    def sample_elev(e: np.ndarray, n: np.ndarray) -> np.ndarray:
        in_near = (np.abs(e) <= near_ext * 0.499) & (np.abs(n) <= near_ext * 0.499)
        c_n = np.clip((e + near_ext * 0.5) / near_ext * (n_near - 1), 0, n_near - 1.001)
        r_n = np.clip((near_ext * 0.5 - n) / near_ext * (n_near - 1), 0, n_near - 1.001)
        cn0, rn0 = np.floor(c_n).astype(np.int32), np.floor(r_n).astype(np.int32)
        h_n = near_h[rn0, cn0]

        c_m = np.clip((e + mid_ext * 0.5) / mid_ext * (n_mid - 1), 0, n_mid - 1.001)
        r_m = np.clip((mid_ext * 0.5 - n) / mid_ext * (n_mid - 1), 0, n_mid - 1.001)
        cm0, rm0 = np.floor(c_m).astype(np.int32), np.floor(r_m).astype(np.int32)
        h_m = mid_h[rm0, cm0]
        return np.where(in_near, h_n, h_m)

    # Smooth local origin height over ~30 m so 5 m micro-pits don't create 31 m shadow blotches.
    p_near = np.pad(near_h, 2, mode="edge")
    near_smooth = (
        p_near[0:-4, 0:-4] + p_near[0:-4, 2:-2] + p_near[0:-4, 4:]
        + p_near[2:-2, 0:-4] + p_near[2:-2, 2:-2] + p_near[2:-2, 4:]
        + p_near[4:, 0:-4] + p_near[4:, 2:-2] + p_near[4:, 4:]
    ) / 9.0
    h0 = near_smooth[
        np.clip(np.floor((near_ext * 0.5 - nn) / near_ext * (n_near - 1)).astype(np.int32), 0, n_near - 1),
        np.clip(np.floor((ee + near_ext * 0.5) / near_ext * (n_near - 1)).astype(np.int32), 0, n_near - 1),
    ]
    # March only macro/distant terrain (180 m .. 18 km); near-field <120 m is handled by the 4K shadow map.
    dists = 180.0 * (1.15 ** np.arange(34))
    out = np.zeros((grid_n, grid_n, n_az), dtype=np.uint8)

    for a in range(n_az):
        az = math.radians(a * (360.0 / n_az))
        de, dn = math.sin(az), math.cos(az)
        max_ang = np.full((grid_n, grid_n), -5.0, dtype=np.float64)
        for d in dists:
            pe = ee + de * d
            pn = nn + dn * d
            in_bounds = (np.abs(pe) <= mid_ext * 0.495) & (np.abs(pn) <= mid_ext * 0.495)
            if not np.any(in_bounds):
                break
            hs = sample_elev(pe, pn) - (d * d) / (2.0 * MOON_R_M)
            ang = np.degrees(np.arctan2(hs - h0, d))
            max_ang = np.where(in_bounds & (ang > max_ang), ang, max_ang)
        # Quantize [-5..+45 deg] -> [0..255]
        q = np.clip(np.round((max_ang + 5.0) / 50.0 * 255.0), 0, 255).astype(np.uint8)
        out[:, :, a] = q
    return out


def main() -> None:
    sites = json.loads(SITES_JSON.read_text(encoding="utf-8"))
    for site in sites:
        sid = site["id"]
        if sid in SKIP_SITES:
            print(f"skip {sid} (already has 5 m NAC/Site04 DTM)")
            continue
        lat0, lon0 = float(site["latDeg"]), float(site["lonDeg"])
        out_dir = OUT_ROOT / sid
        out_dir.mkdir(parents=True, exist_ok=True)

        # Near (4 km, 801x801 = 5 m for NAC DTMs or 401x401 = 10 m) and Mid (40 km, 401x401, 100 m)
        near_n = 801 if sid in NAC_DTM_SITES else 401
        n_lat, n_lon = make_grid(lat0, lon0, 4000.0, near_n)
        m_lat, m_lon = make_grid(lat0, lon0, 40000.0, 401)

        n_h, src_name, native_m = sample_dem(n_lat, n_lon, lat0)
        if sid in NAC_DTM_SITES:
            n_h, src_name, native_m = sample_nac_dtm(NAC_DTM_SITES[sid], n_lat, n_lon, n_h)
        m_h, _, _ = sample_dem(m_lat, m_lon, lat0)
        centre_m = float(n_h[near_n // 2, near_n // 2])

        n_rel = (n_h - centre_m).astype("<f4")
        m_rel = (m_h - centre_m).astype("<f4")
        n_rel.tofile(out_dir / "near.f32")
        m_rel.tofile(out_dir / "mid.f32")

        h_map = compute_horizon_map(n_rel, 4000.0, m_rel, 40000.0, grid_n=128, n_az=16)
        h_map.tofile(out_dir / "horizon.bin")

        # 512x512 real 100 m/px LROC WAC orthophoto over the 40 km mid tile
        w_lat, w_lon = make_grid(lat0, lon0, 40000.0, 512)
        rgb = sample_wac(w_lat, w_lon, lat0, lon0)
        Image.fromarray(rgb).save(out_dir / "wac-40km.jpg", quality=92)

        meta = {
            "siteId": sid,
            "latDeg": lat0,
            "lonDeg": lon0,
            "sourceDem": src_name,
            "nativeResolutionM": native_m,
            "centerElevationM": centre_m,
            "near": {"width": near_n, "height": near_n, "extentM": 4000},
            "mid": {"width": 401, "height": 401, "extentM": 40000},
            "horizon": {"file": "horizon.bin", "size": 128, "extentM": 4000, "sectors": 16},
            "wacColor": "wac-40km.jpg",
        }
        (out_dir / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
        print(f"ok   {sid:18s} | {src_name:42s} | {native_m:2d} m/px | center {centre_m:8.1f} m")


if __name__ == "__main__":
    main()
