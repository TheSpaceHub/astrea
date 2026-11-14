"""Real /bodies ephemeris smoke checks."""
import json
import math
from pathlib import Path

from app.core.bodies import compute
from app.models import BodiesRequest


def test_bodies_moon_and_sun_plausible():
    res = compute(BodiesRequest(utc=["2027-03-01T00:00:00Z"]))
    assert len(res.samples) == 1
    s = res.samples[0]
    moon_r = math.sqrt(sum(c * c for c in s.moonPosKm))
    sun_r = math.sqrt(sum(c * c for c in s.sunPosKm))
    assert 350_000 < moon_r < 450_000
    assert 1.4e8 < sun_r < 1.6e8
    q = s.moonQuat
    assert abs(math.sqrt(sum(c * c for c in q)) - 1.0) < 1e-5


def test_bodies_moon_moves_between_dates():
    res = compute(BodiesRequest(utc=["2027-03-01T00:00:00Z", "2027-03-08T00:00:00Z"]))
    a, b = res.samples[0].moonPosKm, res.samples[1].moonPosKm
    dist = math.sqrt(sum((a[i] - b[i]) ** 2 for i in range(3)))
    assert dist > 50_000  # Moon moves substantially in a week


FIXTURE = Path(__file__).resolve().parents[3] / "packages" / "contracts" / "fixtures" / "bodies.response.json"
LUNAR_POLE_J2000 = (0.0, -math.sin(math.radians(23.46)), math.cos(math.radians(23.46)))


def _rotate(q, v):
    """Apply quaternion q = (x, y, z, w) to vector v."""
    x, y, z, w = q
    R = [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
         [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
         [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]
    return [sum(R[i][j] * v[j] for j in range(3)) for i in range(3)]


def _check_orientation(moon_pos_km, quat):
    """moonQuat is MOON_ME -> J2000: the near side (+X) faces Earth and +Z is the lunar pole."""
    r = math.sqrt(sum(c * c for c in moon_pos_km))
    to_earth = [-c / r for c in moon_pos_km]
    near_side = _rotate(quat, (1.0, 0.0, 0.0))
    assert sum(a * b for a, b in zip(near_side, to_earth)) > 0.98
    pole = _rotate(quat, (0.0, 0.0, 1.0))
    assert math.degrees(math.acos(sum(a * b for a, b in zip(pole, LUNAR_POLE_J2000)))) < 3.0


def test_fixture_moon_quat_is_moon_fixed_to_j2000():
    for s in json.loads(FIXTURE.read_text())["samples"]:
        _check_orientation(s["moonPosKm"], s["moonQuat"])


def test_live_moon_quat_is_moon_fixed_to_j2000():
    utc = [f"2027-{m:02d}-{d:02d}T00:00:00Z" for m in (1, 4, 7, 10) for d in (1, 8, 15, 22)]
    for s in compute(BodiesRequest(utc=utc)).samples:
        _check_orientation(s.moonPosKm, s.moonQuat)
