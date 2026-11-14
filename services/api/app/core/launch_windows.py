"""Launch windows on Earth for a chosen lunar landing site, worked out backwards.

No lunar constraints: any site at any landing time is accepted (lighting, Earth visibility
and terrain are chosen elsewhere). Chain:
  1. landing time   <- given by the caller
  2. arrival time   <- landing time - time spent in lunar orbit before descent
  3. Moon direction <- Moon position at arrival (RA, declination)
  4. TLI point      <- opposite the Moon's arrival direction (half-ellipse transfer: perigee at
                       TLI, apogee at the Moon), about `transferDays` before arrival
  5. parking orbit  <- the plane through Earth's centre, the launch pad and the Moon's arrival
                       direction. Its inclination follows; the launch azimuth must be inside the
                       pad's range-safety limits.
  6. launch time    <- the moments that plane passes over the pad AND the parking-orbit coast
                       (whole laps allowed) reaches the TLI point at about the right time.

Model limits (all deliberate, first-order):
  - Earth orientation is GMST only (no precession/nutation since J2000, about 0.3 deg by 2027).
  - The transfer is a two-body half ellipse; the Moon's gravity and the small TLI lead angle
    are ignored. Good to a few degrees and tens of minutes, not to seconds.
  - Azimuth is inertial; Earth's rotation shifts the real flight azimuth by a few degrees.
  - The Moon position comes from `bodies.moon_position`, which is still PLACEHOLDER physics.
    This module gets more accurate as soon as W3 replaces it with SPICE / Skyfield; nothing
    here needs to change.

Run it from services/api:
    python -m app.core.launch_windows --landing=-89.45,-137.0 --time 2027-03-15T12:00:00Z
(use `=` before a negative latitude so it is not read as a flag)
"""
from __future__ import annotations

import argparse
import math
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta

from .bodies import moon_position
from .timeutil import days_since_j2000, format_utc, parse_utc

MU_EARTH = 398_600.4418
R_EARTH = 6378.137
F_EARTH = 1 / 298.257223563
KENNEDY = (28.573, -80.649)


@dataclass
class Options:
    """Defaults are Apollo-like. All times in hours unless the name says otherwise."""
    lunarOrbitStayH: float = 24.0
    transferDays: float = 3.0
    transferToleranceH: float = 6.0
    azimuthMinDeg: float = 35.0
    azimuthMaxDeg: float = 120.0
    parkingAltitudeKm: float = 185.0
    ascentMin: float = 12.0
    ascentDownrangeDeg: float = 15.0
    coastMinH: float = 1.5
    coastMaxH: float = 4.5
    scanStepMinutes: float = 1.0


@dataclass
class Window:
    openUtc: str
    closeUtc: str
    bestUtc: str
    azimuthDeg: float
    inclinationDeg: float
    tliUtc: str
    parkingCoastH: float
    transferH: float


@dataclass
class Opportunity:
    landingUtc: str
    arrivalUtc: str
    nominalTliUtc: str
    moonRaDeg: float
    moonDecDeg: float
    moonRangeKm: float
    tliDeltaVKmS: float
    lunarOrbitInclinationMinDeg: float
    freeReturnPossible: bool
    windows: list[Window] = field(default_factory=list)


def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _norm(a):
    n = math.sqrt(_dot(a, a))
    return (a[0] / n, a[1] / n, a[2] / n)


def _rotate(v, axis, ang):
    """Rodrigues rotation of v about unit `axis` by `ang` radians."""
    c, s = math.cos(ang), math.sin(ang)
    kxv, kdv = _cross(axis, v), _dot(axis, v)
    return tuple(v[i] * c + kxv[i] * s + axis[i] * kdv * (1 - c) for i in range(3))


def gmst_rad(t: datetime) -> float:
    d = days_since_j2000(t)
    return math.radians((280.46061837 + 360.98564736629 * d) % 360.0)


