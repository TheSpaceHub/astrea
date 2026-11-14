"""Real /bodies ephemeris smoke checks."""
import math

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
