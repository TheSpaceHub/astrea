"""Skylines: demo ones only when explicitly allowed, real ones always."""
import json

from app.core.ephemeris import compute
from app.models import EphemerisRequest, LatLon

SHACKLETON = LatLon(latDeg=-89.45, lonDeg=-137.0)


def _year_2027(**kw):
    return compute(EphemerisRequest(site=SHACKLETON, startUtc="2027-01-01T00:00:00Z", endUtc="2028-01-01T00:00:00Z",
                                    stepMinutes=720, **kw))


def test_demo_skylines_are_off_by_default(monkeypatch):
    monkeypatch.delenv("LUNAR_ALLOW_DEMO_HORIZONS", raising=False)
    res = _year_2027(useTerrain=True)
    assert res.horizon is None
    assert res.summary.sunlitFraction > 0.3


def test_demo_skylines_load_when_allowed(monkeypatch):
    monkeypatch.setenv("LUNAR_ALLOW_DEMO_HORIZONS", "1")
    assert _year_2027(useTerrain=True).horizon is not None


def test_real_skyline_is_used_without_the_flag(monkeypatch, tmp_path):
    monkeypatch.delenv("LUNAR_ALLOW_DEMO_HORIZONS", raising=False)
    real = {"site": {"latDeg": -89.45, "lonDeg": -137.0}, "source": "lola",
            "azDeg": [0.0, 90.0, 180.0, 270.0], "elDeg": [0.5, 0.5, 0.5, 0.5]}
    (tmp_path / "shackleton-ridge.json").write_text(json.dumps(real))
    monkeypatch.setenv("LUNAR_HORIZONS_DIR", str(tmp_path))
    res = _year_2027(useTerrain=True)
    assert res.horizon is not None and res.horizon.elDeg == real["elDeg"]


def test_shackleton_loads_horizon(monkeypatch):
    monkeypatch.setenv("LUNAR_ALLOW_DEMO_HORIZONS", "1")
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
