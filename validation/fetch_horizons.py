"""Fetch JPL Horizons topocentric Sun/Earth tables for lunar surface sites.

Saves JSON under validation/reference/. Offline validation only — never call from the app.

    python validation/fetch_horizons.py
"""
from __future__ import annotations

import json
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REF = ROOT / "reference"
API = "https://ssd.jpl.nasa.gov/api/horizons.api"

# Small set: south pole candidates + one mid-latitude control.
SITES = [
    {"id": "south-pole", "latDeg": -89.9, "lonDeg": 0.0},
    {"id": "shackleton-ridge", "latDeg": -89.45, "lonDeg": -137.0},
    {"id": "apollo-11", "latDeg": 0.674, "lonDeg": 23.473},
]

# One day, hourly — enough to compare az/el without huge tables.
START = "2027-Mar-01 00:00"
STOP = "2027-Mar-02 00:00"
STEP = "60 m"


def horizons_query(target: str, lat: float, lon: float, elev_m: float = 0.0) -> str:
    """Build QUERY_STRING for a Moon topocentric observer (coord_type=g selenographic)."""
    # CENTER = @301 (Moon). COORD_TYPE=g with lat, lon, elev for surface site.
    # Lon in Horizons for Moon is east-positive when SITE_COORD uses that convention
    # via c1=lat, c2=lon, c3=elev with 301.
    params = {
        "format": "text",
        "COMMAND": target,
        "OBJ_DATA": "NO",
        "MAKE_EPHEM": "YES",
        "EPHEM_TYPE": "OBSERVER",
        "CENTER": "coord@301",
        "COORD_TYPE": "GEODETIC",
        "SITE_COORD": f"'{lon},{lat},{elev_m / 1000.0}'",  # lon, lat, alt_km
        "START_TIME": START,
        "STOP_TIME": STOP,
        "STEP_SIZE": STEP,
        "QUANTITIES": "4",  # apparent az/el
        "ANG_FORMAT": "DEG",
        "CAL_FORMAT": "BOTH",
        "EXTRA_PREC": "YES",
        "CSV_FORMAT": "YES",
    }
    return API + "?" + urllib.parse.urlencode(params)


def fetch(url: str) -> str:
    with urllib.request.urlopen(url, timeout=120) as r:
        return r.read().decode("utf-8", errors="replace")


def parse_csv_block(text: str) -> list[dict]:
    """Extract Azimuth and Elevation from a Horizons CSV observer table."""
    if "$$SOE" not in text or "$$EOE" not in text:
        raise ValueError("Horizons response missing SOE/EOE:\n" + text[:500])
    block = text.split("$$SOE", 1)[1].split("$$EOE", 1)[0].strip()
    rows = []
    for line in block.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = [p.strip() for p in line.split(",")]
        # Typical CSV: Date RD, Date JD, Azi (deg), Elev (deg), ...
        if len(parts) < 4:
            continue
        try:
            # Find first two floats that look like az/el after the date fields
            floats = []
            for p in parts[1:]:
                try:
                    floats.append(float(p))
                except ValueError:
                    continue
            if len(floats) < 3:
                continue
            # JD is floats[0] when CAL_FORMAT=BOTH; az, el follow
            jd, az, el = floats[0], floats[1], floats[2]
            rows.append({"jd": jd, "azDeg": az % 360.0, "elDeg": el})
        except (ValueError, IndexError):
            continue
    return rows


def main() -> None:
    REF.mkdir(parents=True, exist_ok=True)
    for site in SITES:
        out = {"site": site, "start": START, "stop": STOP, "step": STEP, "sun": [], "earth": []}
        for body, key in (("10", "sun"), ("399", "earth")):  # Sun, Earth
            url = horizons_query(body, site["latDeg"], site["lonDeg"])
            print(f"fetch {site['id']} {key} ...")
            text = fetch(url)
            (REF / f"{site['id']}_{key}_raw.txt").write_text(text, encoding="utf-8")
            out[key] = parse_csv_block(text)
            print(f"  {len(out[key])} rows")
        path = REF / f"{site['id']}.json"
        path.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
        print(f"  wrote {path}")


if __name__ == "__main__":
    main()
