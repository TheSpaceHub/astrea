"""Contract check, Python side. The same fixtures are checked against zod in
packages/contracts/test/fixtures.test.ts. If both pass, frontend and backend agree."""
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import models
from app.main import app

FIX = Path(__file__).resolve().parents[3] / "packages" / "contracts" / "fixtures"
client = TestClient(app)

FIXTURES = [
    ("ephemeris.request.json", models.EphemerisRequest),
    ("ephemeris.response.json", models.EphemerisResponse),
    ("bodies.request.json", models.BodiesRequest),
    ("bodies.response.json", models.BodiesResponse),
    ("trajectory.request.json", models.TrajectoryRequest),
    ("trajectory.response.json", models.TrajectoryResponse),
    ("launch-windows.request.json", models.LaunchWindowsRequest),
    ("launch-windows.response.json", models.LaunchWindowsResponse),
    ("mission-site.request.json", models.MissionSiteRequest),
    ("mission-site.response.json", models.MissionSiteResponse),
    ("mission-map.request.json", models.MissionMapRequest),
    ("mission-map.response.json", models.MissionMapResponse),
    ("risk.request.json", models.RiskEvaluateRequest),
    ("risk.response.json", models.RiskEvaluateResponse),
    ("risk.map.request.json", models.RiskMapRequest),
    ("risk.map.response.json", models.RiskMapResponse),
    ("layers.manifest.json", models.LayerManifest),
]


@pytest.mark.parametrize("name,model", FIXTURES)
def test_fixture_matches_python_model(name, model):
    model.model_validate(json.loads((FIX / name).read_text()))


@pytest.mark.parametrize("endpoint,model", [
    ("ephemeris", models.EphemerisResponse),
    ("bodies", models.BodiesResponse),
    ("trajectory", models.TrajectoryResponse),
    ("launch-windows", models.LaunchWindowsResponse),
    ("risk", models.RiskEvaluateResponse),
])
def test_endpoint_answers_fixture_request(endpoint, model):
    res = client.post(f"/{endpoint}", json=json.loads((FIX / f"{endpoint}.request.json").read_text()))
    assert res.status_code == 200, res.text
    model.model_validate(res.json())
