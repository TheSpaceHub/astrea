"""Real Earth→Moon transfer solver — TO BE IMPLEMENTED (next owner).

Called from `trajectory.compute`. Keep the return shape stable.

Suggested order (also in services/api/README.md):
  1. Patched conics + Lambert from LEO / TLI to the Moon's position at arrival
     (`moon_position_at(arrival_utc)` from bodies.py — already DE440).
  2. Optional: RK45 under Earth+Moon gravity, correct TLI.
  3. Sum impulsive Δv; `spacecraft.propellant_for_delta_v_km_s` + `feasible`.

Launch site on the web is fixed at Kennedy (28.573°N, 80.649°W); the API still
accepts any geodetic `launch` LatLon.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from ..models import TrajectoryEvent, TrajectoryPoint
from .spacecraft import Spacecraft


@dataclass(frozen=True)
class TransferSolution:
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
    """Return a physical transfer in ECI J2000.

    Raise `NotImplementedError` until Lambert / patched conics lands.
    `trajectory.compute` catches that and falls back to the drawable placeholder.
    """
    raise NotImplementedError(
        "trajectory_solver.solve_earth_to_moon: implement Lambert/patched-conic "
        "transfer here. Use bodies.moon_position_at for the Moon at arrival and "
        "spacecraft.propellant_for_delta_v_km_s for mass."
    )
