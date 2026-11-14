"""Step 04: terrain skylines from LOLA polar DEMs.

Writes `out/horizons/<site-id>.json` with {site, azDeg[], elDeg[]} for each catalog
site covered by an available DEM, plus an optional coarse grid `_grid.json`.

    python steps/04_horizons.py              # real DEM under raw/dem/lola_polar/
    python steps/04_horizons.py --demo       # synthetic crater DEM (no download)
    python steps/04_horizons.py --az-step 2 --range-km 40

See pipeline/README.md. Units: heights metres above the 1737.4 km sphere.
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

MOON_RADIUS_M = 1_737_400.0

# Prefer highest resolution that covers the site (nested south-pole products).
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


def local_east_north_stereo(x_m: float, y_m: float) -> tuple[tuple[float, float], tuple[float, float]]:
    """Unit east / north in south-polar-stereo metres at (x, y)."""
    rho = math.hypot(x_m, y_m)
    if rho < 1.0:
        # At the pole: north along lon 0 = +Y; east along lon 90 = +X.
        return (1.0, 0.0), (0.0, 1.0)
    # North = toward equator = away from pole = outward radial
    north = (x_m / rho, y_m / rho)
    east = (-north[1], north[0])  # 90° CCW from north in map plane
    return east, north

class DemSampler:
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
        # LOLA polar: int16 DN, height_m = DN * 0.5 (ignore GDAL radius offset).
        self._scale = 0.5
        nodata = self._ds.nodata
        self._nodata = float(nodata) if nodata is not None else -32768.0

    def covers_lat(self, lat_deg: float) -> bool:
        return lat_deg <= self.min_lat_deg + 1e-6

    def sample(self, x_m: float, y_m: float) -> float | None:
        row, col = self._ds.index(x_m, y_m)
        if row < 0 or col < 0 or row >= self._ds.height or col >= self._ds.width:
            return None
        val = float(self._ds.read(1, window=((row, row + 1), (col, col + 1)))[0, 0])
        if val == self._nodata or math.isnan(val):
            return None
        return val * self._scale


class SyntheticCraterDem(DemSampler):
    """Shackleton-like bowl near the south pole for --demo without LOLA downloads."""

    def __init__(self):
        self.resolution_m = 50.0
        # Rim roughly 20 km from pole, floor ~4 km deep relative to rim.
        self.rim_rho = 20_000.0
        self.floor_depth = 4_000.0
        self.rim_height = 200.0

    def covers_lat(self, lat_deg: float) -> bool:
        return lat_deg <= -80.0

    def sample(self, x_m: float, y_m: float) -> float | None:
        rho = math.hypot(x_m, y_m)
        # ~80°S is ~300 km from the pole in this projection
        if rho > 350_000:
            return None
        if rho <= self.rim_rho:
            # Smooth bowl: deep floor at centre, rim_height at rim
            t = rho / self.rim_rho
            return -self.floor_depth * (1.0 - t * t) + self.rim_height * t
        # Outside: gentle undulation
        return self.rim_height + 80.0 * math.sin(rho / 3000.0) * math.cos(x_m / 5000.0)


def open_best_dem(lat_deg: float, demo: bool) -> DemSampler | None:
    if demo:
        return SyntheticCraterDem()
    for rel, min_lat, res in DEM_CANDIDATES:
        path = RAW / rel
        if path.is_file() and lat_deg <= min_lat + 1e-6:
            try:
                return RasterDem(path, min_lat, res)
            except Exception as exc:  # noqa: BLE001 — report and try coarser DEM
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
    eye = h0 + eye_height_m
    east, north = local_east_north_stereo(x0, y0)

    # Step along ground roughly at DEM resolution (min 50 m, max 250 m).
    step_m = float(np.clip(dem.resolution_m, 50.0, 250.0))
    max_m = range_km * 1000.0
    azs: list[float] = []
    els: list[float] = []

    n_az = int(round(360.0 / az_step_deg))
    for i in range(n_az):
        az = (i * az_step_deg) % 360.0
        az_r = math.radians(az)
        # Map bearing: 0 = north, 90 = east
        dx = math.sin(az_r) * east[0] + math.cos(az_r) * north[0]
        dy = math.sin(az_r) * east[1] + math.cos(az_r) * north[1]
        max_el = -90.0
        d = step_m
        while d <= max_m:
            xs, ys = x0 + dx * d, y0 + dy * d
            ht = dem.sample(xs, ys)
            if ht is not None:
                # Curvature drop on a sphere: d^2 / (2R)
                drop = (d * d) / (2.0 * MOON_RADIUS_M)
                el = math.degrees(math.atan2(ht - eye - drop, d))
                if el > max_el:
                    max_el = el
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
    """Sparse skyline grid over the DEM footprint near the pole (for map tooling)."""
    # Cover ~80S: rho at 80S ≈ 2 R tan(π/4 - 40°) ≈ 0.364 R ≈ 630 km
    half = 200_000.0
    xs = np.arange(-half, half + 1, spacing_m)
    cells = []
    for x in xs:
        for y in xs:
            lat, lon = stereo_to_lat_lon(float(x), float(y))
            if not dem.covers_lat(lat):
                continue
            if dem.sample(float(x), float(y)) is None:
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
    p.add_argument("--demo", action="store_true", help="synthetic crater DEM (no LOLA download)")
    p.add_argument("--az-step", type=float, default=1.0, help="azimuth bin size in degrees")
    p.add_argument("--range-km", type=float, default=50.0, help="ray length km")
    p.add_argument("--eye-m", type=float, default=2.0, help="eye height above terrain")
    p.add_argument("--grid", action="store_true", help="also write coarse _grid.json")
    p.add_argument("--grid-spacing-km", type=float, default=50.0)
    p.add_argument("--copy-api", action="store_true", help="copy site skylines to services/api/data/horizons")
    p.add_argument("--site", action="append", default=[], help="only these catalog ids")
    args = p.parse_args()

    sites = load_sites()
    if args.site:
        sites = [s for s in sites if s["id"] in args.site]
        missing = set(args.site) - {s["id"] for s in sites}
        if missing:
            raise SystemExit(f"unknown site id(s): {', '.join(sorted(missing))}")

    OUT.mkdir(parents=True, exist_ok=True)
    written = 0
    for site in sites:
        lat, lon = float(site["latDeg"]), float(site["lonDeg"])
        dem = open_best_dem(lat, demo=args.demo)
        if dem is None or not dem.covers_lat(lat):
            print(f"  skip {site['id']}: no DEM coverage")
            continue
        print(f"  skyline {site['id']} ({lat}, {lon}) ...")
        data = skyline_at_site(dem, lat, lon, args.az_step, args.range_km, args.eye_m)
        data["id"] = site["id"]
        data["name"] = site.get("name")
        write_json(OUT / f"{site['id']}.json", data)
        if args.copy_api:
            write_json(API_DATA / f"{site['id']}.json", data)
        written += 1

    if args.grid:
        dem = open_best_dem(-89.0, demo=args.demo)
        if dem is None:
            print("  skip grid: no DEM")
        else:
            print("  coarse grid ...")
            grid = build_coarse_grid(dem, max(args.az_step, 5.0), min(args.range_km, 30.0), args.grid_spacing_km * 1000.0)
            write_json(OUT / "_grid.json", grid)

    if written == 0:
        raise SystemExit(
            "no skylines written. Download DEMs with "
            "`python steps/01_download.py dem_south_pole` or pass --demo."
        )
    print(f"done ({written} sites)")


if __name__ == "__main__":
    main()