def site_eci_unit(lat_deg: float, lon_deg: float, t: datetime):
    """Unit vector from Earth's centre to a geodetic site, in ECI (GMST rotation only)."""
    lat, lon = math.radians(lat_deg), math.radians(lon_deg)
    e2 = F_EARTH * (2 - F_EARTH)
    n = R_EARTH / math.sqrt(1 - e2 * math.sin(lat) ** 2)
    x = n * math.cos(lat) * math.cos(lon)
    y = n * math.cos(lat) * math.sin(lon)
    z = n * (1 - e2) * math.sin(lat)
    g = gmst_rad(t)
    return _norm((x * math.cos(g) - y * math.sin(g), x * math.sin(g) + y * math.cos(g), z))


def plane_through(site_u, moon_u):
    """Prograde orbit plane through Earth's centre, the site and the Moon direction.

    Returns (normal, azimuth_deg, inclination_deg). Azimuth is the inertial direction of
    motion over the site, clockwise from north. None if site and Moon are (anti)parallel.
    """
    n = _cross(site_u, moon_u)
    if _dot(n, n) < 1e-12:
        return None
    n = _norm(n)
    if n[2] < 0:
        n = (-n[0], -n[1], -n[2])
    vel = _cross(n, site_u)
    east = _norm(_cross((0.0, 0.0, 1.0), site_u))
    north = _cross(site_u, east)
    az = math.degrees(math.atan2(_dot(vel, east), _dot(vel, north))) % 360.0
    inc = math.degrees(math.acos(max(-1.0, min(1.0, n[2]))))
    return n, az, inc


def tli_delta_v_kms(parking_alt_km: float, apogee_km: float) -> float:
    """Circular parking orbit -> ellipse with apogee at the Moon's distance (vis-viva)."""
    r0 = R_EARTH + parking_alt_km
    v_circ = math.sqrt(MU_EARTH / r0)
    v_peri = math.sqrt(MU_EARTH * (2 / r0 - 2 / (r0 + apogee_km)))
    return v_peri - v_circ


@dataclass
class LaunchState:
    """Geometry of one launch minute: parking-orbit plane, insertion point and coast to TLI."""
    site_u: tuple
    normal: tuple
    azimuth_deg: float
    inclination_deg: float
    insertion_u: tuple
    coast_s: float
    tli_t: datetime
    tli_u: tuple


def launch_state(launch: tuple[float, float], moon_u, t: datetime, o: Options) -> LaunchState | None:
    """Launch at `t` into the plane containing the Moon direction `moon_u`, or None if not allowed.

    None when the azimuth is outside the range-safety limits or no whole number of parking laps
    fits the coast limits. TLI happens opposite `moon_u`.
    """
    site_u = site_eci_unit(launch[0], launch[1], t)
    p = plane_through(site_u, moon_u)
    if not p:
        return None
    n, az, inc = p
    if not o.azimuthMinDeg <= az <= o.azimuthMaxDeg:
        return None
    tli_dir = (-moon_u[0], -moon_u[1], -moon_u[2])
    omega = math.sqrt(MU_EARTH / (R_EARTH + o.parkingAltitudeKm) ** 3)
    insertion = _rotate(site_u, n, math.radians(o.ascentDownrangeDeg))
    theta = math.atan2(_dot(n, _cross(insertion, tli_dir)), _dot(insertion, tli_dir)) % (2 * math.pi)
    coast = theta / omega
    while coast < o.coastMinH * 3600:
        coast += 2 * math.pi / omega
    if coast > o.coastMaxH * 3600:
        return None
    tli_t = t + timedelta(minutes=o.ascentMin) + timedelta(seconds=coast)
    return LaunchState(site_u, n, az, inc, insertion, coast, tli_t, _rotate(insertion, n, omega * coast))


