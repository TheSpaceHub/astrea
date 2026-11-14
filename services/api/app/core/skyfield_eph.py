"""Skyfield-backed lunar topocentric Sun/Earth angles (MOON_ME)."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from functools import lru_cache
from pathlib import Path

KERNELS = Path(__file__).resolve().parents[2] / "kernels"

# Matched set: DE421 + moon_pa_de421 (avoids multi-segment DE440 BPC issues in Skyfield).
REQUIRED = (
    "de421.bsp",
    "moon_080317.tf",
    "pck00010.tpc",
    "moon_pa_de421_1900-2050.bpc",
)


@dataclass(frozen=True)
class BodySighting:
    az_deg: float
    el_deg: float
    range_km: float


def kernels_present() -> bool:
    return all((KERNELS / name).is_file() for name in REQUIRED)


@lru_cache(maxsize=1)
def _engine():
    if not kernels_present():
        missing = [n for n in REQUIRED if not (KERNELS / n).is_file()]
        raise FileNotFoundError(
            f"SPICE/Skyfield kernels missing in {KERNELS}: {', '.join(missing)}. "
            "Run: python tools_download_kernels.py"
        )
    from skyfield.api import Loader, PlanetaryConstants

    load = Loader(str(KERNELS))
    ts = load.timescale()
    eph = load("de421.bsp")
    pc = PlanetaryConstants()
    pc.read_text(load("moon_080317.tf"))
    pc.read_text(load("pck00010.tpc"))
    pc.read_binary(load("moon_pa_de421_1900-2050.bpc"))
    frame = pc.build_frame_named("MOON_ME_DE421")
    return ts, eph, pc, frame


def observe_from_site(
    utc: datetime,
    lat_deg: float,
    lon_deg: float,
    height_m: float,
) -> tuple[BodySighting, BodySighting]:
    """Return (sun, earth) az/el/range as seen from a lunar surface site."""
    ts, eph, pc, frame = _engine()
    t = ts.from_datetime(utc)
    moon = eph["moon"]
    site = moon + pc.build_latlon_degrees(frame, lat_deg, lon_deg, elevation_m=height_m)

    def sight(target) -> BodySighting:
        alt, az, distance = site.at(t).observe(target).apparent().altaz()
        return BodySighting(
            az_deg=float(az.degrees) % 360.0,
            el_deg=float(alt.degrees),
            range_km=float(distance.km),
        )

    return sight(eph["sun"]), sight(eph["earth"])
