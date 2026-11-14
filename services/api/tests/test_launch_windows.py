"""Physics checks for app/core/launch_windows.py.

These test geometry the module must satisfy whatever ephemeris sits underneath, so they
stay valid when W3 swaps the placeholder Moon for SPICE. There are no lunar constraints:
every site at every time must get launch windows.
"""
import math
import random
from datetime import timedelta

import pytest

from app.core import launch_windows as lw
from app.core.bodies import moon_position
from app.core.timeutil import days_since_j2000, parse_utc

KSC = lw.KENNEDY
APOLLO11 = (0.674, 23.473)
SHACKLETON_RIDGE = (-89.45, -137.0)
FAR_SIDE = (45.0, 180.0)
NORTH_POLE = (90.0, 0.0)
SITES = [APOLLO11, SHACKLETON_RIDGE, FAR_SIDE, NORTH_POLE]
TIMES = ["2027-03-03T05:00:00Z", "2027-03-15T12:00:00Z", "2027-06-21T00:00:00Z", "2027-11-30T18:30:00Z"]


def _angle_deg(a, b):
    return math.degrees(math.acos(max(-1.0, min(1.0, lw._dot(lw._norm(a), lw._norm(b))))))


def test_gmst_at_j2000_epoch():
    assert math.degrees(lw.gmst_rad(parse_utc("2000-01-01T12:00:00Z"))) == pytest.approx(280.46061837, abs=1e-6)


def test_tli_delta_v_matches_apollo():
    assert lw.tli_delta_v_kms(185.0, 384_400.0) == pytest.approx(3.13, abs=0.03)


@pytest.mark.parametrize("seed", range(20))
def test_plane_contains_site_and_moon_and_obeys_spherical_trig(seed):
    rng = random.Random(seed)
    lat, lon = rng.uniform(-60, 60), rng.uniform(-180, 180)
    t = parse_utc("2027-03-01T00:00:00Z") + timedelta(hours=rng.uniform(0, 24 * 30))
    site = lw.site_eci_unit(lat, lon, t)
    dec, ra = math.radians(rng.uniform(-28, 28)), math.radians(rng.uniform(0, 360))
    moon = (math.cos(dec) * math.cos(ra), math.cos(dec) * math.sin(ra), math.sin(dec))

    n, az, inc = lw.plane_through(site, moon)
    assert abs(lw._dot(n, site)) < 1e-9 and abs(lw._dot(n, moon)) < 1e-9
    assert n[2] >= 0
    phi_c = math.degrees(math.asin(site[2]))
    assert inc >= abs(phi_c) - 1e-6 and inc >= abs(math.degrees(dec)) - 1e-6
    assert math.sin(math.radians(az)) == pytest.approx(math.cos(math.radians(inc)) / math.cos(math.radians(phi_c)), abs=1e-6)


@pytest.mark.parametrize("landing", SITES)
@pytest.mark.parametrize("landing_utc", TIMES)
def test_every_window_is_physically_consistent(landing, landing_utc):
    o = lw.Options()
    op = lw.find_launch_windows(KSC, landing, landing_utc, o)
    assert op.windows, "any lunar site at any time should have a launch window"
    arrival = parse_utc(op.arrivalUtc)
    assert parse_utc(op.landingUtc) == parse_utc(landing_utc)
    assert parse_utc(op.landingUtc) - arrival == timedelta(hours=o.lunarOrbitStayH)
    moon_u = lw._norm(moon_position(days_since_j2000(arrival)))
    tli_dir = tuple(-c for c in moon_u)
    omega = math.sqrt(lw.MU_EARTH / (lw.R_EARTH + o.parkingAltitudeKm) ** 3)
    for w in op.windows:
        t_l = parse_utc(w.bestUtc)
        assert parse_utc(w.openUtc) <= t_l <= parse_utc(w.closeUtc)
        site = lw.site_eci_unit(KSC[0], KSC[1], t_l)
        n, az, inc = lw.plane_through(site, moon_u)
        assert o.azimuthMinDeg <= az <= o.azimuthMaxDeg
        assert az == pytest.approx(w.azimuthDeg, abs=0.01) and inc == pytest.approx(w.inclinationDeg, abs=0.01)
        insertion = lw._rotate(site, n, math.radians(o.ascentDownrangeDeg))
        at_tli = lw._rotate(insertion, n, omega * w.parkingCoastH * 3600)
        assert _angle_deg(at_tli, tli_dir) < 0.5
        assert o.coastMinH - 0.01 <= w.parkingCoastH <= o.coastMaxH + 0.01
        tli = parse_utc(w.tliUtc)
        assert abs(tli - parse_utc(op.nominalTliUtc)) <= timedelta(hours=o.transferToleranceH, minutes=1)
        assert (arrival - tli).total_seconds() / 3600 == pytest.approx(w.transferH, abs=0.02)


@pytest.mark.parametrize("landing_utc", TIMES)
def test_landing_site_does_not_change_the_earth_side(landing_utc):
    results = [lw.find_launch_windows(KSC, site, landing_utc) for site in SITES]
    assert all(r.windows == results[0].windows for r in results)
    assert all(r.moonDecDeg == results[0].moonDecDeg for r in results)


def test_narrow_azimuth_limits_shrink_the_windows():
    wide = [lw.find_launch_windows(KSC, APOLLO11, t, lw.Options()) for t in TIMES]
    o = lw.Options(azimuthMinDeg=89.0, azimuthMaxDeg=91.0)
    narrow = [lw.find_launch_windows(KSC, APOLLO11, t, o) for t in TIMES]

    def minutes(ops):
        return sum((parse_utc(w.closeUtc) - parse_utc(w.openUtc)).total_seconds() / 60 for op in ops for w in op.windows)

    assert all(89.0 <= w.azimuthDeg <= 91.0 for op in narrow for w in op.windows)
    assert minutes(narrow) < minutes(wide)


def test_retrograde_only_range_gives_no_windows():
    o = lw.Options(azimuthMinDeg=200.0, azimuthMaxDeg=340.0)
    assert all(not lw.find_launch_windows(KSC, APOLLO11, t, o).windows for t in TIMES)


def test_free_return_flag():
    op_eq = lw.find_launch_windows(KSC, APOLLO11, TIMES[0])
    op_pole = lw.find_launch_windows(KSC, SHACKLETON_RIDGE, TIMES[0])
    assert op_eq.freeReturnPossible and op_eq.lunarOrbitInclinationMinDeg == pytest.approx(0.67, abs=0.01)
    assert not op_pole.freeReturnPossible and op_pole.windows
