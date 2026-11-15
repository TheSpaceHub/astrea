"""The API reads the shared spacecraft catalog (packages/catalog), or LUNAR_SPACECRAFT_CATALOG."""
import json
from pathlib import Path

from fastapi.testclient import TestClient

from app.core import paths, spacecraft
from app.main import app

API_ROOT = Path(__file__).resolve().parents[1]
SHARED_CATALOG = API_ROOT.parents[1] / "packages" / "catalog" / "src" / "spacecraft.json"


def test_inside_the_repo_the_shared_catalog_is_used():
    assert paths.repo_root() == API_ROOT.parents[1]
    assert spacecraft.catalog_path() == SHARED_CATALOG


def test_env_var_overrides_the_catalog(monkeypatch, tmp_path):
    custom = tmp_path / "craft.json"
    custom.write_text(json.dumps([{"id": "x", "name": "X", "dryMassKg": 100, "propellantMassKg": 50, "ispS": 300}]))
    monkeypatch.setenv("LUNAR_SPACECRAFT_CATALOG", str(custom))
    assert spacecraft.load_spacecraft("x").dryMassKg == 100


def test_unknown_spacecraft_is_a_422_not_a_500():
    fixture = API_ROOT.parents[1] / "packages" / "contracts" / "fixtures" / "trajectory.request.json"
    req = json.loads(fixture.read_text()) if fixture.is_file() else {
        "launch": {"latDeg": 28.573, "lonDeg": -80.649}, "landing": {"latDeg": 0.0, "lonDeg": 0.0},
        "departureUtc": "2027-03-01T00:00:00Z", "spacecraftId": "x"}
    res = TestClient(app).post("/trajectory", json={**req, "spacecraftId": "no-such-craft"})
    assert res.status_code == 422
    assert "no-such-craft" in res.json()["detail"]
