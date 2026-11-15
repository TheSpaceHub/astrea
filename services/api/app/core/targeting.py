"""Full Earth-to-surface trajectory that lands on a chosen lunar site.

Legs, in order (all in ECI J2000, km, km/s):
  ascent        pad -> parking-orbit insertion. Smooth kinematic path, not a rocket model.
  parking orbit circular two-body coast to the TLI point (from launch_windows).
  translunar    numerically integrated under Earth + Moon gravity. The TLI burn (3D vector)
                is solved by Newton iteration so that perilune lands on the target point:
                `perilune_alt_km` above the Moon, in the plane that contains the landing site
                at the landing time (so the lunar orbit passes over the site).
  LOI           instant burn at perilune that circularises the orbit.
  lunar orbit   integrated until the pass from which powered descent reaches the site.
  descent       guided path in the plane of start point and site: cubic radius and angle
                profiles that end exactly on the site at rest relative to the surface.

The Moon's position and orientation come only from `bodies` (moon_position, moonQuat); this
module treats them as exact. Burns are instant except the descent. Lunar gravity is a point
mass. The Sun's gravity is not included.
"""
from __future__ import annotations

import math
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timedelta

import numpy as np
from scipy.integrate import solve_ivp
from scipy.interpolate import CubicSpline
from scipy.optimize import brentq

from ..models import BodiesRequest
from . import bodies
from . import dop853
from .dop853 import _ppoly
from . import launch_windows as lw
from .timeutil import days_since_j2000, format_utc

MU_E = lw.MU_EARTH
MU_M = 4902.800066
R_M = 1737.4
R_E = lw.R_EARTH
OMEGA_EARTH = 7.2921159e-5


@dataclass
class TargetingOptions:
    perilune_alt_km: float = 100.0
    min_lunar_stay_h: float = 20.0
    descent_s: float = 720.0
    landing_height_m: float = 0.0
    tol_km: float = 0.05
    max_iter: int = 40
    outer_iter: int = 4
    rtol: float = 1e-11
    atol: float = 1e-7
    max_transfer_days: float = 6.0


@dataclass
class Leg:
    name: str
    t_s: np.ndarray
    pos: np.ndarray
    vel: np.ndarray


@dataclass
class Result:
    launch_t: datetime
    tli_t: datetime
    loi_t: datetime
    pdi_t: datetime
    landing_t: datetime
    tli_dv: np.ndarray
    loi_dv_kms: float
    descent_dv_kms: float
    perilune_alt_km: float
    perilune_plane_error_deg: float
    landing_error_m: float
    iterations: int
    launch_azimuth_deg: float
    legs: list[Leg] = field(default_factory=list)

    @property
    def total_dv_kms(self) -> float:
        return float(np.linalg.norm(self.tli_dv)) + self.loi_dv_kms + self.descent_dv_kms


