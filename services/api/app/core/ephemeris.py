"""Sun and Earth as seen from a lunar site.

PLACEHOLDER PHYSICS. The numbers have the right shape (a slow circling Sun, a nearly
fixed, librating Earth) but are NOT accurate. Workstream W3 replaces the body of
`compute` with SPICE or Skyfield (kernels in services/api/kernels/) and the terrain
skyline produced by pipeline/. Keep the signature and the return type.
"""
import math
from datetime import timedelta

from ..models import (BodyAngles, EphemerisRequest, EphemerisResponse, EphemerisSample,
                      EphemerisSummary, LatLon)
from .timeutil import days_since_j2000, format_utc, parse_utc

SYNODIC = 29.530589
AU_KM = 149_597_870.7


def compute(req: EphemerisRequest) -> EphemerisResponse:
    start, end = parse_utc(req.startUtc), parse_utc(req.endUtc)
    colat = math.radians(90 - abs(req.site.latDeg))
    samples: list[EphemerisSample] = []
    t = start
    while t <= end and len(samples) < 5000:
        d = days_since_j2000(t)
        phase = 2 * math.pi * (d % SYNODIC) / SYNODIC
        sun_el = math.degrees(math.asin(math.sin(colat) * math.cos(phase))) + 1.54 * math.sin(2 * math.pi * d / 346.6)
        sun_az = math.degrees(phase) % 360
        earth_el = math.degrees(colat) * math.cos(math.radians(req.site.lonDeg)) + 6.7 * math.sin(2 * math.pi * d / 27.21)
        earth_az = (360 - req.site.lonDeg + 7.9 * math.sin(2 * math.pi * d / 27.55)) % 360
        samples.append(EphemerisSample(
            utc=format_utc(t),
            sun=BodyAngles(azDeg=round(sun_az, 3), elDeg=round(sun_el, 3), rangeKm=AU_KM, visible=sun_el > 0),
            earth=BodyAngles(azDeg=round(earth_az, 3), elDeg=round(earth_el, 3), rangeKm=384_400.0, visible=earth_el > 0),
        ))
        t += timedelta(minutes=req.stepMinutes)

    def next_set(body: str):
        for a, b in zip(samples, samples[1:]):
            if getattr(a, body).visible and not getattr(b, body).visible:
                return b.utc
        return None

    n = max(len(samples), 1)
    return EphemerisResponse(
        site=LatLon(latDeg=req.site.latDeg, lonDeg=req.site.lonDeg),
        samples=samples,
        horizon=None,  # W3 + W4: terrain skyline goes here
        summary=EphemerisSummary(
            sunlitFraction=sum(s.sun.visible for s in samples) / n,
            earthVisibleFraction=sum(s.earth.visible for s in samples) / n,
            nextSunsetUtc=next_set("sun"),
            nextEarthsetUtc=next_set("earth"),
        ),
    )
