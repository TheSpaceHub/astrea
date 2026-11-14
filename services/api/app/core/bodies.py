"""Moon and Sun around Earth (ECI J2000, km) for the space scene.

Uses the same DE440 / MOON_ME kernels as /ephemeris. Provides:
  - moonPosKm, sunPosKm: geometric Earth-centred ICRF/J2000 positions
  - moonQuat: rotation MOON_ME -> J2000 as (x, y, z, w)
"""
from __future__ import annotations

from datetime import datetime

from ..models import BodiesRequest, BodiesResponse, BodiesSample
from . import skyfield_eph
from .kernels import OutOfCoverage, check_coverage
from .rotations import matrix_to_quat_xyzw
from .timeutil import parse_utc


def _state_at(utc: datetime) -> tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float, float]]:
    """Return (moonPosKm, sunPosKm, moonQuat_xyzw)."""
    from skyfield.errors import EphemerisRangeError

    check_coverage(utc)
    ts, eph, _pc, frame, _name = skyfield_eph._engine()
    t = ts.from_datetime(utc)

    try:
        earth = eph["earth"].at(t)
        moon = eph["moon"].at(t)
        sun = eph["sun"].at(t)
    except EphemerisRangeError as e:
        raise OutOfCoverage(str(e)) from e
    # Barycentric ICRF difference ≈ geometric Earth-centred J2000 (good for the space scene).
    moon_pos = tuple(float(v) for v in (moon.position.km - earth.position.km))
    sun_pos = tuple(float(v) for v in (sun.position.km - earth.position.km))

    # Skyfield: rotation_at(t) rotates vectors FROM ICRF INTO the planetary frame
    # (it is what position.frame_xyz(frame) applies). The contract wants MOON_ME -> J2000,
    # so the quaternion is built from the transpose.
    R = frame.rotation_at(t)
    quat = matrix_to_quat_xyzw(R.T)
    return moon_pos, sun_pos, quat


def moon_position_at(utc: datetime) -> tuple[float, float, float]:
    """Earth-centred Moon position (km, J2000) — used by the trajectory placeholder."""
    moon_pos, _sun, _q = _state_at(utc)
    return moon_pos


def moon_position(days_since_j2000: float) -> tuple[float, float, float]:
    """Compat for trajectory.py: days since J2000 → Moon ECI km."""
    from datetime import timedelta, timezone

    from .timeutil import J2000

    utc = J2000 + timedelta(days=days_since_j2000)
    if utc.tzinfo is None:
        utc = utc.replace(tzinfo=timezone.utc)
    return moon_position_at(utc)


def compute(req: BodiesRequest) -> BodiesResponse:
    out: list[BodiesSample] = []
    for utc_s in req.utc:
        utc = parse_utc(utc_s)
        moon_pos, sun_pos, quat = _state_at(utc)
        out.append(
            BodiesSample(
                utc=utc_s,
                moonPosKm=tuple(round(v, 3) for v in moon_pos),
                sunPosKm=tuple(round(v, 1) for v in sun_pos),
                moonQuat=tuple(round(v, 6) for v in quat),  # type: ignore[arg-type]
            )
        )
    return BodiesResponse(samples=out)