class Moon:
    """Moon position, velocity and orientation relative to an epoch, all from `bodies`.

    The integrator needs the Moon tens of thousands of times per trajectory, far too often to ask
    the ephemeris service each time. So `bodies.compute` is sampled once on a regular grid around
    the epoch (`GRID_S` spacing, `GRID_BEFORE_S` before to `GRID_AFTER_S` after) and the samples
    are interpolated with cubic splines: positions (velocity is the spline's derivative) and the
    orientation quaternion (sign-aligned, renormalised). Times outside the grid go to `bodies`
    directly.
    """

    GRID_S = 600.0
    GRID_BEFORE_S = 86400.0
    GRID_AFTER_S = 11 * 86400.0

    def __init__(self, epoch: datetime):
        self.epoch = epoch
        self.d0 = days_since_j2000(epoch)
        ts = np.arange(-self.GRID_BEFORE_S, self.GRID_AFTER_S + self.GRID_S, self.GRID_S)
        samples = bodies.compute(BodiesRequest(
            utc=[format_utc(epoch + timedelta(seconds=float(t))) for t in ts])).samples
        quats = np.array([s.moonQuat for s in samples], dtype=float)
        for i in range(1, len(quats)):
            if np.dot(quats[i], quats[i - 1]) < 0:
                quats[i] = -quats[i]
        self._t0, self._t1 = ts[0], ts[-1]
        self._pos = CubicSpline(ts, np.array([s.moonPosKm for s in samples], dtype=float))
        self._vel = self._pos.derivative()
        self._quat = CubicSpline(ts, quats)
        # the same piecewise polynomials, evaluated by compiled code (the integrator calls pos ~10^5 times)
        self.knots = np.ascontiguousarray(ts, dtype=float)
        self.pos_c = np.ascontiguousarray(self._pos.c)
        self.vel_c = np.ascontiguousarray(self._vel.c)
        self._quat_c = np.ascontiguousarray(self._quat.c)

    _CACHE: "OrderedDict[datetime, Moon]" = OrderedDict()
    _CACHE_LOCK = threading.Lock()
    CACHE_SIZE = 16

    @classmethod
    def cached(cls, epoch: datetime) -> "Moon":
        """The Moon for `epoch`, shared across requests (a Moon is read-only once built). Building one
        samples DE440 ~1900 times (~1 s); trajectories for the same launch minute reuse it."""
        with cls._CACHE_LOCK:
            m = cls._CACHE.get(epoch)
            if m is not None:
                cls._CACHE.move_to_end(epoch)
                return m
        m = cls(epoch)
        with cls._CACHE_LOCK:
            cls._CACHE[epoch] = m
            while len(cls._CACHE) > cls.CACHE_SIZE:
                cls._CACHE.popitem(last=False)
        return m

    def _inside(self, t_s: float) -> bool:
        return self._t0 <= t_s <= self._t1

    def pos(self, t_s: float) -> np.ndarray:
        if self._inside(t_s):
            return _ppoly(self.knots, self.pos_c, float(t_s))
        return np.array(bodies.moon_position(self.d0 + t_s / 86400.0))

    def vel(self, t_s: float, h: float = 1.0) -> np.ndarray:
        if self._inside(t_s):
            return _ppoly(self.knots, self.vel_c, float(t_s))
        return (self.pos(t_s + h) - self.pos(t_s - h)) / (2 * h)

    def rotation(self, t_s: float) -> np.ndarray:
        if self._inside(t_s):
            q = _ppoly(self.knots, self._quat_c, float(t_s))
            x, y, z, w = q / np.linalg.norm(q)
        else:
            utc = format_utc(self.epoch + timedelta(seconds=t_s))
            x, y, z, w = bodies.compute(BodiesRequest(utc=[utc])).samples[0].moonQuat
        return np.array([
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ])

    def site_rel(self, lat_deg: float, lon_deg: float, height_m: float, t_s: float) -> np.ndarray:
        """Landing site relative to the Moon's centre, in ECI, at time t_s."""
        lat, lon = math.radians(lat_deg), math.radians(lon_deg)
        r = R_M + height_m / 1000.0
        fixed = np.array([r * math.cos(lat) * math.cos(lon), r * math.cos(lat) * math.sin(lon), r * math.sin(lat)])
        return self.rotation(t_s) @ fixed


def _unit(v: np.ndarray) -> np.ndarray:
    return v / np.linalg.norm(v)


def _rot(v: np.ndarray, k: np.ndarray, ang: float) -> np.ndarray:
    return v * math.cos(ang) + np.cross(k, v) * math.sin(ang) + k * np.dot(k, v) * (1 - math.cos(ang))


def _hermite(p0, p1, m0, m1, s):
    s2, s3 = s * s, s * s * s
    p = (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) * p1 + (s3 - s2) * m1
    dp = (6 * s2 - 6 * s) * p0 + (3 * s2 - 4 * s + 1) * m0 + (-6 * s2 + 6 * s) * p1 + (3 * s2 - 2 * s) * m1
    ddp = (12 * s - 6) * p0 + (6 * s - 4) * m0 + (-12 * s + 6) * p1 + (6 * s - 2) * m1
    return p, dp, ddp


