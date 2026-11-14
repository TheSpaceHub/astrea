"""Physics checks for app/core/targeting.py.

The checks are independent of how the solver works: re-integrating the translunar leg,
continuity between legs, staying above the surface, and landing on the requested point.
"""
import math
from datetime import datetime, timezone

import numpy as np
import pytest
from scipy.integrate import solve_ivp

from app.core import launch_windows as lw
from app.core import targeting as tg

KSC = (28.573, -80.649)
CASES = [
    ("shackleton_ridge", (-89.45, -137.0), datetime(2027, 7, 15, 6, tzinfo=timezone.utc)),
    ("apollo11", (0.674, 23.473), datetime(2027, 7, 15, 6, tzinfo=timezone.utc)),
    ("far_side", (45.0, 180.0), datetime(2027, 3, 1, tzinfo=timezone.utc)),
    ("change4_far_side_south", (-45.444, 177.588), datetime(2027, 3, 1, tzinfo=timezone.utc)),
]


@pytest.fixture(scope="module", params=CASES, ids=[c[0] for c in CASES])
def case(request):
    name, site, dep = request.param
    return site, tg.solve(KSC, site, dep)


def _leg(result, name):
    return next(leg for leg in result.legs if leg.name == name)


def test_perilune_and_lunar_orbit_plane_hit_the_targets(case):
    _, r = case
    assert r.perilune_alt_km == pytest.approx(100.0, abs=0.1)
    assert r.perilune_plane_error_deg < 0.2


def test_delta_v_and_flight_time_are_apollo_like(case):
    _, r = case
    assert 3.0 < np.linalg.norm(r.tli_dv) < 3.5
    assert 0.8 < r.loi_dv_kms < 1.1
    assert 1.8 < r.descent_dv_kms < 2.3
    assert 2.5 < (r.loi_t - r.tli_t).total_seconds() / 86400 < 3.5
    assert r.launch_t < r.tli_t < r.loi_t < r.pdi_t < r.landing_t


def test_launch_heading_is_inside_range_safety_and_tli_is_prograde(case):
    _, r = case
    lim = lw.Options()
    assert lim.azimuthMinDeg <= r.launch_azimuth_deg <= lim.azimuthMaxDeg
    parking = _leg(r, "parking_orbit")
    assert np.dot(r.tli_dv, parking.vel[-1]) / (np.linalg.norm(r.tli_dv) * np.linalg.norm(parking.vel[-1])) > 0.9999


def test_translunar_leg_matches_an_independent_integration(case):
    _, r = case
    leg = _leg(r, "translunar")
    moon = tg.Moon(r.launch_t)
    dyn = tg.Dynamics(moon)
    y0 = np.concatenate([leg.pos[0], leg.vel[0]])
    sol = solve_ivp(dyn, (leg.t_s[0], leg.t_s[-1]), y0, method="Radau", rtol=1e-10, atol=1e-6)
    assert np.linalg.norm(sol.y[:3, -1] - leg.pos[-1]) < 1.0


def test_legs_are_continuous_and_velocity_jumps_only_at_burns(case):
    _, r = case
    burns = {"translunar": float(np.linalg.norm(r.tli_dv)), "lunar_orbit": r.loi_dv_kms}
    for a, b in zip(r.legs, r.legs[1:]):
        assert b.t_s[0] == pytest.approx(a.t_s[-1], abs=1e-6)
        assert np.linalg.norm(b.pos[0] - a.pos[-1]) < 0.5
        jump = np.linalg.norm(b.vel[0] - a.vel[-1])
        if b.name in burns:
            assert jump == pytest.approx(burns[b.name], abs=1e-3)
        else:
            assert jump < 0.01


def test_lunar_orbit_stays_near_100_km(case):
    _, r = case
    leg = _leg(r, "lunar_orbit")
    moon = tg.Moon(r.launch_t)
    alts = [np.linalg.norm(p - moon.pos(t)) - tg.R_M for t, p in zip(leg.t_s, leg.pos)]
    assert 85.0 < min(alts) and max(alts) < 115.0


def test_descent_stays_above_ground_and_lands_on_the_site_at_rest(case):
    site, r = case
    leg = _leg(r, "descent")
    moon = tg.Moon(r.launch_t)
    rel = np.array([p - moon.pos(t) for t, p in zip(leg.t_s, leg.pos)])
    alts = np.linalg.norm(rel, axis=1) - tg.R_M
    assert alts[0] == pytest.approx(100.0, abs=15.0)
    assert alts.min() > -0.001
    t_land = leg.t_s[-1]
    target = moon.site_rel(site[0], site[1], 0.0, t_land)
    assert np.linalg.norm(rel[-1] - target) * 1000 < 10.0
    surface_v = (moon.site_rel(site[0], site[1], 0.0, t_land + 1) - moon.site_rel(site[0], site[1], 0.0, t_land - 1)) / 2
    v_rel = leg.vel[-1] - moon.vel(t_land) - surface_v
    assert np.linalg.norm(v_rel) * 1000 < 1.0
    lat = math.degrees(math.asin(np.dot(np.linalg.inv(moon.rotation(t_land)) @ rel[-1], [0, 0, 1]) / np.linalg.norm(rel[-1])))
    assert lat == pytest.approx(site[0], abs=1e-4)
