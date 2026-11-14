"""Sun and Earth as seen from a lunar site.

Primary: Skyfield + DE440s / MOON_ME (auto-downloaded NAIF kernels).
Fallback: JPL Horizons API if kernels cannot be loaded (network required).
No analytic toy model.

Terrain: optional precomputed skylines + DEM height when LOLA data is present
(see dem.py, terrain.py, pipeline/steps/04_horizons.py).
"""
from __future__ import annotations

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
from .kernels import kernels_present
from .terrain import load_horizon
from .timeutil import format_utc, parse_utc

MAX_SAMPLES = 5000


def _sighting(utc, lat_deg: float, lon_deg: float, height_m: float):
    """((sun_az, sun_el, sun_range), (earth_az, earth_el, earth_range))."""
    try:
        if not kernels_present():
            skyfield_eph.ensure_ready()
        sun, earth = skyfield_eph.observe_from_site(utc, lat_deg, lon_deg, height_m)
        return (sun.az_deg, sun.el_deg, sun.range_km), (earth.az_deg, earth.el_deg, earth.range_km)
    except Exception:
        # Kernels missing/corrupt or Skyfield frame error → Horizons (NASA SSD).
        return horizons_client.observe_from_site(utc, lat_deg, lon_deg, height_m)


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