def polar_path(r0: np.ndarray, v0: np.ndarray, rf: np.ndarray, vf: np.ndarray, T: float, n: int):
    """Smooth path from (r0, v0) to (rf, vf), mostly in the plane of r0 and rf.

    Radius, in-plane angle and a small out-of-plane offset each follow a cubic, so the path
    starts with exactly v0 and ends exactly at rf with exactly vf. Returns (tau, pos, vel, acc).
    """
    k = _unit(np.cross(r0, rf))
    u0, uf = _unit(r0), _unit(rf)
    phi_f = math.atan2(np.dot(np.cross(u0, uf), k), np.dot(u0, uf))
    rho0, rhof = np.linalg.norm(r0), np.linalg.norm(rf)
    rhod0, rhodf = np.dot(v0, u0), np.dot(vf, uf)
    phid0 = np.dot(v0, np.cross(k, u0)) / rho0
    phidf = np.dot(vf, np.cross(k, uf)) / rhof
    tau = np.linspace(0.0, T, n)
    s = tau / T
    rho, rhod, rhodd = _hermite(rho0, rhof, rhod0 * T, rhodf * T, s)
    phi, phid, phidd = _hermite(0.0, phi_f, phid0 * T, phidf * T, s)
    z, zd, zdd = _hermite(0.0, 0.0, np.dot(v0, k) * T, np.dot(vf, k) * T, s)
    rhod, rhodd, phid, phidd = rhod / T, rhodd / T ** 2, phid / T, phidd / T ** 2
    zd, zdd = zd / T, zdd / T ** 2
    pos, vel, acc = np.empty((n, 3)), np.empty((n, 3)), np.empty((n, 3))
    for i in range(n):
        u = _rot(u0, k, phi[i])
        w = np.cross(k, u)
        pos[i] = rho[i] * u + z[i] * k
        vel[i] = rhod[i] * u + rho[i] * phid[i] * w + zd[i] * k
        acc[i] = (rhodd[i] - rho[i] * phid[i] ** 2) * u + (2 * rhod[i] * phid[i] + rho[i] * phidd[i]) * w + zdd[i] * k
    return tau, pos, vel, acc


class Dynamics:
    """Earth-centred equations of motion with the Moon's pull (including the indirect term)."""

    def __init__(self, moon: Moon):
        self.moon = moon

    def __call__(self, t, y):
        m = self.moon
        if m._inside(t):
            return dop853.rhs(float(t), np.asarray(y, dtype=float), m.knots, m.pos_c, MU_E, MU_M)
        r, v = y[:3], y[3:]
        rm = m.pos(t)
        d = rm - r
        a = -MU_E * r / np.linalg.norm(r) ** 3 + MU_M * (d / np.linalg.norm(d) ** 3 - rm / np.linalg.norm(rm) ** 3)
        return np.concatenate([v, a])


def propagate(dyn: Dynamics, y0, t0: float, t1: float, o: TargetingOptions, perilune: bool = False):
    """solve_ivp(DOP853, dense output), optionally stopping at the first perilune. Compiled (dop853.py,
    the same algorithm) while the Moon comes from its spline grid, which covers every leg in practice;
    scipy otherwise."""
    moon = dyn.moon
    if moon._inside(min(t0, t1)) and moon._inside(max(t0, t1)):
        return dop853.solve(t0, y0, t1, o.rtol, o.atol, moon.knots, moon.pos_c, moon.vel_c, MU_E, MU_M, perilune)
    events = None
    if perilune:
        def events(t, y):
            rel = y[:3] - moon.pos(t)
            dist = np.linalg.norm(rel)
            return np.dot(rel, y[3:] - moon.vel(t)) / dist if dist < dop853.PERILUNE_RANGE_KM else -1.0

        events.terminal, events.direction = True, 1
    return solve_ivp(dyn, (t0, t1), y0, method="DOP853", rtol=o.rtol, atol=o.atol,
                     dense_output=True, events=events)


def closest_approach(dyn: Dynamics, y0, t0: float, o: TargetingOptions):
    """Propagate from (t0, y0) to the first perilune. Returns (t, state, solution)."""
    moon = dyn.moon
    sol = propagate(dyn, y0, t0, t0 + o.max_transfer_days * 86400, o, perilune=True)
    if sol.t_events[0].size:
        return sol.t_events[0][0], sol.y_events[0][0], sol
    ts = np.linspace(t0, sol.t[-1], 4000)
    d = [np.linalg.norm(sol.sol(t)[:3] - moon.pos(t)) for t in ts]
    i = int(np.argmin(d))
    return ts[i], sol.sol(ts[i]), sol


