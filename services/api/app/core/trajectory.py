"""Earth launch site → lunar landing site.

Public entry: `compute(TrajectoryRequest) -> TrajectoryResponse` (contract-stable).

What is already real
--------------------
- Moon position at arrival: DE440 via `bodies.moon_position_at`
- Spacecraft dry/propellant/Isp from `packages/catalog` + rocket-equation helpers
- Launch site: web fixes Kennedy Space Center; API accepts any geodetic lat/lon

What the next person implements
-------------------------------
Fill in `trajectory_solver.solve_earth_to_moon` (Lambert / patched conics, then
optional RK45). When that stops raising `NotImplementedError`, `compute` will
use it automatically. Until then we draw a placeholder chord so Plan still works.

Do not change the response schema. Keep `solver` string updated
(`"placeholder"` | `"patched-conic"` | `"lambert+rk"` | …).
"""
from __future__ import annotations

import math
from datetime import timedelta

from fastapi import HTTPException

from ..models import TrajectoryEvent, TrajectoryPoint, TrajectoryRequest, TrajectoryResponse
from .bodies import moon_position_at
from .spacecraft import load_spacecraft, max_delta_v_km_s, propellant_for_delta_v_km_s
from .timeutil import format_utc, parse_utc
from . import trajectory_solver

# Default coast time used by the placeholder (and a reasonable first guess for Lambert).
DEFAULT_TOF_S = 3 * 86400.0
N_POINTS = 60
EARTH_RADIUS_KM = 6378.137

# Kennedy Space Center — documented default; Plan page sends these explicitly.
KSC_LAT_DEG = 28.573
KSC_LON_DEG = -80.649


def geodetic_to_ecef_km(lat_deg: float, lon_deg: float, height_m: float = 0.0) -> tuple[float, float, float]:
    """Spherical Earth ECEF (km). Good enough until a real ECI+GMST rotation is added."""
    lat, lon = math.radians(lat_deg), math.radians(lon_deg)
    r = EARTH_RADIUS_KM + height_m / 1000.0
    return (
        r * math.cos(lat) * math.cos(lon),
        r * math.cos(lat) * math.sin(lon),
        r * math.sin(lat),
    )


def _placeholder_transfer(
    req: TrajectoryRequest,
    dep,
    craft,
) -> TrajectoryResponse:
    """Drawable stand-in: ease chord from launch ECEF toward the real Moon at arrival."""
    tof_s = DEFAULT_TOF_S
    arr = dep + timedelta(seconds=tof_s)
    target = moon_position_at(arr)
    start = geodetic_to_ecef_km(req.launch.latDeg, req.launch.lonDeg)

    def pos(u: float) -> list[float]:
        s = u * u * (3 - 2 * u)
        bulge = 60_000.0 * math.sin(math.pi * u)
        p = [start[i] + (target[i] - start[i]) * s for i in range(3)]
        p[2] += bulge
        return p

    points: list[TrajectoryPoint] = []
    for i in range(N_POINTS + 1):
        u = i / N_POINTS
        p, q = pos(u), pos(min(u + 1e-3, 1.0))
        dt = 1e-3 * tof_s
        points.append(
            TrajectoryPoint(
                tS=round(u * tof_s, 1),
                posKm=tuple(round(v, 2) for v in p),
                velKmS=tuple(round((q[k] - p[k]) / dt, 4) for k in range(3)),
            )
        )

    # Rough LEO→TLI→LOI budget so feasibility is not always True.
    total_dv = 5.9
    prop_used = propellant_for_delta_v_km_s(craft, total_dv)
    feasible = prop_used <= craft.propellantMassKg + 1e-6

    return TrajectoryResponse(
        departureUtc=format_utc(dep),
        arrivalUtc=format_utc(arr),
        points=points,
        events=[
            TrajectoryEvent(name="launch", tS=0),
            TrajectoryEvent(name="parking_orbit", tS=900),
            TrajectoryEvent(name="tli", tS=5400),
            TrajectoryEvent(name="loi", tS=tof_s - 7200),
            TrajectoryEvent(name="descent", tS=tof_s - 1800),
            TrajectoryEvent(name="landing", tS=tof_s),
        ],
        moonPosAtArrivalKm=tuple(round(v, 2) for v in target),
        totalDeltaVKmS=round(total_dv, 3),
        propellantUsedKg=round(prop_used, 1),
        feasible=feasible,
        solver="placeholder",
    )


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
            tof_s=DEFAULT_TOF_S,
        )
    except NotImplementedError:
        return _placeholder_transfer(req, dep, craft)

    prop_used = propellant_for_delta_v_km_s(craft, sol.total_delta_v_km_s)
    feasible = prop_used <= craft.propellantMassKg + 1e-6 and sol.total_delta_v_km_s <= max_delta_v_km_s(craft) + 1e-9

    return TrajectoryResponse(
        departureUtc=format_utc(dep),
        arrivalUtc=format_utc(sol.arrival_utc),
        points=sol.points,
        events=sol.events,
        moonPosAtArrivalKm=tuple(round(v, 2) for v in sol.moon_pos_at_arrival_km),
        totalDeltaVKmS=round(sol.total_delta_v_km_s, 3),
        propellantUsedKg=round(prop_used, 1),
        feasible=feasible,
        solver=sol.solver,
    )
