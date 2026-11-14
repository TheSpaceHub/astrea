"""Compare services/api /ephemeris (no terrain) against validation/reference Horizons tables.

    cd services/api && python ../../validation/compare_horizons.py
    # or from repo root with PYTHONPATH=services/api

Target: max |Δaz| and |Δel| well under 0.1° (without terrain).
"""
from __future__ import annotations

import json
import math
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REF = ROOT / "reference"
API_ROOT = ROOT.parent / "services" / "api"

sys.path.insert(0, str(API_ROOT))

from app.core.ephemeris import compute  # noqa: E402
from app.core.skyfield_eph import kernels_present  # noqa: E402
from app.models import EphemerisRequest, LatLon  # noqa: E402

# Julian date (UTC) <-> datetime
J2000 = datetime(2000, 1, 1, 12, tzinfo=timezone.utc)
JD_J2000 = 2451545.0


def jd_to_utc(jd: float) -> datetime:
    return J2000 + timedelta(days=jd - JD_J2000)


def ang_diff(a: float, b: float) -> float:
    return abs((a - b + 180.0) % 360.0 - 180.0)


def compare_site(path: Path, max_delta_deg: float = 0.1) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    site = data["site"]
    report = {"id": site["id"], "sun": {}, "earth": {}, "ok": True}

    for body in ("sun", "earth"):
        rows = data.get(body) or []
        if not rows:
            report[body] = {"error": "no reference rows"}
            report["ok"] = False
            continue
        # Use first, mid, last to keep it fast
        picks = {0, len(rows) // 2, len(rows) - 1}
        d_az = []
        d_el = []
        for i in sorted(picks):
            row = rows[i]
            utc = jd_to_utc(row["jd"]).strftime("%Y-%m-%dT%H:%M:%SZ")
            req = EphemerisRequest(
                site=LatLon(latDeg=site["latDeg"], lonDeg=site["lonDeg"]),
                heightM=0.0,
                startUtc=utc,
                endUtc=utc,
                stepMinutes=60,
                useTerrain=False,
            )
            sample = compute(req).samples[0]
            ours = getattr(sample, body)
            d_az.append(ang_diff(ours.azDeg, row["azDeg"]))
            d_el.append(abs(ours.elDeg - row["elDeg"]))
        report[body] = {
            "n": len(picks),
            "maxAbsAzDeg": round(max(d_az), 4),
            "maxAbsElDeg": round(max(d_el), 4),
        }
        if max(d_az) > max_delta_deg or max(d_el) > max_delta_deg:
            report["ok"] = False
    return report


def main() -> int:
    if not kernels_present():
        print("ERROR: kernels missing. Run: python services/api/tools_download_kernels.py")
        return 2
    files = sorted(REF.glob("*.json"))
    if not files:
        print(f"ERROR: no reference tables in {REF}. Run: python validation/fetch_horizons.py")
        return 2
    all_ok = True
    for path in files:
        if path.name.startswith("_"):
            continue
        rep = compare_site(path)
        status = "OK" if rep["ok"] else "FAIL"
        print(f"{status} {rep['id']}: sun={rep['sun']} earth={rep['earth']}")
        all_ok = all_ok and rep["ok"]
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