@dataclass
class ParkingOrbit:
    """Circular parking orbit: position and velocity at any time from its plane and phase."""
    normal: np.ndarray
    u_ref: np.ndarray
    t_ref: float
    radius: float

    @property
    def omega(self) -> float:
        return math.sqrt(MU_E / self.radius ** 3)

    def state(self, t: float):
        u = _rot(self.u_ref, self.normal, self.omega * (t - self.t_ref))
        return self.radius * u, self.radius * self.omega * np.cross(self.normal, u)


def _local_frame(r: np.ndarray, v: np.ndarray):
    """Columns: prograde, radial-out, orbit normal."""
    t = _unit(v)
    h = _unit(np.cross(r, v))
    return np.column_stack([t, np.cross(t, h), h])


def _newton(evaluate, x0: np.ndarray, tol: float, max_iter: int, max_step: float, h: float = 1e-6):
    """Damped Newton with a capped step on a 3-vector of burn components (km/s)."""
    x = x0.copy()
    err, info = evaluate(x)
    for it in range(1, max_iter + 1):
        if np.linalg.norm(err) < tol:
            return x, err, info, it
        J = np.empty((3, 3))
        for j in range(3):
            e = np.zeros(3)
            e[j] = h
            J[:, j] = (evaluate(x + e)[0] - err) / h
        step = np.linalg.lstsq(J, -err, rcond=None)[0]
        step /= max(np.linalg.norm(step) / max_step, 1.0)
        lam = 1.0
        while True:
            trial_err, trial_info = evaluate(x + lam * step)
            if np.linalg.norm(trial_err) < np.linalg.norm(err):
                break
            if lam < 1 / 64:
                return x, err, info, it
            lam /= 2
        x = x + lam * step
        err, info = trial_err, trial_info
    return x, err, info, max_iter


AZIMUTH_UNIT_RAD = 0.1


def _tilted(park: ParkingOrbit, pad_u: np.ndarray, angle: float) -> ParkingOrbit:
    """The parking orbit after changing the launch azimuth by `angle` rad: the plane turns about the pad."""
    return ParkingOrbit(_rot(park.normal, pad_u, angle), _rot(park.u_ref, pad_u, angle), park.t_ref, park.radius)


def launch_azimuth_deg(park: ParkingOrbit, pad_u: np.ndarray) -> float:
    vel = np.cross(park.normal, pad_u)
    east = _unit(np.cross([0.0, 0.0, 1.0], pad_u))
    north = np.cross(pad_u, east)
    return math.degrees(math.atan2(np.dot(vel, east), np.dot(vel, north))) % 360.0


