"""The API must work when services/api is deployed on its own, outside the monorepo."""
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core import paths, spacecraft
from app.main import app

API_ROOT = Path(__file__).resolve().parents[1]
SHARED_CATALOG = API_ROOT.parents[1] / "packages" / "catalog" / "src" / "spacecraft.json"


def test_bundled_catalog_matches_shared_catalog():
    if not SHARED_CATALOG.is_file():
        pytest.skip("not inside the monorepo")
    assert json.loads(spacecraft.BUNDLED_CATALOG.read_text()) == json.loads(SHARED_CATALOG.read_text()), (
        "services/api/data/spacecraft.json is out of date: copy packages/catalog/src/spacecraft.json over it")


def test_inside_the_repo_the_shared_catalog_is_used():
    if not SHARED_CATALOG.is_file():
        pytest.skip("not inside the monorepo")
    assert paths.repo_root() == API_ROOT.parents[1]
    assert spacecraft.catalog_path() == SHARED_CATALOG


def test_without_the_repo_the_bundled_catalog_is_used(monkeypatch):
    monkeypatch.setattr(spacecraft, "repo_root", lambda: None)
    assert spacecraft.catalog_path() == spacecraft.BUNDLED_CATALOG
    assert spacecraft.load_spacecraft("placeholder-lander").ispS > 0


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


def test_a_standalone_copy_imports_and_finds_its_files(tmp_path):
    copy = tmp_path / "app_root"
    shutil.copytree(API_ROOT, copy, ignore=shutil.ignore_patterns(
        ".venv", "__pycache__", ".pytest_cache", "kernels", "tests"))
    script = (
        "from app.main import app\n"
        "from app.core import paths, spacecraft, terrain, dem\n"
        "assert paths.repo_root() is None, paths.repo_root()\n"
        "assert spacecraft.catalog_path() == spacecraft.BUNDLED_CATALOG\n"
        "assert spacecraft.load_spacecraft('placeholder-lander').ispS > 0\n"
        "assert all('pipeline' not in str(d) for d in terrain.horizons_dirs() + dem.dem_dirs())\n"
        "print('ok')\n"
    )
    out = subprocess.run([sys.executable, "-c", script], cwd=copy, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == "ok"
