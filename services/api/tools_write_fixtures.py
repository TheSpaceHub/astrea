"""Regenerate the response fixtures from the current API code.
Run from services/api after an agreed contract change: python tools_write_fixtures.py"""
import json
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import app

FIX = Path(__file__).resolve().parents[2] / "packages" / "contracts" / "fixtures"
client = TestClient(app)
for name in ("ephemeris", "bodies", "trajectory"):
    req = json.loads((FIX / f"{name}.request.json").read_text())
    res = client.post(f"/{name}", json=req)
    res.raise_for_status()
    (FIX / f"{name}.response.json").write_text(json.dumps(res.json(), indent=1) + "\n")
    print("wrote", name)