def target_perilune(dyn: Dynamics, park: ParkingOrbit, pad_u: np.ndarray, t_tli0: float, x_guess: np.ndarray,
                    t_arrival: float, site_dir, o: TargetingOptions, side: float = 1.0, warm: bool = False):
    """Solve launch azimuth, TLI timing and TLI burn so perilune lands on the target point.

    Unknowns x = (prograde TLI burn km/s, launch-azimuth change in units of AZIMUTH_UNIT_RAD,
    TLI time shift in ks). The prograde burn sets the energy; moving TLI along the parking orbit
    sets the lead angle; the azimuth turns the parking-orbit plane about the pad, which moves the
    arrival sideways (north/south of the Moon). A sideways burn at TLI would barely do that: TLI
    is almost opposite the arrival point, so it tilts the path about an axis through the Moon.
    The TLI burn is purely prograde, as on real missions. The target point is `perilune_alt_km` above the Moon,
    perpendicular to the approach velocity, in the plane of the approach velocity and the
    landing site (`site_dir`), so the lunar orbit passes over the site. `side` = +1 puts perilune
    on the site's side of the Moon, -1 on the opposite side; which is cheaper depends on geometry.

    Stage 1 aims at that point at the fixed time `t_arrival`, which is well conditioned even when
    the first guess misses by tens of thousands of km. Stage 2 then targets the actual perilune,
    which is only well defined once the path passes close to the Moon. With `warm`, `x_guess` is
    already a converged solution for a nearby target, so stage 1 is skipped.
    """
    moon = dyn.moon
    rp = R_M + o.perilune_alt_km

    def start(x):
        t_tli = t_tli0 + x[2] * 1000.0
        p = _tilted(park, pad_u, x[1] * AZIMUTH_UNIT_RAD)
        r, v = p.state(t_tli)
        dv = x[0] * _unit(v)
        return t_tli, np.concatenate([r, v + dv]), dv, p

    def target_for(vrel):
        vhat = _unit(vrel)
        return side * rp * _unit(site_dir - np.dot(site_dir, vhat) * vhat)

    def at_fixed_time(x):
        t_tli, y0, _, _ = start(x)
        y = propagate(dyn, y0, t_tli, t_arrival, o).y[:, -1]
        rel, vrel = y[:3] - moon.pos(t_arrival), y[3:] - moon.vel(t_arrival)
        return rel - target_for(vrel), None

    if warm:
        x, it1 = x_guess, 0
    else:
        x, err, _, it1 = _newton(at_fixed_time, x_guess, tol=200.0, max_iter=o.max_iter, max_step=0.1)

    def at_perilune(x):
        t_tli, y0, dv, p = start(x)
        t, y, sol = closest_approach(dyn, y0, t_tli, o)
        rel, vrel = y[:3] - moon.pos(t), y[3:] - moon.vel(t)
        return rel - target_for(vrel), (t_tli, dv, t, y, sol, rel, vrel, p)

    x, err, info, it2 = _newton(at_perilune, x, tol=o.tol_km, max_iter=o.max_iter, max_step=0.02)
    if np.linalg.norm(err) >= o.tol_km:
        raise RuntimeError(f"perilune targeting did not converge (miss {np.linalg.norm(err):.3f} km)")
    return info + (it1 + it2, x)


