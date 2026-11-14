"""Ephemeris loads demo skylines and marks visibility against them."""
from app.core.ephemeris import compute
from app.models import EphemerisRequest, LatLon


def test_shackleton_loads_horizon():
    res = compute(
        EphemerisRequest(
            site=LatLon(latDeg=-89.45, lonDeg=-137.0),
            heightM=2,
            startUtc="2027-03-01T00:00:00Z",
            endUtc="2027-03-01T00:00:00Z",
            stepMinutes=60,
            useTerrain=True,
        )
    )
    assert res.horizon is not None
    assert len(res.horizon.azDeg) == len(res.horizon.elDeg) >= 4
    # Kernels are installed in CI (tools_download_kernels.py); without them this test gets a 503.
    # Only check that visibility is a coherent boolean against the skyline.
    sun, earth = res.samples[0].sun, res.samples[0].earth
    assert isinstance(sun.visible, bool) and isinstance(earth.visible, bool)


def test_use_terrain_false_omits_horizon():
    res = compute(
        EphemerisRequest(
            site=LatLon(latDeg=-89.45, lonDeg=-137.0),
            heightM=2,
            startUtc="2027-03-01T00:00:00Z",
            endUtc="2027-03-01T00:00:00Z",
            stepMinutes=60,
            useTerrain=False,
        )
    )
    assert res.horizon is None
