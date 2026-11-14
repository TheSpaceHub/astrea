"""Earth launch site -> lunar landing site.

Uses `targeting.solve`: the launch window nearest `departureUtc`, a numerically integrated
translunar path whose TLI burn is targeted so the lunar orbit passes over the landing site,
LOI, the lunar orbit, and a guided descent ending on the site. See targeting.py for the model.

PLACEHOLDER: `propellantUsedKg` and `feasible` are not computed yet (no vehicle check against
packages/catalog/src/spacecraft.json), so they are 0 and true; `solver` says so. `departureUtc`
in the response is the actual launch minute chosen inside the nearest window, which can differ
from the requested one. `totalDeltaVKmS` counts TLI, LOI and descent (from the parking orbit).
"""
import numpy as np
from fastapi import HTTPException

from ..models import TrajectoryEvent, TrajectoryPoint, TrajectoryRequest, TrajectoryResponse
from . import targeting
from .timeutil import format_utc, parse_utc

SOLVER = "dop853+newton-targeting (vehicle check not implemented)"


def compute(req: TrajectoryRequest) -> TrajectoryResponse:
    try:
        r = targeting.solve((req.launch.latDeg, req.launch.lonDeg), (req.landing.latDeg, req.landing.lonDeg),
                            parse_utc(req.departureUtc))
    except (ValueError, RuntimeError) as e:
        raise HTTPException(status_code=422, detail=str(e)) from e

    points: list[TrajectoryPoint] = []
    last_t = -1.0
    for leg in r.legs:
        for t, p, v in zip(leg.t_s, leg.pos, leg.vel):
            if t <= last_t:
                continue
            points.append(TrajectoryPoint(tS=round(float(t), 1), posKm=tuple(round(float(c), 3) for c in p),
                                          velKmS=tuple(round(float(c), 6) for c in v)))
            last_t = t

    def secs(d):
        return round((d - r.launch_t).total_seconds(), 1)

    events = [
        TrajectoryEvent(name="launch", tS=0.0),
        TrajectoryEvent(name="parking_orbit", tS=round(float(r.legs[0].t_s[-1]), 1)),
        TrajectoryEvent(name="tli", tS=secs(r.tli_t)),
        TrajectoryEvent(name="loi", tS=secs(r.loi_t)),
        TrajectoryEvent(name="descent", tS=secs(r.pdi_t)),
        TrajectoryEvent(name="landing", tS=secs(r.landing_t)),
    ]
    moon_at_landing = targeting.Moon(r.launch_t).pos(secs(r.landing_t))
    return TrajectoryResponse(
        departureUtc=format_utc(r.launch_t), arrivalUtc=format_utc(r.landing_t), points=points, events=events,
        moonPosAtArrivalKm=tuple(round(float(c), 2) for c in np.asarray(moon_at_landing)),
        totalDeltaVKmS=round(r.total_dv_kms, 4), propellantUsedKg=0.0, feasible=True, solver=SOLVER,
    )