def solve(launch: tuple[float, float], landing: tuple[float, float], departure: datetime,
          lw_opts: lw.Options | None = None, o: TargetingOptions | None = None) -> Result:
    """Trajectory from a launch near `departure` at `launch` to touchdown at `landing`."""
    lw_opts = lw_opts or lw.Options()
    o = o or TargetingOptions()
    ascent_s = lw_opts.ascentMin * 60

    landing_guess = departure + timedelta(hours=3) + timedelta(days=lw_opts.transferDays) + timedelta(
        hours=lw_opts.lunarOrbitStayH)
    opp = lw.windows_for_landing(launch, landing, landing_guess, lw_opts)
    if not opp.windows:
        raise ValueError("no launch window near the requested departure")
    best = min(opp.windows, key=lambda w: abs((datetime.fromisoformat(w.bestUtc.replace("Z", "+00:00")) - departure).total_seconds()))
    launch_t = datetime.fromisoformat(best.bestUtc.replace("Z", "+00:00"))

    moon = Moon.cached(launch_t)
    dyn = Dynamics(moon)
    arrival_guess_s = (datetime.fromisoformat(opp.arrivalUtc.replace("Z", "+00:00")) - launch_t).total_seconds()
    mu_dir = tuple(_unit(moon.pos(arrival_guess_s)))
    st = lw.launch_state(launch, mu_dir, launch_t, lw_opts)
    if st is None:
        raise ValueError("chosen launch minute is outside the launch limits")

    r_park = R_E + lw_opts.parkingAltitudeKm
    v_park = math.sqrt(MU_E / r_park)
    t_tli0 = ascent_s + st.coast_s
    park = ParkingOrbit(np.array(st.normal), np.array(st.tli_u), t_tli0, r_park)
    pad_u = np.array(st.site_u)
    x = np.array([opp.tliDeltaVKmS, 0.0, 0.0])

    landing_s = (landing_guess - launch_t).total_seconds()
    iters = 0
    sides: list[float] = []
    side_x: dict[float, np.ndarray] = {}
    for outer in range(o.outer_iter):
        site_dir = _unit(moon.site_rel(landing[0], landing[1], o.landing_height_m, landing_s))
        if outer == 0:
            options = []
            for sd in (1.0, -1.0):
                try:
                    cand = target_perilune(dyn, park, pad_u, t_tli0, x, arrival_guess_s, site_dir, o, sd)
                except RuntimeError:
                    continue
                rel_, vrel_ = cand[5], cand[6]
                loi_ = np.linalg.norm(_unit(vrel_) * math.sqrt(MU_M / np.linalg.norm(rel_)) - vrel_)
                options.append((np.linalg.norm(cand[1]) + loi_, sd, cand))
            if not options:
                raise RuntimeError("perilune targeting did not converge on either side of the Moon")
            options.sort(key=lambda c: c[0])
            sides = [sd for _, sd, _ in options]
            side_x = {sd: cand[-1] for _, sd, cand in options}
            out = options[0][2]
        else:
            out = None
            for sd in list(sides):
                try:
                    out = target_perilune(dyn, park, pad_u, t_tli0, side_x[sd], arrival_guess_s, site_dir, o, sd,
                                          warm=True)
                except RuntimeError:
                    sides.remove(sd)
                    continue
                side_x[sd] = out[-1]
                sides.remove(sd)
                sides.insert(0, sd)
                break
            if out is None:
                raise RuntimeError("perilune targeting did not converge on either side of the Moon")
        t_tli, dv_vec, t_p, y_p, sol_tl, rel, vrel, park_used, it, x = out
        iters += it
        v_new = _unit(vrel) * math.sqrt(MU_M / np.linalg.norm(rel))
        loi_dv = float(np.linalg.norm(v_new - vrel))
        y_loi = np.concatenate([y_p[:3], moon.vel(t_p) + v_new])
        pdi_s, sol_lo = _find_pdi(dyn, y_loi, t_p, landing, o)
        new_landing_s = pdi_s + o.descent_s
        converged = abs(new_landing_s - landing_s) < 30
        landing_s = new_landing_s
        if converged:
            break

    y_pdi = sol_lo.sol(pdi_s)
    r0, v0 = y_pdi[:3] - moon.pos(pdi_s), y_pdi[3:] - moon.vel(pdi_s)
    rf = moon.site_rel(landing[0], landing[1], o.landing_height_m, landing_s)
    vf = (moon.site_rel(landing[0], landing[1], o.landing_height_m, landing_s + 1)
          - moon.site_rel(landing[0], landing[1], o.landing_height_m, landing_s - 1)) / 2
    tau, dpos, dvel, dacc = polar_path(r0, v0, rf, vf, o.descent_s, 241)
    grav = np.array([-MU_M * p / np.linalg.norm(p) ** 3 for p in dpos])
    thrust = np.linalg.norm(dacc - grav, axis=1)
    descent_dv = float(np.trapezoid(thrust, tau))

    h_vec = np.cross(rel, v_new)
    plane_err = abs(90.0 - math.degrees(math.acos(np.clip(np.dot(_unit(h_vec), _unit(rf)), -1, 1))))
    touchdown = dpos[-1]
    landing_err_m = float(np.linalg.norm(touchdown - rf) * 1000)

    legs = _sample_legs(launch_t, st, lw_opts, park_used, t_tli, sol_tl, t_p, sol_lo, pdi_s, tau, dpos, dvel, moon)
    return Result(
        launch_t=launch_t, tli_t=launch_t + timedelta(seconds=t_tli), loi_t=launch_t + timedelta(seconds=t_p),
        pdi_t=launch_t + timedelta(seconds=pdi_s), landing_t=launch_t + timedelta(seconds=landing_s),
        tli_dv=dv_vec, loi_dv_kms=loi_dv, descent_dv_kms=descent_dv,
        perilune_alt_km=float(np.linalg.norm(rel) - R_M), perilune_plane_error_deg=plane_err,
        landing_error_m=landing_err_m, iterations=iters,
        launch_azimuth_deg=launch_azimuth_deg(park_used, pad_u), legs=legs)


