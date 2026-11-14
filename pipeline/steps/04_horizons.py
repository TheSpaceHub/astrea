"""Step 04: terrain skylines from LOLA polar DEMs.

Writes `out/horizons/<site-id>.json` with {site, azDeg[], elDeg[], source, ...}.

    python steps/04_horizons.py                 # real LOLA under raw/dem/lola_polar/
    python steps/04_horizons.py --demo          # synthetic only (tagged source=demo)
    python steps/04_horizons.py --copy-api      # also → services/api/data/horizons/

Raycast is in Moon-fixed cartesian space (ENU at the site), with bilinear DEM
sampling when rasterio provides a georeferenced grid.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np

PIPELINE = Path(__file__).resolve().parents[1]
RAW = PIPELINE / "raw"
OUT = PIPELINE / "out" / "horizons"
CATALOG = PIPELINE.parents[0] / "packages" / "catalog" / "src" / "sites.json"
API_DATA = PIPELINE.parents[0] / "services" / "api" / "data" / "horizons"
API_DEMO = API_DATA / "demo"

MOON_RADIUS_M = 1_737_400.0

DEM_CANDIDATES = [
    ("dem/lola_polar/LDEM_875S_5M.LBL", -87.5, 5.0),
    ("dem/lola_polar/LDEM_85S_10M.LBL", -85.0, 10.0),
    ("dem/lola_polar/LDEM_80S_20M.LBL", -80.0, 20.0),
    ("dem/lola_polar/LDEM_60S_60M.LBL", -60.0, 60.0),
]


def south_polar_stereo_m(lat_deg: float, lon_deg: float) -> tuple[float, float]:
    """LOLA polar GDR: +X toward 90°E, +Y toward 0°E."""
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    rho = 2.0 * MOON_RADIUS_M * math.tan(math.pi / 4.0 + lat / 2.0)
    return rho * math.sin(lon), rho * math.cos(lon)


def stereo_to_lat_lon(x_m: float, y_m: float) -> tuple[float, float]:
    rho = math.hypot(x_m, y_m)
    if rho < 1e-6:
        return -90.0, 0.0
    lat = 2.0 * math.atan(rho / (2.0 * MOON_RADIUS_M)) - math.pi / 2.0
    lon = math.atan2(x_m, y_m)
    return math.degrees(lat), math.degrees(lon)


def lat_lon_height_to_xyz(lat_deg: float, lon_deg: float, height_m: float) -> np.ndarray:
    lat, lon = math.radians(lat_deg), math.radians(lon_deg)
    r = MOON_RADIUS_M + height_m
    return np.array(
        [r * math.cos(lat) * math.cos(lon), r * math.cos(lat) * math.sin(lon), r * math.sin(lat)],
        dtype=float,
    )


def enu_basis(lat_deg: float, lon_deg: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    lat, lon = math.radians(lat_deg), math.radians(lon_deg)
    sin_lat, cos_lat = math.sin(lat), math.cos(lat)
    sin_lon, cos_lon = math.sin(lon), math.cos(lon)
    east = np.array([-sin_lon, cos_lon, 0.0])
    north = np.array([-sin_lat * cos_lon, -sin_lat * sin_lon, cos_lat])
    up = np.array([cos_lat * cos_lon, cos_lat * sin_lon, sin_lat])
    return east, north, up


class DemSampler:
    resolution_m: float = 100.0

    def sample(self, x_m: float, y_m: float) -> float | None:
        raise NotImplementedError

    def covers_lat(self, lat_deg: float) -> bool:
        raise NotImplementedError


class RasterDem(DemSampler):
    def __init__(self, lbl_path: Path, min_lat_deg: float, resolution_m: float):
        import rasterio

        self.min_lat_deg = min_lat_deg
        self.resolution_m = resolution_m
        self._ds = rasterio.open(lbl_path)
        self._scale = 0.5
        nodata = self._ds.nodata
        self._nodata = float(nodata) if nodata is not None else -32768.0

    def covers_lat(self, lat_deg: float) -> bool:
        return lat_deg <= self.min_lat_deg + 1e-6

    def sample(self, x_m: float, y_m: float) -> float | None:
        """Bilinear sample in pixel space when possible; else nearest."""
        ds = self._ds
        try:
            # Fractional row/col via affine inverse
            inv = ~ds.transform
            col_f, row_f = inv * (x_m, y_m)
        except Exception:
            row, col = ds.index(x_m, y_m)
            col_f, row_f = float(col), float(row)

        if row_f < 0 or col_f < 0 or row_f >= ds.height - 1 or col_f >= ds.width - 1:
            return None

        r0, c0 = int(math.floor(row_f)), int(math.floor(col_f))
        dr, dc = row_f - r0, col_f - c0
        window = ((r0, r0 + 2), (c0, c0 + 2))
        patch = ds.read(1, window=window).astype(float)
        if patch.shape != (2, 2):
            return None
        if np.any(patch == self._nodata) or np.any(np.isnan(patch)):
            # fall back to nearest valid corner
            for v in (patch[0, 0], patch[0, 1], patch[1, 0], patch[1, 1]):
                if v != self._nodata and not math.isnan(v):
                    return float(v) * self._scale
            return None
        v = (
            patch[0, 0] * (1 - dr) * (1 - dc)
            + patch[0, 1] * (1 - dr) * dc
            + patch[1, 0] * dr * (1 - dc)
            + patch[1, 1] * dr * dc
        )
        return float(v) * self._scale


class SyntheticCraterDem(DemSampler):
    """Shackleton-like bowl for --demo only (tagged source=demo, not science)."""

    def __init__(self):
        self.resolution_m = 50.0
        self.rim_rho = 20_000.0
        self.floor_depth = 4_000.0
        self.rim_height = 200.0

    def covers_lat(self, lat_deg: float) -> bool:
        return lat_deg <= -80.0

    def sample(self, x_m: float, y_m: float) -> float | None:
        rho = math.hypot(x_m, y_m)
        if rho > 350_000:
            return None
        if rho <= self.rim_rho:
            t = rho / self.rim_rho
            return -self.floor_depth * (1.0 - t * t) + self.rim_height * t
        return self.rim_height + 80.0 * math.sin(rho / 3000.0) * math.cos(x_m / 5000.0)


def open_best_dem(lat_deg: float, demo: bool) -> DemSampler | None:
    if demo:
        return SyntheticCraterDem()
    for rel, min_lat, res in DEM_CANDIDATES:
        path = RAW / rel
        if path.is_file() and lat_deg <= min_lat + 1e-6:
            try:
                return RasterDem(path, min_lat, res)
            except Exception as exc:  # noqa: BLE001
                print(f"  warn: could not open {path}: {exc}", file=sys.stderr)
    return None


def skyline_at_site(
    dem: DemSampler,
    lat_deg: float,
    lon_deg: float,
    az_step_deg: float,
    range_km: float,
    eye_height_m: float,
) -> dict:
    x0, y0 = south_polar_stereo_m(lat_deg, lon_deg)
    h0 = dem.sample(x0, y0)
    if h0 is None:
        raise ValueError(f"no DEM sample at lat={lat_deg}, lon={lon_deg}")

    eye_xyz = lat_lon_height_to_xyz(lat_deg, lon_deg, h0 + eye_height_m)
    east, north, up = enu_basis(lat_deg, lon_deg)

    step_m = float(np.clip(getattr(dem, "resolution_m", 100.0), 25.0, 200.0))
    max_m = range_km * 1000.0
    azs: list[float] = []
    els: list[float] = []
    n_az = int(round(360.0 / az_step_deg))

    for i in range(n_az):
        az = (i * az_step_deg) % 360.0
        az_r = math.radians(az)
        # Unit direction in Moon-fixed: horizontal bearing in ENU
        dir_xyz = math.sin(az_r) * east + math.cos(az_r) * north
        max_el = -90.0
        d = step_m
        while d <= max_m:
            # Step along the local horizontal, then snap sample to DEM via stereo
            probe = eye_xyz + dir_xyz * d
            # Convert probe direction from center to lat/lon for DEM lookup
            r = np.linalg.norm(probe)
            if r < 1.0:
                d += step_m
                continue
            lat_p = math.degrees(math.asin(max(-1.0, min(1.0, probe[2] / r))))
            lon_p = math.degrees(math.atan2(probe[1], probe[0]))
            xs, ys = south_polar_stereo_m(lat_p, lon_p)
            ht = dem.sample(xs, ys)
            if ht is not None:
                target = lat_lon_height_to_xyz(lat_p, lon_p, ht)
                los = target - eye_xyz
                horiz = np.dot(los, east) ** 2 + np.dot(los, north) ** 2
                elev = math.degrees(math.atan2(np.dot(los, up), math.sqrt(max(horiz, 0.0))))
                if elev > max_el:
                    max_el = elev
            d += step_m
        azs.append(round(az, 3))
        els.append(round(max_el, 3))

    return {
        "site": {"latDeg": lat_deg, "lonDeg": lon_deg},
        "observerHeightM": round(h0, 2),
        "eyeHeightM": eye_height_m,
        "rangeKm": range_km,
        "azDeg": azs,
        "elDeg": els,
    }


def load_sites() -> list[dict]:
    return json.loads(CATALOG.read_text(encoding="utf-8"))


def write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(f"  wrote {path}")


def build_coarse_grid(dem: DemSampler, az_step: float, range_km: float, spacing_m: float) -> dict:
    half = 200_000.0
    xs = np.arange(-half, half + 1, spacing_m)
    cells = []
    for x in xs:
        for y in xs:
            lat, lon = stereo_to_lat_lon(float(x), float(y))
            if not dem.covers_lat(lat) or dem.sample(float(x), float(y)) is None:
                continue
            try:
                sky = skyline_at_site(dem, lat, lon, az_step, range_km, eye_height_m=2.0)
            except ValueError:
                continue
            cells.append(
                {
                    "xM": float(x),
                    "yM": float(y),
                    "latDeg": round(lat, 4),
                    "lonDeg": round(lon, 4),
                    "elDeg": sky["elDeg"],
                }
            )
    return {
        "projection": "SOUTH_POLAR_STEREO",
        "azDeg": [round(i * az_step, 3) for i in range(int(round(360.0 / az_step)))],
        "spacingM": spacing_m,
        "cells": cells,
    }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--demo", action="store_true", help="synthetic crater (source=demo), not for science")
    p.add_argument("--az-step", type=float, default=1.0)
    p.add_argument("--range-km", type=float, default=50.0)
    p.add_argument("--eye-m", type=float, default=2.0)
    p.add_argument("--grid", action="store_true")
    p.add_argument("--grid-spacing-km", type=float, default=50.0)
    p.add_argument("--copy-api", action="store_true")
    p.add_argument("--site", action="append", default=[])
    args = p.parse_args()

    sites = load_sites()
    if args.site:
        sites = [s for s in sites if s["id"] in args.site]
        missing = set(args.site) - {s["id"] for s in sites}
        if missing:
            raise SystemExit(f"unknown site id(s): {', '.join(sorted(missing))}")

    source = "demo" if args.demo else "lola"
    OUT.mkdir(parents=True, exist_ok=True)
    written = 0
    for site in sites:
        lat, lon = float(site["latDeg"]), float(site["lonDeg"])
        dem = open_best_dem(lat, demo=args.demo)
        if dem is None or not dem.covers_lat(lat):
            print(f"  skip {site['id']}: no DEM coverage")
            continue
        print(f"  skyline {site['id']} ({lat}, {lon}) [{source}] ...")
        data = skyline_at_site(dem, lat, lon, args.az_step, args.range_km, args.eye_m)
        data["id"] = site["id"]
        data["name"] = site.get("name")
        data["source"] = source
        write_json(OUT / f"{site['id']}.json", data)
        if args.copy_api:
            dest_dir = API_DEMO if args.demo else API_DATA
            write_json(dest_dir / f"{site['id']}.json", data)
        written += 1

    if args.grid:
        dem = open_best_dem(-89.0, demo=args.demo)
        if dem is None:
            print("  skip grid: no DEM")
        else:
            print("  coarse grid ...")
            grid = build_coarse_grid(
                dem, max(args.az_step, 5.0), min(args.range_km, 30.0), args.grid_spacing_km * 1000.0
            )
            grid["source"] = source
            write_json(OUT / "_grid.json", grid)

    if written == 0:
        raise SystemExit(
            "no skylines written. Download DEMs with "
            "`python steps/01_download.py dem_south_pole` or pass --demo."
        )
    print(f"done ({written} sites, source={source})")


if __name__ == "__main__":
    main()
