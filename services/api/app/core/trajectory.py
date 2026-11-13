"""Earth launch site -> lunar landing site.

PLACEHOLDER: a smooth curve from Earth to where the Moon will be after a fixed 3-day
flight, with made-up delta-v. W3 replaces `compute` with a real solver, in this order:
  1. patched conics / Lambert arc to the Moon's future position (instant, good enough to draw)
  2. refine by integrating Earth + Moon gravity (RK45) and correcting the TLI burn
  3. rocket-equation check of the selected spacecraft -> `feasible`, `propellantUsedKg`
Spacecraft data: packages/catalog/src/spacecraft.json. Keep the signature and return type.
"""
import math
from datetime import timedelta

from ..models import TrajectoryEvent, TrajectoryPoint, TrajectoryRequest, TrajectoryResponse
from .bodies import moon_position
from .timeutil import days_since_j2000, format_utc, parse_utc

TOF_S = 3 * 86400.0
N = 60


def compute(req: TrajectoryRequest) -> TrajectoryResponse:
    dep = parse_utc(req.departureUtc)
    arr = dep + timedelta(seconds=TOF_S)
    target = moon_position(days_since_j2000(arr))
    lat, lon = math.radians(req.launch.latDeg), math.radians(req.launch.lonDeg)
    start = (6378.137 * math.cos(lat) * math.cos(lon), 6378.137 * math.cos(lat) * math.sin(lon), 6378.137 * math.sin(lat))

    def pos(u: float):
        s = u * u * (3 - 2 * u)  # ease in/out along the chord, plus a sideways bulge
        bulge = 60_000.0 * math.sin(math.pi * u)
        p = [start[i] + (target[i] - start[i]) * s for i in range(3)]
        p[2] += bulge
        return p

    points = []
    for i in range(N + 1):
        u = i / N
        p, q = pos(u), pos(min(u + 1e-3, 1.0))
        dt = 1e-3 * TOF_S
        points.append(TrajectoryPoint(tS=round(u * TOF_S, 1), posKm=tuple(round(v, 2) for v in p),
                                      velKmS=tuple(round((q[k] - p[k]) / dt, 4) for k in range(3))))
    return TrajectoryResponse(
        departureUtc=format_utc(dep), arrivalUtc=format_utc(arr), points=points,
        events=[TrajectoryEvent(name="launch", tS=0), TrajectoryEvent(name="tli", tS=5400),
                TrajectoryEvent(name="loi", tS=TOF_S - 7200), TrajectoryEvent(name="landing", tS=TOF_S)],
        moonPosAtArrivalKm=tuple(round(v, 2) for v in target),
        totalDeltaVKmS=5.9, propellantUsedKg=0.0, feasible=True, solver="placeholder",
    )
