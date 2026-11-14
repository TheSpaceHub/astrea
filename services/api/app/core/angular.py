"""Angular sizes and limb-aware visibility against a terrain skyline."""
from __future__ import annotations

import math

from ..models import Horizon
from .terrain import skyline_el_at_az

# IAU / Horizons conventional radii
SUN_RADIUS_KM = 695_700.0
EARTH_RADIUS_KM = 6378.137


def semi_diameter_deg(radius_km: float, range_km: float) -> float:
    if range_km <= radius_km:
        return 90.0
    return math.degrees(math.asin(min(1.0, radius_km / range_km)))


def is_body_visible(
    el_deg: float,
    az_deg: float,
    range_km: float,
    body: str,
    horizon: Horizon | None,
    use_terrain: bool,
) -> bool:
    """True if any part of the apparent disk is above the horizon/skyline.

    Convention (CONVENTIONS.md): the upper limb clears the terrain skyline at
    that azimuth (or the ideal horizontal when terrain is off / missing).
    """
    radius = SUN_RADIUS_KM if body == "sun" else EARTH_RADIUS_KM
    semi = semi_diameter_deg(radius, range_km)
    limb_el = el_deg + semi
    if not use_terrain or horizon is None:
        return limb_el > 0.0
    return limb_el > skyline_el_at_az(horizon, az_deg)
