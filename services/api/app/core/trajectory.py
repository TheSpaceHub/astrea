"""Earth launch site -> lunar landing site.

Public entry: `compute(TrajectoryRequest) -> TrajectoryResponse` (contract-stable).

The transfer comes from `trajectory_solver.solve_earth_to_moon` (targeted trajectory onto the
landing site, see targeting.py). Feasibility uses the rocket equation with the requested
spacecraft (`spacecraft.py`, masses from the catalog plus overrides).

Notes on the response:
  - `departureUtc` is the actual launch minute inside the window nearest the requested time.
  - `totalDeltaVKmS` counts TLI, LOI and descent, i.e. from the parking orbit; reaching orbit
    is the launch vehicle's job and is not included.
  - `feasible` is false when the spacecraft cannot provide that delta-v; `propellantUsedKg` is
    then the propellant the rocket equation asks for, which exceeds what the spacecraft carries.
"""
from __future__ import annotations

from fastapi import HTTPException

from ..models import TrajectoryRequest, TrajectoryResponse
from . import trajectory_solver
from .spacecraft import load_spacecraft, max_delta_v_km_s, propellant_for_delta_v_km_s
from .timeutil import format_utc, parse_utc


def compute(req: TrajectoryRequest) -> TrajectoryResponse:
    dep = parse_utc(req.departureUtc)
    try:
        craft = load_spacecraft(req.spacecraftId, req.overrides)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e

    try:
        sol = trajectory_solver.solve_earth_to_moon(
            launch_lat_deg=req.launch.latDeg,
            launch_lon_deg=req.launch.lonDeg,
            landing_lat_deg=req.landing.latDeg,
            landing_lon_deg=req.landing.lonDeg,
            departure_utc=dep,
            craft=craft,
        )
    except (ValueError, RuntimeError) as e:
        raise HTTPException(status_code=422, detail=str(e)) from e

    prop_used = propellant_for_delta_v_km_s(craft, sol.total_delta_v_km_s)
    feasible = prop_used <= craft.propellantMassKg + 1e-6 and sol.total_delta_v_km_s <= max_delta_v_km_s(craft) + 1e-9

    return TrajectoryResponse(
        departureUtc=format_utc(sol.departure_utc),
        arrivalUtc=format_utc(sol.arrival_utc),
        points=sol.points,
        events=sol.events,
        moonPosAtArrivalKm=tuple(round(v, 2) for v in sol.moon_pos_at_arrival_km),
        totalDeltaVKmS=round(sol.total_delta_v_km_s, 3),
        propellantUsedKg=round(prop_used, 1),
        feasible=feasible,
        solver=sol.solver,
    )
