"""Lunar coordinate helpers matching packages/contracts CONVENTIONS.md."""
from __future__ import annotations

import math

MOON_RADIUS_KM = 1737.4


def lat_lon_to_moon_fixed(lat_deg: float, lon_deg: float, height_m: float = 0.0) -> tuple[float, float, float]:
    """Selenographic lat/lon (east-positive, MOON_ME) -> Moon-fixed cartesian km."""
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    r = MOON_RADIUS_KM + height_m / 1000.0
    return (
        r * math.cos(lat) * math.cos(lon),
        r * math.cos(lat) * math.sin(lon),
        r * math.sin(lat),
    )


def moon_fixed_to_enu(
    dx: float, dy: float, dz: float, lat_deg: float, lon_deg: float
) -> tuple[float, float, float]:
    """Moon-fixed delta (km) at a site -> local East-North-Up (same units)."""
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    sin_lat, cos_lat = math.sin(lat), math.cos(lat)
    sin_lon, cos_lon = math.sin(lon), math.cos(lon)
    east = -sin_lon * dx + cos_lon * dy
    north = -sin_lat * cos_lon * dx - sin_lat * sin_lon * dy + cos_lat * dz
    up = cos_lat * cos_lon * dx + cos_lat * sin_lon * dy + sin_lat * dz
    return east, north, up


def enu_to_az_el(east: float, north: float, up: float) -> tuple[float, float, float]:
    """ENU vector -> (azDeg clockwise from north, elDeg, range)."""
    range_ = math.sqrt(east * east + north * north + up * up)
    if range_ == 0.0:
        return 0.0, 0.0, 0.0
    el = math.degrees(math.asin(max(-1.0, min(1.0, up / range_))))
    az = math.degrees(math.atan2(east, north)) % 360.0
    return az, el, range_


def south_polar_stereo_m(lat_deg: float, lon_deg: float, radius_m: float = MOON_RADIUS_KM * 1000.0) -> tuple[float, float]:
    """Lat/lon -> south polar stereographic metres (true scale at the pole).

    LOLA polar GDR: +X toward 90°E, +Y toward 0°E.
    """
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    # ρ = 2 R tan(π/4 + φ/2); for south φ is negative so ρ grows away from the pole
    rho = 2.0 * radius_m * math.tan(math.pi / 4.0 + lat / 2.0)
    x = rho * math.sin(lon)
    y = rho * math.cos(lon)
    return x, y