def windows_for_landing(launch: tuple[float, float], landing: tuple[float, float],
                        landing_t: datetime, o: Options) -> Opportunity:
    arrival = landing_t - timedelta(hours=o.lunarOrbitStayH)
    nominal_tli = arrival - timedelta(days=o.transferDays)
    moon = moon_position(days_since_j2000(arrival))
    moon_r = math.sqrt(_dot(moon, moon))
    mu = _norm(moon)

    tol = timedelta(hours=o.transferToleranceH)
    ascent = timedelta(minutes=o.ascentMin)
    t0 = nominal_tli - tol - ascent - timedelta(hours=o.coastMaxH)
    t1 = nominal_tli + tol - ascent - timedelta(hours=o.coastMinH)

    valid: list[tuple[datetime, float, float, datetime, float]] = []
    t = t0
    step = timedelta(minutes=o.scanStepMinutes)
    while t <= t1:
        st = launch_state(launch, mu, t, o)
        if st and abs(st.tli_t - nominal_tli) <= tol:
            valid.append((t, st.azimuth_deg, st.inclination_deg, st.tli_t, st.coast_s))
        t += step

    windows: list[Window] = []
    group: list = []
    for item in valid + [None]:
        if item and (not group or item[0] - group[-1][0] <= step * 1.5):
            group.append(item)
            continue
        if group:
            best = min(group, key=lambda g: abs(g[1] - 90.0))
            windows.append(Window(
                openUtc=format_utc(group[0][0]), closeUtc=format_utc(group[-1][0]), bestUtc=format_utc(best[0]),
                azimuthDeg=round(best[1], 2), inclinationDeg=round(best[2], 2), tliUtc=format_utc(best[3]),
                parkingCoastH=round(best[4] / 3600, 4), transferH=round((arrival - best[3]).total_seconds() / 3600, 2)))
        group = [item] if item else []

    return Opportunity(
        landingUtc=format_utc(landing_t), arrivalUtc=format_utc(arrival), nominalTliUtc=format_utc(nominal_tli),
        moonRaDeg=round(math.degrees(math.atan2(mu[1], mu[0])) % 360, 3),
        moonDecDeg=round(math.degrees(math.asin(mu[2])), 3),
        moonRangeKm=round(moon_r, 1),
        tliDeltaVKmS=round(tli_delta_v_kms(o.parkingAltitudeKm, moon_r), 3),
        lunarOrbitInclinationMinDeg=round(abs(landing[0]), 2),
        freeReturnPossible=abs(landing[0]) <= 25.0,
        windows=windows,
    )


def find_launch_windows(launch: tuple[float, float], landing: tuple[float, float],
                        landing_utc: str, o: Options | None = None) -> Opportunity:
    """Launch windows from `launch` for a landing at `landing` at `landing_utc`.

    `launch` and `landing` are (latDeg, lonDeg): geodetic on Earth, selenographic on the Moon.
    """
    return windows_for_landing(launch, landing, parse_utc(landing_utc), o or Options())


def _pair(s: str) -> tuple[float, float]:
    a, b = s.split(",")
    return float(a), float(b)


def _iso(s: str) -> str:
    return s if "T" in s else s + "T00:00:00Z"


def main() -> None:
    ap = argparse.ArgumentParser(description="Launch windows for a lunar landing site and time (worked backwards).")
    ap.add_argument("--launch", type=_pair, default=KENNEDY, help="lat,lon of the launch pad (default Kennedy)")
    ap.add_argument("--landing", type=_pair, required=True, help="lat,lon of the lunar landing site, e.g. --landing=-89.45,-137")
    ap.add_argument("--time", required=True, help="landing time, UTC date or ISO time")
    args = ap.parse_args()

    op = find_launch_windows(args.launch, args.landing, _iso(args.time))
    print(f"landing {op.landingUtc}  arrival {op.arrivalUtc}  Moon dec {op.moonDecDeg:+.1f} deg  "
          f"TLI dv {op.tliDeltaVKmS:.2f} km/s  free return {'yes' if op.freeReturnPossible else 'no'}")
    if not op.windows:
        print("   no launch window inside the azimuth limits")
    for w in op.windows:
        print(f"   launch {w.openUtc} .. {w.closeUtc}  best {w.bestUtc}  az {w.azimuthDeg:6.1f}  "
              f"incl {w.inclinationDeg:5.1f}  TLI {w.tliUtc}  coast {w.parkingCoastH:.1f} h  transfer {w.transferH:.1f} h")


if __name__ == "__main__":
    main()


__all__ = ["Options", "Window", "Opportunity", "find_launch_windows", "windows_for_landing", "plane_through",
           "site_eci_unit", "gmst_rad", "tli_delta_v_kms", "asdict"]
