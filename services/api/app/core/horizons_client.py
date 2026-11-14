"""JPL Horizons observer queries for lunar surface sites.

Used as a runtime fallback when DE440 kernels cannot be loaded, and by
validation scripts. Prefer Skyfield + local kernels on the hot path.
"""
from __future__ import annotations

import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from functools import lru_cache

API = "https://ssd.jpl.nasa.gov/api/horizons.api"
MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()


def _month_en(utc: datetime) -> str:
    utc = utc.astimezone(timezone.utc)
    return f"{utc.year}-{MONTHS[utc.month - 1]}-{utc.day:02d} {utc.hour:02d}:{utc.minute:02d}"


def _query(target: str, lat: float, lon: float, elev_m: float, start: str, stop: str) -> str:
    params = {
        "format": "text",
        "COMMAND": target,
        "OBJ_DATA": "NO",
        "MAKE_EPHEM": "YES",
        "EPHEM_TYPE": "OBSERVER",
        "CENTER": "coord@301",
        "COORD_TYPE": "GEODETIC",
        "SITE_COORD": f"'{lon},{lat},{elev_m / 1000.0}'",
        "START_TIME": start,
        "STOP_TIME": stop,
        "STEP_SIZE": "1 m",
        "QUANTITIES": "4",
        "ANG_FORMAT": "DEG",
        "CAL_FORMAT": "BOTH",
        "EXTRA_PREC": "YES",
        "CSV_FORMAT": "YES",
    }
    url = API + "?" + urllib.parse.urlencode(params)
    with urllib.request.urlopen(url, timeout=120) as r:
        return r.read().decode("utf-8", errors="replace")


def _parse_first_az_el(text: str) -> tuple[float, float]:
    if "$$SOE" not in text or "$$EOE" not in text:
        raise ValueError("Horizons response missing SOE/EOE:\n" + text[:800])
    block = text.split("$$SOE", 1)[1].split("$$EOE", 1)[0].strip()
    line = next(l for l in block.splitlines() if l.strip())
    floats: list[float] = []
    for p in [x.strip() for x in line.split(",")][1:]:
        try:
            floats.append(float(p))
        except ValueError:
            continue
    if len(floats) < 3:
        raise ValueError(f"could not parse az/el from: {line}")
    return floats[1] % 360.0, floats[2]


@lru_cache(maxsize=256)
def _cached_az_el(
    target: str, lat: float, lon: float, elev_m: float, start: str, stop: str
) -> tuple[float, float]:
    return _parse_first_az_el(_query(target, lat, lon, elev_m, start, stop))


def observe_from_site(
    utc: datetime,
    lat_deg: float,
    lon_deg: float,
    height_m: float,
) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """((sun_az, sun_el, sun_range), (earth_az, earth_el, earth_range)).

    Quantity 4 has no range; AU / mean lunar distance are used only so angular
    radii stay meaningful. Prefer Skyfield when kernels are available.
    """
    t0 = _month_en(utc)
    t1 = _month_en(utc + timedelta(minutes=1))
    sun_az, sun_el = _cached_az_el("10", lat_deg, lon_deg, height_m, t0, t1)
    earth_az, earth_el = _cached_az_el("399", lat_deg, lon_deg, height_m, t0, t1)
    return (sun_az, sun_el, 149_597_870.7), (earth_az, earth_el, 384_400.0)
