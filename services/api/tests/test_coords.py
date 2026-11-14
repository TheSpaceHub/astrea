"""Coordinate helpers."""
import math

from app.core.coords import (
    MOON_RADIUS_KM,
    enu_to_az_el,
    lat_lon_to_moon_fixed,
    moon_fixed_to_enu,
    south_polar_stereo_m,
)


def test_equator_point_on_sphere():
    x, y, z = lat_lon_to_moon_fixed(0.0, 0.0, 0.0)
    assert abs(x - MOON_RADIUS_KM) < 1e-9
    assert abs(y) < 1e-9
    assert abs(z) < 1e-9


def test_local_zenith_is_up():
    lat, lon = -89.0, 45.0
    obs = lat_lon_to_moon_fixed(lat, lon, 0.0)
    # A point further along the radius should be straight up
    farther = tuple(c * 1.01 for c in obs)
    dx = farther[0] - obs[0]
    dy = farther[1] - obs[1]
    dz = farther[2] - obs[2]
    e, n, u = moon_fixed_to_enu(dx, dy, dz, lat, lon)
    az, el, _ = enu_to_az_el(e, n, u)
    assert el > 89.0
    assert abs(e) < 1e-6 * abs(u)
    assert abs(n) < 1e-6 * abs(u)


def test_south_pole_stereo_at_pole():
    x, y = south_polar_stereo_m(-90.0, 0.0)
    assert abs(x) < 1e-6
    assert abs(y) < 1e-6
