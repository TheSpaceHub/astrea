"""Sun and Earth as seen from a lunar site.

Primary: Skyfield + DE440s / MOON_ME (NAIF kernels installed ahead of time, see kernels.py).
Optional fallback: JPL Horizons API when the kernels are missing, only if the environment
sets LUNAR_HORIZONS_FALLBACK=1 (one HTTP request per body per sample: slow, for local use).
Otherwise missing kernels raise KernelsMissing (503) and times outside the ephemeris
coverage raise OutOfCoverage (422), checked before any work is done.

Terrain: optional precomputed skylines + DEM height when LOLA data is present
(see dem.py, terrain.py, pipeline/steps/04_horizons.py).
"""
from __future__ import annotations

import os
from datetime import timedelta

from ..models import (
    BodyAngles,
    EphemerisRequest,
    EphemerisResponse,
    EphemerisSample,
    EphemerisSummary,
    Horizon,
    LatLon,
) 
from . import horizons_client, skyfield_eph
from .angular import is_body_visible
from .dem import observer_elevation_m
from .kernels import KernelsMissing, check_coverage
from .terrain import load_horizon
from .timeutil import format_utc, parse_utc

MAX_SAMPLES = 5000


def _sighting(utc, lat_deg: float, lon_deg: float, height_m: float):
    """((sun_az, sun_el, sun_range), (earth_az, earth_el, earth_range))."""
    try:
        sun, earth = skyfield_eph.observe_from_site(utc, lat_deg, lon_deg, height_m)
    except KernelsMissing:
        if os.environ.get("LUNAR_HORIZONS_FALLBACK") != "1":
            raise
        return horizons_client.observe_from_site(utc, lat_deg, lon_deg, height_m)
    return (sun.az_deg, sun.el_deg, sun.range_km), (earth.az_deg, earth.el_deg, earth.range_km)


def _body_angles(
    body: str,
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
        visible=is_body_visible(el, az, range_km, body, horizon, use_terrain),
    )


def compute(req: EphemerisRequest) -> EphemerisResponse:
    start, end = parse_utc(req.startUtc), parse_utc(req.endUtc)
    check_coverage(start, end)
    lat, lon = req.site.latDeg, req.site.lonDeg
    # DEM height (when LOLA is on disk) + antenna/panel height above the surface.
    height_m = observer_elevation_m(lat, lon, req.heightM)

    horizon: Horizon | None = None
    if req.useTerrain:
        horizon = load_horizon(lat, lon)

    samples: list[EphemerisSample] = []
    t = start
    step = timedelta(minutes=req.stepMinutes)
    while t <= end and len(samples) < MAX_SAMPLES:
        sun, earth = _sighting(t, lat, lon, height_m)
        samples.append(
            EphemerisSample(
                utc=format_utc(t),
                sun=_body_angles("sun", sun[0], sun[1], sun[2], horizon, req.useTerrain),
                earth=_body_angles("earth", earth[0], earth[1], earth[2], horizon, req.useTerrain),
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
