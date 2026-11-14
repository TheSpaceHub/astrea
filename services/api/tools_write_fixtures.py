"""Regenerate the response fixtures from the current API code.
Run from services/api: python tools_write_fixtures.py

Writes ephemeris first, then bodies with the SAME utc list so the UI date slider
can drive space + surface samples in lockstep.
"""
import json
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import app

FIX = Path(__file__).resolve().parents[2] / "packages" / "contracts" / "fixtures"
client = TestClient(app)

# Ephemeris
eph_req = json.loads((FIX / "ephemeris.request.json").read_text())
eph_res = client.post("/ephemeris", json=eph_req)
eph_res.raise_for_status()
eph = eph_res.json()
(FIX / "ephemeris.response.json").write_text(json.dumps(eph, indent=1) + "\n")
print("wrote ephemeris", len(eph["samples"]), "samples")

# Bodies aligned to ephemeris timeline
utc_list = [s["utc"] for s in eph["samples"]]
(FIX / "bodies.request.json").write_text(json.dumps({"utc": utc_list}, indent=1) + "\n")
bod_res = client.post("/bodies", json={"utc": utc_list})
bod_res.raise_for_status()
(FIX / "bodies.response.json").write_text(json.dumps(bod_res.json(), indent=1) + "\n")
print("wrote bodies", len(bod_res.json()["samples"]), "samples")

# Trajectory (unchanged request file)
traj_req = json.loads((FIX / "trajectory.request.json").read_text())
traj_res = client.post("/trajectory", json=traj_req)
traj_res.raise_for_status()
(FIX / "trajectory.response.json").write_text(json.dumps(traj_res.json(), indent=1) + "\n")
print("wrote trajectory")

# Launch windows (unchanged request file)
lw_req = json.loads((FIX / "launch-windows.request.json").read_text())
lw_res = client.post("/launch-windows", json=lw_req)
lw_res.raise_for_status()
(FIX / "launch-windows.response.json").write_text(json.dumps(lw_res.json(), indent=1) + "\n")
print("wrote launch-windows", len(lw_res.json()["windows"]), "windows")

# Mission window (pipeline step 14). Needs the pipeline packages (numba, rasterio, pillow) and data:
# the site fixture computes its skyline on the spot; the map fixture needs prepared skylines for
# its region (MISSION_SKYLINES_DIR, e.g. pipeline/out/horizons_prepared). Skipped when unavailable.
for name in ("mission-site", "mission-map"):
    req = json.loads((FIX / f"{name}.request.json").read_text())
    res = client.post(f"/{name.replace('-', '/')}", json=req)
    if res.status_code == 503:
        print(f"skipped {name}: {res.json()['detail']}")
        continue
    res.raise_for_status()
    (FIX / f"{name}.response.json").write_text(json.dumps(res.json(), indent=1) + "\n")
    print("wrote", name)
