"""Load precomputed terrain skylines (pipeline step 04) and interpolate them.

Real LOLA skylines live in:
  LUNAR_HORIZONS_DIR / pipeline/out/horizons / data/horizons
Demo/synthetic files must set `"source": "demo"` (or live under data/horizons/demo/).
They are ignored unless LUNAR_ALLOW_DEMO_HORIZONS=1: responses do not say which skyline was
used, so a synthetic one would be shown as real terrain (the demo Shackleton ridge skyline
makes one of the best-lit sites read 0% sunlit). Prefer `source: "lola"` over demo when both
exist.
"""
from __future__ import annotations

import json
import math
import os
from functools import lru_cache
from pathlib import Path

from ..models import Horizon
from .paths import API_ROOT, repo_root


def demo_horizons_allowed() -> bool:
    return os.environ.get("LUNAR_ALLOW_DEMO_HORIZONS") == "1"


def horizons_dirs() -> list[Path]:
    dirs: list[Path] = []
    env = os.environ.get("LUNAR_HORIZONS_DIR")
    if env:
        dirs.append(Path(env))
    repo = repo_root()
    if repo is not None:
        dirs.append(repo / "pipeline" / "out" / "horizons")
    dirs.append(API_ROOT / "data" / "horizons")
    if demo_horizons_allowed():
        dirs.append(API_ROOT / "data" / "horizons" / "demo")
    return dirs


def _source_rank(data: dict, path: Path) -> int:
    src = (data.get("source") or "").lower()
    if src in ("lola", "dem", "real"):
        return 0
    if "demo" in path.parts or src == "demo":
        return 2
    return 1


def _iter_horizon_files():
    for d in horizons_dirs():
        if not d.is_dir():
            continue
        for path in sorted(d.glob("*.json")):
            if path.name.startswith("_"):
                continue
            yield path


def _nearest_site_file(lat_deg: float, lon_deg: float) -> Path | None:
    """Nearest skyline JSON within ~0.05°, preferring real LOLA over demo."""
    best: tuple[tuple[int, float], Path] | None = None
    for path in _iter_horizon_files():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        site = data.get("site") or {}
        if "latDeg" not in site or "lonDeg" not in site:
            continue
        dlat = float(site["latDeg"]) - lat_deg
        dlon = float(site["lonDeg"]) - lon_deg
        dist = math.hypot(dlat, dlon * max(0.01, math.cos(math.radians(lat_deg))))
        if dist > 0.05:
            continue
        rank = _source_rank(data, path)
        if rank == 2 and not demo_horizons_allowed():
            continue
        key = (rank, dist)
        if best is None or key < best[0]:
            best = (key, path)
    return None if best is None else best[1]


@lru_cache(maxsize=64)
def _load_horizon_file(path_str: str) -> Horizon:
    data = json.loads(Path(path_str).read_text(encoding="utf-8"))
    return Horizon(azDeg=list(data["azDeg"]), elDeg=list(data["elDeg"]))


def load_horizon(lat_deg: float, lon_deg: float) -> Horizon | None:
    path = _nearest_site_file(lat_deg, lon_deg)
    if path is None:
        # Optional coarse grid (_grid.json) — nearest cell by stereo metres later;
        # for now site JSONs only. Grid support lands when LOLA pipeline publishes one.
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
    for i in range(n - 1):
        a0, a1 = azs[i], azs[i + 1]
        if a0 <= az <= a1:
            if a1 == a0:
                return els[i]
            t = (az - a0) / (a1 - a0)
            return els[i] + t * (els[i + 1] - els[i])
    a0, a1 = azs[-1], azs[0] + 360.0
    e0, e1 = els[-1], els[0]
    az_w = az if az >= a0 else az + 360.0
    t = (az_w - a0) / (a1 - a0) if a1 != a0 else 0.0
    return e0 + t * (e1 - e0)
