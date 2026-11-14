"""Lunar DEM height sampling — ready for real LOLA polar products.

Looks under (in order):
  LUNAR_DEM_DIR
  pipeline/raw/dem/lola_polar/
  services/api/data/dem/   (optional published subset)

Expects PDS .LBL/.IMG pairs (open the .LBL with rasterio/GDAL). Heights are metres
above the 1737.4 km sphere (LOLA polar: DN * 0.5). Until a DEM is present this
module returns None and callers stay on the reference sphere.
"""
from __future__ import annotations

import math
import os
from functools import lru_cache
from pathlib import Path

from .coords import MOON_RADIUS_KM, south_polar_stereo_m
from .paths import API_ROOT, repo_root

# Nested south-pole products: prefer finest that covers the latitude.
DEM_CANDIDATES = [
    ("LDEM_875S_5M.LBL", -87.5, 5.0),
    ("LDEM_85S_10M.LBL", -85.0, 10.0),
    ("LDEM_80S_20M.LBL", -80.0, 20.0),
    ("LDEM_60S_60M.LBL", -60.0, 60.0),
]


def dem_dirs() -> list[Path]:
    dirs: list[Path] = []
    env = os.environ.get("LUNAR_DEM_DIR")
    if env:
        dirs.append(Path(env))
    repo = repo_root()
    if repo is not None:
        dirs.append(repo / "pipeline" / "raw" / "dem" / "lola_polar")
    dirs.append(API_ROOT / "data" / "dem")
    return dirs


@lru_cache(maxsize=4)
def _open_dem(lbl_path: str):
    import rasterio

    return rasterio.open(lbl_path)


def _find_lbl(lat_deg: float) -> tuple[Path, float] | None:
    for directory in dem_dirs():
        if not directory.is_dir():
            continue
        for name, min_lat, res in DEM_CANDIDATES:
            if lat_deg > min_lat + 1e-6:
                continue
            path = directory / name
            if path.is_file():
                return path, res
    return None


def sample_height_m(lat_deg: float, lon_deg: float) -> float | None:
    """Height above the 1737.4 km sphere at a selenographic site, or None if no DEM."""
    found = _find_lbl(lat_deg)
    if found is None:
        return None
    lbl, _res = found
    try:
        ds = _open_dem(str(lbl.resolve()))
    except Exception:
        return None

    x_m, y_m = south_polar_stereo_m(lat_deg, lon_deg, MOON_RADIUS_KM * 1000.0)
    # Prefer dataset CRS if georeferenced; else assume our stereo metres match LOLA.
    try:
        row, col = ds.index(x_m, y_m)
    except Exception:
        return None
    if row < 0 or col < 0 or row >= ds.height or col >= ds.width:
        return None
    val = float(ds.read(1, window=((row, row + 1), (col, col + 1)))[0, 0])
    nodata = ds.nodata
    if nodata is not None and val == float(nodata):
        return None
    if math.isnan(val):
        return None
    # LOLA polar int16: metres = DN * 0.5. Float DEMs (unlikely here) pass through.
    dtype = str(ds.dtypes[0])
    if "int" in dtype:
        return val * 0.5
    # SLDEM-style kilometres → metres
    if abs(val) < 50:
        return val * 1000.0
    return val


def observer_elevation_m(lat_deg: float, lon_deg: float, antenna_height_m: float = 0.0) -> float:
    """Antenna height above the reference sphere = DEM height (or 0) + antenna."""
    dem_h = sample_height_m(lat_deg, lon_deg)
    base = 0.0 if dem_h is None else dem_h
    return base + antenna_height_m
