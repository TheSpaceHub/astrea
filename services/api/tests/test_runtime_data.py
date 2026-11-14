"""Requests never download data, fail fast without kernels, and reject dates outside coverage."""
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core import horizons_client, kernels, skyfield_eph
from app.main import app

FIX = Path(__file__).resolve().parents[3] / "packages" / "contracts" / "fixtures"
client = TestClient(app)


def _req(name):
    return json.loads((FIX / f"{name}.request.json").read_text())


@pytest.fixture
def no_kernels(monkeypatch, tmp_path):
    """Point the API at an empty kernels dir and make any download or Horizons call fail the test."""
    monkeypatch.setattr(kernels, "KERNELS", tmp_path)
    monkeypatch.setattr(skyfield_eph, "KERNELS", tmp_path)

    def forbidden(*a, **k):
        raise AssertionError("a request tried to reach the network")

    monkeypatch.setattr(kernels, "download_one", forbidden)
    monkeypatch.setattr(horizons_client, "observe_from_site", forbidden)
    monkeypatch.delenv("LUNAR_HORIZONS_FALLBACK", raising=False)
    skyfield_eph._engine.cache_clear()
    yield
    skyfield_eph._engine.cache_clear()


@pytest.mark.parametrize("endpoint", ["ephemeris", "bodies", "trajectory"])
def test_missing_kernels_give_503_without_downloading(no_kernels, endpoint):
    res = client.post(f"/{endpoint}", json=_req(endpoint))
    assert res.status_code == 503
    assert "tools_download_kernels.py" in res.json()["detail"]


def test_horizons_fallback_only_when_enabled(no_kernels, monkeypatch):
    calls = []

    def fake(utc, lat, lon, h):
        calls.append(utc)
        return (10.0, 1.0, 1.5e8), (200.0, 5.0, 3.8e5)

    monkeypatch.setattr(horizons_client, "observe_from_site", fake)
    req = {**_req("ephemeris"), "useTerrain": False}
    assert client.post("/ephemeris", json=req).status_code == 503 and not calls
    monkeypatch.setenv("LUNAR_HORIZONS_FALLBACK", "1")
    res = client.post("/ephemeris", json=req)
    assert res.status_code == 200 and calls


@pytest.mark.parametrize("start,end", [("1849-06-01T00:00:00Z", "1849-07-01T00:00:00Z"),
                                       ("2150-06-01T00:00:00Z", "2150-07-01T00:00:00Z"),
                                       ("2027-01-01T00:00:00Z", "2160-01-01T00:00:00Z")])
def test_ephemeris_outside_coverage_is_422(start, end):
    res = client.post("/ephemeris", json={**_req("ephemeris"), "startUtc": start, "endUtc": end, "stepMinutes": 1440})
    assert res.status_code == 422
    assert "coverage" in res.json()["detail"]


def test_bodies_outside_coverage_is_422():
    res = client.post("/bodies", json={"utc": ["2027-01-01T00:00:00Z", "2200-01-01T00:00:00Z"]})
    assert res.status_code == 422


def test_trajectory_outside_coverage_is_422():
    res = client.post("/trajectory", json={**_req("trajectory"), "departureUtc": "2149-12-31T00:00:00Z"})
    assert res.status_code == 422


def test_dates_inside_coverage_still_work():
    res = client.post("/bodies", json={"utc": ["1850-01-02T00:00:00Z", "2149-12-30T00:00:00Z"]})
    assert res.status_code == 200