def _find_pdi(dyn: Dynamics, y_loi, t_loi: float, landing, o: TargetingOptions):
    """First time after the minimum stay at which a powered descent of `descent_s` reaches the site."""
    moon = dyn.moon
    t_start = t_loi + o.min_lunar_stay_h * 3600
    sol = propagate(dyn, y_loi, t_loi, t_start + 6 * 3600, o)
    v_orbit = math.sqrt(MU_M / (R_M + o.perilune_alt_km))
    arc = v_orbit * o.descent_s / 2 / (R_M + o.perilune_alt_km / 2)

    def gap(t):
        rel = sol.sol(t)[:3] - moon.pos(t)
        vrel = sol.sol(t)[3:] - moon.vel(t)
        site = moon.site_rel(landing[0], landing[1], o.landing_height_m, t + o.descent_s)
        k = _unit(np.cross(rel, vrel))
        ahead = math.atan2(np.dot(np.cross(_unit(rel), _unit(site)), k), np.dot(_unit(rel), _unit(site)))
        return ahead - arc

    ts = np.arange(t_start, t_start + 6 * 3600, 60.0)
    g = [gap(t) for t in ts]
    for a, b, ga, gb in zip(ts, ts[1:], g, g[1:]):
        if ga > 0 >= gb and ga - gb < 1.0:
            return brentq(gap, a, b, xtol=1e-3), sol
    raise RuntimeError("no lunar-orbit pass reaches the landing site")


SAMPLE_TURN = 0.03     # step <= 3 % of the distance to the nearer body: <= ~1.7 deg of turn around it
SAMPLE_DT_MIN_S = 2.0
SAMPLE_DT_MAX_S = 600.0


def _adaptive_times(sol, t0: float, t1: float, moon: "Moon") -> np.ndarray:
    """Output times for a coasting leg, dense where the path bends: each step covers at most
    SAMPLE_TURN of the distance to whichever body (Earth or Moon) is nearer, measured in that body's
    frame, so arcs around the Moon get ~2 deg resolution and the long cruise stays sparse."""
    ts = [t0]
    t = t0
    while t < t1:
        y = sol.sol(t)
        p, v = y[:3], y[3:]
        r_e = float(np.linalg.norm(p))
        rel = p - moon.pos(t)
        r_m = float(np.linalg.norm(rel))
        if r_m < r_e:
            d, spd = r_m, float(np.linalg.norm(v - moon.vel(t)))
        else:
            d, spd = r_e, float(np.linalg.norm(v))
        dt = min(max(SAMPLE_TURN * d / max(spd, 1e-9), SAMPLE_DT_MIN_S), SAMPLE_DT_MAX_S)
        t = min(t + dt, t1)
        ts.append(t)
    return np.asarray(ts)


def _sample_legs(launch_t, st, lw_opts, park: ParkingOrbit, t_tli, sol_tl, t_p, sol_lo, pdi_s, tau, dpos, dvel,
                 moon: Moon) -> list[Leg]:
    ascent_s = lw_opts.ascentMin * 60
    pad = R_E * np.array(st.site_u)
    pad_v = OMEGA_EARTH * np.cross([0.0, 0.0, 1.0], pad)
    ins, ins_v = park.state(ascent_s)
    a_tau, a_pos, a_vel, _ = polar_path(pad, pad_v, ins, ins_v, ascent_s, 31)

    c_t = np.linspace(ascent_s, t_tli, max(int((t_tli - ascent_s) / 120), 2))
    c_states = [park.state(t) for t in c_t]
    c_pos = np.array([p for p, _ in c_states])
    c_vel = np.array([v for _, v in c_states])

    def from_sol(sol, t0, t1):
        ts = _adaptive_times(sol, t0, t1, moon)
        ys = sol.sol(ts).T
        return ts, ys[:, :3], ys[:, 3:]

    tl_t, tl_p, tl_v = from_sol(sol_tl, t_tli, t_p)
    lo_t, lo_p, lo_v = from_sol(sol_lo, t_p, pdi_s)
    d_t = pdi_s + tau
    d_pos = np.array([moon.pos(t) for t in d_t]) + dpos
    d_vel = np.array([moon.vel(t) for t in d_t]) + dvel
    return [Leg("ascent", a_tau, a_pos, a_vel), Leg("parking_orbit", c_t, c_pos, c_vel),
            Leg("translunar", tl_t, tl_p, tl_v), Leg("lunar_orbit", lo_t, lo_p, lo_v),
            Leg("descent", d_t, d_pos, d_vel)]
