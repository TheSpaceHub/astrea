"""Earth -> Moon transfer solver behind `trajectory.compute`.

Delegates to `targeting.solve`: launch window nearest the requested departure, parking orbit,
translunar leg integrated under Earth + Moon gravity with the TLI burn targeted (B-plane, damped least squares) so the lunar
orbit passes over the landing site, LOI, the lunar orbit, and a guided descent ending on the
site. The Moon comes from `bodies` (DE440). See targeting.py for the model and its limits.

Raises ValueError / RuntimeError when no launch window or no converged transfer exists;
`trajectory.compute` turns those into a 422.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

import numpy as np

from ..models import TrajectoryEvent, TrajectoryPoint
from . import targeting
from .spacecraft import Spacecraft

SOLVER = "dop853+bplane-lm"


@dataclass(frozen=True)
class TransferSolution:
    departure_utc: datetime
    arrival_utc: datetime
    points: list[TrajectoryPoint]
    events: list[TrajectoryEvent]
    moon_pos_at_arrival_km: tuple[float, float, float]
    total_delta_v_km_s: float
    solver: str


def solve_earth_to_moon(
    *,
    launch_lat_deg: float,
    launch_lon_deg: float,
    landing_lat_deg: float,
    landing_lon_deg: float,
    departure_utc: datetime,
    craft: Spacecraft,
    tof_s: float | None = None,
) -> TransferSolution:
    """Targeted transfer in ECI J2000, from launch to touchdown on the landing site.

    `departure_utc` picks the nearest launch window; the solution's `departure_utc` is the actual
    launch minute inside it, and point/event times are seconds after that. `arrival_utc` is the
    touchdown time. `tof_s` and `craft` are accepted for the stable signature: the transfer time
    comes from the window and targeting, and feasibility is checked by the caller.
    """
    r = targeting.solve((launch_lat_deg, launch_lon_deg), (landing_lat_deg, landing_lon_deg), departure_utc)

    points: list[TrajectoryPoint] = []
    last_t = -1.0
    for leg in r.legs:
        for t, p, v in zip(leg.t_s, leg.pos, leg.vel):
            if t <= last_t:
                continue
            points.append(TrajectoryPoint(tS=round(float(t), 1), posKm=tuple(round(float(c), 3) for c in p),
                                          velKmS=tuple(round(float(c), 6) for c in v)))
            last_t = t

    def secs(d: datetime) -> float:
        return round((d - r.launch_t).total_seconds(), 1)

    events = [
        TrajectoryEvent(name="launch", tS=0.0),
        TrajectoryEvent(name="parking_orbit", tS=round(float(r.legs[0].t_s[-1]), 1)),
        TrajectoryEvent(name="tli", tS=secs(r.tli_t)),
        TrajectoryEvent(name="loi", tS=secs(r.loi_t)),
        TrajectoryEvent(name="descent", tS=secs(r.pdi_t)),
        TrajectoryEvent(name="landing", tS=secs(r.landing_t)),
    ]
    moon = np.asarray(targeting.Moon.cached(r.launch_t).pos(secs(r.landing_t)))
    return TransferSolution(
        departure_utc=r.launch_t,
        arrival_utc=r.landing_t,
        points=points,
        events=events,
        moon_pos_at_arrival_km=tuple(float(c) for c in moon),
        total_delta_v_km_s=r.total_dv_kms,
        solver=SOLVER,
    )
