"""Sun and Earth as seen from a lunar site.

Uses Skyfield + DE421 / MOON_ME kernels when present (services/api/kernels/).
Falls back to a coarse analytic model if kernels are missing so contract tests still run.
Terrain skyline comes from pipeline step 04 (see terrain.py).
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta

from ..models import (
    BodyAngles,
    EphemerisRequest,
    EphemerisResponse,
    EphemerisSample,
    EphemerisSummary,
    Horizon,
    LatLon,
)
from . import skyfield_eph
from .coords import (
    MOON_RADIUS_KM,
    enu_to_az_el,
    lat_lon_to_moon_fixed,
    moon_fixed_to_enu,
)
from .terrain import is_visible, load_horizon
from .timeutil import days_since_j2000, format_utc, parse_utc

AU_KM = 149_597_870.7
SYNODIC = 29.530589
MAX_SAMPLES = 5000


def _analytic_body_vectors(d: float) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """Rough Sun and Earth positions in MOON_ME (km) for offline fallback.

    PLACEHOLDER-grade: good enough for UI shape, not for Horizons validation.
    """
    # Mean elongation of the Sun in a Moon-fixed frame (tidally locked + synodic drift).
    sun_lon = 2 * math.pi * (d % SYNODIC) / SYNODIC
    # Small axial tilt of the Moon (~1.54°) → seasonal polar elevation.
    sun_lat = math.radians(1.54) * math.sin(2 * math.pi * d / 346.6)
    sun = (
        AU_KM * math.cos(sun_lat) * math.cos(sun_lon),
        AU_KM * math.cos(sun_lat) * math.sin(sun_lon),
        AU_KM * math.sin(sun_lat),
    )
    # Earth nearly fixed on +X (mean Earth direction) with ~±8° longitude / ±7° latitude libration.
    earth_lon = math.radians(7.9 * math.sin(2 * math.pi * d / 27.55))
    earth_lat = math.radians(6.7 * math.sin(2 * math.pi * d / 27.21))
    earth_r = 384_400.0
    earth = (
        earth_r * math.cos(earth_lat) * math.cos(earth_lon),
        earth_r * math.cos(earth_lat) * math.sin(earth_lon),
        earth_r * math.sin(earth_lat),
    )
    return sun, earth


def _angles_from_moon_fixed(
    body_km: tuple[float, float, float],
    lat_deg: float,
    lon_deg: float,
    height_m: float,
) -> tuple[float, float, float]:
    obs = lat_lon_to_moon_fixed(lat_deg, lon_deg, height_m)
    dx = body_km[0] - obs[0]
    dy = body_km[1] - obs[1]
    dz = body_km[2] - obs[2]
    east, north, up = moon_fixed_to_enu(dx, dy, dz, lat_deg, lon_deg)
    return enu_to_az_el(east, north, up)


def _sighting(
    utc: datetime,
    lat_deg: float,
    lon_deg: float,
    height_m: float,
    use_spice: bool,
) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """Return ((sun_az, sun_el, sun_range), (earth_az, earth_el, earth_range))."""
    if use_spice:
        sun, earth = skyfield_eph.observe_from_site(utc, lat_deg, lon_deg, height_m)
        return (sun.az_deg, sun.el_deg, sun.range_km), (earth.az_deg, earth.el_deg, earth.range_km)
    sun_v, earth_v = _analytic_body_vectors(days_since_j2000(utc))
    return (
        _angles_from_moon_fixed(sun_v, lat_deg, lon_deg, height_m),
        _angles_from_moon_fixed(earth_v, lat_deg, lon_deg, height_m),
    )


def _body_angles(
    az: float,
    el: float,
    range_km: float,
    horizon: Horizon | None,
    use_terrain: bool,
) -> BodyAngles:
    return BodyAngles(
        azDeg=round(az, 3),
        elDeg=round(el, 3),
        rangeKm=round(range_km, 3),
        visible=is_visible(el, az, horizon, use_terrain),
    )


def compute(req: EphemerisRequest) -> EphemerisResponse:
    start, end = parse_utc(req.startUtc), parse_utc(req.endUtc)
    lat, lon = req.site.latDeg, req.site.lonDeg
    height_m = req.heightM
    use_spice = skyfield_eph.kernels_present()

    horizon: Horizon | None = None
    if req.useTerrain:
        horizon = load_horizon(lat, lon)

    samples: list[EphemerisSample] = []
    t = start
    step = timedelta(minutes=req.stepMinutes)
    while t <= end and len(samples) < MAX_SAMPLES:
        sun, earth = _sighting(t, lat, lon, height_m, use_spice)
        samples.append(
            EphemerisSample(
                utc=format_utc(t),
                sun=_body_angles(sun[0], sun[1], sun[2], horizon, req.useTerrain),
                earth=_body_angles(earth[0], earth[1], earth[2], horizon, req.useTerrain),
            )
        )
        t += step

    def next_set(body: str) -> str | None:
        for a, b in zip(samples, samples[1:]):
            if getattr(a, body).visible and not getattr(b, body).visible:
                return b.utc
        return None

    n = max(len(samples), 1)
    return EphemerisResponse(
        site=LatLon(latDeg=lat, lonDeg=lon),
        samples=samples,
        horizon=horizon if req.useTerrain else None,
        summary=EphemerisSummary(
            sunlitFraction=sum(s.sun.visible for s in samples) / n,
            earthVisibleFraction=sum(s.earth.visible for s in samples) / n,
            nextSunsetUtc=next_set("sun"),
            nextEarthsetUtc=next_set("earth"),
        ),
    )


# Re-export for callers that need the constant
__all__ = ["compute", "MOON_RADIUS_KM"]
