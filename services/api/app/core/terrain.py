"""Load precomputed terrain skylines (pipeline step 04) and test visibility."""
from __future__ import annotations

import json
import math
import os
from functools import lru_cache
from pathlib import Path

from ..models import Horizon

API_ROOT = Path(__file__).resolve().parents[2]
REPO_ROOT = API_ROOT.parents[1]


def horizons_dirs() -> list[Path]:
    dirs: list[Path] = []
    env = os.environ.get("LUNAR_HORIZONS_DIR")
    if env:
        dirs.append(Path(env))
    dirs.append(REPO_ROOT / "pipeline" / "out" / "horizons")
    dirs.append(API_ROOT / "data" / "horizons")
    return dirs


def _nearest_site_file(lat_deg: float, lon_deg: float) -> Path | None:
    """Pick a skyline JSON whose site matches lat/lon within a small tolerance, else nearest."""
    best: tuple[float, Path] | None = None
    for d in horizons_dirs():
        if not d.is_dir():
            continue
        for path in d.glob("*.json"):
            if path.name.startswith("_"):
                continue
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            site = data.get("site") or {}
            if "latDeg" not in site or "lonDeg" not in site:
                continue
            dlat = float(site["latDeg"]) - lat_deg
            dlon = float(site["lonDeg"]) - lon_deg
            # crude degree distance; fine for matching catalog sites
            dist = math.hypot(dlat, dlon * max(0.01, math.cos(math.radians(lat_deg))))
            if best is None or dist < best[0]:
                best = (dist, path)
    if best is None or best[0] > 0.05:
        return None
    return best[1]


@lru_cache(maxsize=32)
def _load_horizon_file(path_str: str) -> Horizon:
    data = json.loads(Path(path_str).read_text(encoding="utf-8"))
    return Horizon(azDeg=list(data["azDeg"]), elDeg=list(data["elDeg"]))


def load_horizon(lat_deg: float, lon_deg: float) -> Horizon | None:
    path = _nearest_site_file(lat_deg, lon_deg)
    if path is None:
        return None
    return _load_horizon_file(str(path.resolve()))


def skyline_el_at_az(horizon: Horizon, az_deg: float) -> float:
    """Linear interpolate terrain elevation (deg) at azimuth."""
    azs = horizon.azDeg
    els = horizon.elDeg
    n = len(azs)
    if n == 0:
        return 0.0
    if n == 1:
        return els[0]
    az = az_deg % 360.0
    # Assume azDeg is sorted ascending over [0, 360)
    for i in range(n - 1):
        a0, a1 = azs[i], azs[i + 1]
        if a0 <= az <= a1:
            if a1 == a0:
                return els[i]
            t = (az - a0) / (a1 - a0)
            return els[i] + t * (els[i + 1] - els[i])
    # wrap between last and first (+360)
    a0, a1 = azs[-1], azs[0] + 360.0
    e0, e1 = els[-1], els[0]
    az_w = az if az >= a0 else az + 360.0
    t = (az_w - a0) / (a1 - a0) if a1 != a0 else 0.0
    return e0 + t * (e1 - e0)


def is_visible(el_deg: float, az_deg: float, horizon: Horizon | None, use_terrain: bool) -> bool:
    if not use_terrain or horizon is None:
        return el_deg > 0.0
    return el_deg > skyline_el_at_az(horizon, az_deg)
