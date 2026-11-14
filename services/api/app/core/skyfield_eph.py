"""Skyfield-backed lunar topocentric Sun/Earth angles (MOON_ME / DE440)."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from functools import lru_cache

from .kernels import KERNELS, REQUIRED, KernelsMissing, OutOfCoverage, ensure_kernels, kernels_present

# Re-export for callers / validation scripts
__all__ = ["BodySighting", "ensure_ready", "observe_from_site", "kernels_present"]


@dataclass(frozen=True)
class BodySighting:
    az_deg: float
    el_deg: float
    range_km: float


def ensure_ready() -> None:
    """Download NAIF kernels if missing, then load the Skyfield engine.

    For scripts and setup only (validation, tools). Request handlers never call this.
    """
    if not kernels_present():
        ensure_kernels()
    _engine.cache_clear()


@lru_cache(maxsize=1)
def _engine():
    if not kernels_present():
        missing = [n for n in REQUIRED if not (KERNELS / n).is_file()]
        raise KernelsMissing(
            f"ephemeris kernels missing in {KERNELS}: {', '.join(missing)}. "
            "Install them with: python tools_download_kernels.py"
        )
    from skyfield.api import Loader, PlanetaryConstants

    load = Loader(str(KERNELS))
    ts = load.timescale()
    eph = load("de440s.bsp")
    pc = PlanetaryConstants()
    pc.read_text(load("moon_de440_250416.tf"))
    pc.read_text(load("pck00011.tpc"))
    pc.read_binary(load("moon_pa_de440_200625.bpc"))
    # moon_pa_de440 is multi-segment; Skyfield keeps the last (far-future) one.
    # Force the long historical segment so 2000–2400 dates work (#960).
    if getattr(pc, "_segment_list", None) and pc._segment_list:
        for body_id in list(pc._segment_map.keys()):
            pc._segment_map[body_id] = pc._segment_list[0]

    frame = None
    frame_name = None
    for candidate in ("MOON_ME", "MOON_ME_DE440_ME421", "MOON_ME_DE440", "MOON_ME_DE421"):
        try:
            frame = pc.build_frame_named(candidate)
            frame_name = candidate
            break
        except Exception:
            continue
    if frame is None:
        raise RuntimeError("No MOON_ME frame found in moon_de440_250416.tf")
    return ts, eph, pc, frame, frame_name


def observe_from_site(
    utc: datetime,
    lat_deg: float,
    lon_deg: float,
    height_m: float,
) -> tuple[BodySighting, BodySighting]:
    """Return (sun, earth) az/el/range as seen from a lunar surface site."""
    from skyfield.errors import EphemerisRangeError

    ts, eph, pc, frame, _ = _engine()
    t = ts.from_datetime(utc)
    moon = eph["moon"]
    site = moon + pc.build_latlon_degrees(frame, lat_deg, lon_deg, elevation_m=height_m)

    def sight(target) -> BodySighting:
        try:
            alt, az, distance = site.at(t).observe(target).apparent().altaz()
        except EphemerisRangeError as e:
            raise OutOfCoverage(str(e)) from e
        return BodySighting(
            az_deg=float(az.degrees) % 360.0,
            el_deg=float(alt.degrees),
            range_km=float(distance.km),
        )

    return sight(eph["sun"]), sight(eph["earth"])
