"""Compiled DOP853 for the trajectory's equations of motion (Earth + spline Moon).

A line-by-line port of scipy.integrate.solve_ivp(method="DOP853", dense_output=True) as of scipy
1.18: same Butcher tableau (scipy's own coefficient tables), same initial step selection, step
size control (SAFETY 0.9, factors 0.2..10, exponent -1/8), error norm (the err5/err3 mix), dense
output (3 extra stages, 7 interpolator rows) and event handling (sign change of the event at the
end of a step, root by Brent's method to 4 eps on the step's interpolant, terminal stop there).
Only the summation order of a few dot products differs, so results agree with scipy to rounding.

scipy runs ~50 us of Python per step; this runs the whole integration in compiled code, so the
Newton targeting (hundreds of integrations per trajectory) takes a fraction of a second.

Supported right-hand side: `targeting._rhs` (Earth point mass, Moon point mass + indirect term,
Moon position from cubic pieces). Supported event: perilune (relative radial velocity crossing
zero upwards within 1.2e5 km of the Moon), the one `targeting.closest_approach` uses.
"""
from __future__ import annotations

import numpy as np
from numba import njit
from scipy.integrate._ivp import dop853_coefficients as _dc

_NS = _dc.N_STAGES                    # 12
_NSE = _dc.N_STAGES_EXTENDED          # 16
_NP = _dc.INTERPOLATOR_POWER          # 7
_A = np.ascontiguousarray(_dc.A, dtype=np.float64)
_B = np.ascontiguousarray(_dc.B, dtype=np.float64)
_C = np.ascontiguousarray(_dc.C, dtype=np.float64)
_E3 = np.ascontiguousarray(_dc.E3, dtype=np.float64)
_E5 = np.ascontiguousarray(_dc.E5, dtype=np.float64)
_D = np.ascontiguousarray(_dc.D, dtype=np.float64)
_EPS = float(np.finfo(float).eps)
SAFETY = 0.9
MIN_FACTOR = 0.2
MAX_FACTOR = 10.0
PERILUNE_RANGE_KM = 1.2e5


@njit(cache=True)
def _ppoly(x, c, t):
    """scipy PPoly evaluation (cubic pieces c[:, i, :] on [x[i], x[i+1]]), x uniformly spaced."""
    n = x.shape[0] - 1
    i = int((t - x[0]) / (x[1] - x[0]))
    i = min(max(i, 0), n - 1)
    if t < x[i] and i > 0:          # guard the uniform-spacing guess against rounding at a knot
        i -= 1
    elif i < n - 1 and t >= x[i + 1]:
        i += 1
    dx = t - x[i]
    k = c.shape[0]
    out = np.empty(c.shape[2])
    for j in range(c.shape[2]):
        v = c[0, i, j]
        for m in range(1, k):
            v = v * dx + c[m, i, j]
        out[j] = v
    return out


@njit(cache=True)
def rhs(t, y, x, c, mu_e, mu_m):
    """Earth-centred acceleration: Earth, Moon (position from the pieces c on knots x), indirect term."""
    rm = _ppoly(x, c, t)
    rx, ry, rz = y[0], y[1], y[2]
    dx, dy, dz = rm[0] - rx, rm[1] - ry, rm[2] - rz
    r3 = (rx * rx + ry * ry + rz * rz) ** 1.5
    d3 = (dx * dx + dy * dy + dz * dz) ** 1.5
    m3 = (rm[0] * rm[0] + rm[1] * rm[1] + rm[2] * rm[2]) ** 1.5
    out = np.empty(6)
    out[0], out[1], out[2] = y[3], y[4], y[5]
    out[3] = -mu_e * rx / r3 + mu_m * (dx / d3 - rm[0] / m3)
    out[4] = -mu_e * ry / r3 + mu_m * (dy / d3 - rm[1] / m3)
    out[5] = -mu_e * rz / r3 + mu_m * (dz / d3 - rm[2] / m3)
    return out


@njit(cache=True)
def _perilune(t, y, x, pc, vc):
    rm = _ppoly(x, pc, t)
    vm = _ppoly(x, vc, t)
    r0, r1, r2 = y[0] - rm[0], y[1] - rm[1], y[2] - rm[2]
    dist = np.sqrt(r0 * r0 + r1 * r1 + r2 * r2)
    if dist < PERILUNE_RANGE_KM:
        return (r0 * (y[3] - vm[0]) + r1 * (y[4] - vm[1]) + r2 * (y[5] - vm[2])) / dist
    return -1.0


@njit(cache=True)
def _rms(v):
    s = 0.0
    for i in range(v.shape[0]):
        s += v[i] * v[i]
    return np.sqrt(s) / np.sqrt(v.shape[0])


@njit(cache=True)
def dense_eval(t_old, h, y_old, F, t):
    """Dop853DenseOutput._call_impl for one time."""
    xx = (t - t_old) / h
    y = np.zeros(y_old.shape[0])
    for i in range(F.shape[0]):
        f = F[F.shape[0] - 1 - i]
        for j in range(y.shape[0]):
            y[j] += f[j]
            if i % 2 == 0:
                y[j] *= xx
            else:
                y[j] *= 1 - xx
    for j in range(y.shape[0]):
        y[j] += y_old[j]
    return y


@njit(cache=True)
def _segment(ts, t):
    """OdeSolution._call_single's segment choice (ascending, side='left')."""
    ind = np.searchsorted(ts, t)
    return min(max(ind - 1, 0), ts.shape[0] - 2)


@njit(cache=True)
def sol_eval(ts, hs, ys, Fs, t):
    """hs: each interpolant's own step (differs from the ts spacing on a step cut short by an event)."""
    s = _segment(ts, t)
    return dense_eval(ts[s], hs[s], ys[s], Fs[s], t)


@njit(cache=True)
def sol_eval_many(ts, hs, ys, Fs, tq):
    out = np.empty((ys.shape[1], tq.shape[0]))
    for k in range(tq.shape[0]):
        out[:, k] = sol_eval(ts, hs, ys, Fs, tq[k])
    return out


@njit(cache=True)
def _brentq_event(t_old, h, y_old, F, xa, xb, x, pc, vc):
    """scipy's brentq (Zeros/brentq.c), xtol = rtol = 4 eps, on the perilune event of one step."""
    xtol = 4 * _EPS
    rtol = 4 * _EPS
    xpre, xcur = xa, xb
    xblk, fblk, spre, scur = 0.0, 0.0, 0.0, 0.0
    fpre = _perilune(xpre, dense_eval(t_old, h, y_old, F, xpre), x, pc, vc)
    fcur = _perilune(xcur, dense_eval(t_old, h, y_old, F, xcur), x, pc, vc)
    if fpre == 0:
        return xpre
    if fcur == 0:
        return xcur
    for _ in range(100):
        if fpre != 0 and fcur != 0 and (np.signbit(fpre) != np.signbit(fcur)):
            xblk = xpre
            fblk = fpre
            spre = scur = xcur - xpre
        if abs(fblk) < abs(fcur):
            xpre = xcur
            xcur = xblk
            xblk = xpre
            fpre = fcur
            fcur = fblk
            fblk = fpre
        delta = (xtol + rtol * abs(xcur)) / 2
        sbis = (xblk - xcur) / 2
        if fcur == 0 or abs(sbis) < delta:
            return xcur
        if abs(spre) > delta and abs(fcur) < abs(fpre):
            if xpre == xblk:
                stry = -fcur * (xcur - xpre) / (fcur - fpre)
            else:
                dpre = (fpre - fcur) / (xpre - xcur)
                dblk = (fblk - fcur) / (xblk - xcur)
                stry = -fcur * (fblk * dblk - fpre * dpre) / (dblk * dpre * (fblk - fpre))
            if 2 * abs(stry) < min(abs(spre), 3 * abs(sbis) - delta):
                spre = scur
                scur = stry
            else:
                spre = sbis
                scur = sbis
        else:
            spre = sbis
            scur = sbis
        xpre = xcur
        fpre = fcur
        if abs(scur) > delta:
            xcur += scur
        else:
            xcur += delta if sbis > 0 else -delta
        fcur = _perilune(xcur, dense_eval(t_old, h, y_old, F, xcur), x, pc, vc)
    return xcur


@njit(cache=True)
def integrate(t0, y0, t_bound, rtol, atol, x, pc, vc, mu_e, mu_m, with_event):
    """solve_ivp(DOP853, dense_output=True[, events=perilune terminal, direction +1]).
    Returns ts (N+1), hs (N, each interpolant's step), ys (N+1, 6), Fs (N, 7, 6), status (0 done, 1 event, -1 failed), t_event
    (NaN if none), y_event."""
    n = y0.shape[0]
    direction = 1.0 if t_bound >= t0 else -1.0
    cap = 64
    ts = np.empty(cap)
    ys = np.empty((cap, n))
    Fs = np.empty((cap, _NP, n))
    hs = np.empty(cap)
    ts[0] = t0
    ys[0] = y0
    m = 0                               # interpolants stored
    t = t0
    y = y0.copy()
    f = rhs(t, y, x, pc, mu_e, mu_m)
    t_event = np.nan
    y_event = np.full(n, np.nan)
    # select_initial_step (error_estimator_order = 7)
    interval = abs(t_bound - t0)
    if interval == 0.0:
        h_abs = 0.0
    else:
        scale = atol + np.abs(y) * rtol
        d0 = _rms(y / scale)
        d1 = _rms(f / scale)
        h0 = 1e-6 if (d0 < 1e-5 or d1 < 1e-5) else 0.01 * d0 / d1
        h0 = min(h0, interval)
        f1 = rhs(t0 + h0 * direction, y + h0 * direction * f, x, pc, mu_e, mu_m)
        d2 = _rms((f1 - f) / scale) / h0
        if d1 <= 1e-15 and d2 <= 1e-15:
            h1 = max(1e-6, h0 * 1e-3)
        else:
            h1 = (0.01 / max(d1, d2)) ** (1.0 / 8.0)
        h_abs = min(100 * h0, h1, interval)
    g = _perilune(t0, y0, x, pc, vc) if with_event else 0.0
    K = np.empty((_NSE, n))
    exponent = -1.0 / 8.0
    status = 2  # running
    while status == 2:
        # OdeSolver.step
        if t == t_bound:  # empty interval
            status = 0
            continue
        min_step = 10 * abs(np.nextafter(t, direction * np.inf) - t)
        if h_abs < min_step:
            h_abs = min_step
        accepted = False
        rejected = False
        failed = False
        y_new = y
        f_new = f
        t_new = t
        h = 0.0
        while not accepted:
            if h_abs < min_step:
                failed = True
                break
            h = h_abs * direction
            t_new = t + h
            if direction * (t_new - t_bound) > 0:
                t_new = t_bound
            h = t_new - t
            h_abs = abs(h)
            # rk_step
            K[0] = f
            for s in range(1, _NS):
                dy = np.zeros(n)
                for j in range(s):
                    a = _A[s, j]
                    if a != 0.0:
                        for i in range(n):
                            dy[i] += K[j, i] * a
                K[s] = rhs(t + _C[s] * h, y + dy * h, x, pc, mu_e, mu_m)
            acc = np.zeros(n)
            for j in range(_NS):
                for i in range(n):
                    acc[i] += K[j, i] * _B[j]
            y_new = y + h * acc
            f_new = rhs(t + h, y_new, x, pc, mu_e, mu_m)
            K[_NS] = f_new
            # error norm
            e5 = 0.0
            e3 = 0.0
            for i in range(n):
                sc = atol + max(abs(y[i]), abs(y_new[i])) * rtol
                s5 = 0.0
                s3 = 0.0
                for j in range(_NS + 1):
                    s5 += K[j, i] * _E5[j]
                    s3 += K[j, i] * _E3[j]
                s5 /= sc
                s3 /= sc
                e5 += s5 * s5
                e3 += s3 * s3
            if e5 == 0 and e3 == 0:
                err = 0.0
            else:
                err = abs(h) * e5 / np.sqrt((e5 + 0.01 * e3) * n)
            if err < 1:
                if err == 0:
                    factor = MAX_FACTOR
                else:
                    factor = min(MAX_FACTOR, SAFETY * err ** exponent)
                if rejected:
                    factor = min(1.0, factor)
                h_abs *= factor
                accepted = True
            else:
                h_abs *= max(MIN_FACTOR, SAFETY * err ** exponent)
                rejected = True
        if failed:
            status = -1
            break
        t_old = t
        y_old = y
        f_old = f
        t = t_new
        y = y_new
        f = f_new
        if direction * (t - t_bound) >= 0:
            status = 0
        # dense output (_dense_output_impl)
        for s in range(_NS + 1, _NSE):
            dy = np.zeros(n)
            for j in range(s):
                a = _A[s, j]
                if a != 0.0:
                    for i in range(n):
                        dy[i] += K[j, i] * a
            K[s] = rhs(t_old + _C[s] * h, y_old + dy * h, x, pc, mu_e, mu_m)
        F = np.empty((_NP, n))
        for i in range(n):
            dl = y[i] - y_old[i]
            F[0, i] = dl
            F[1, i] = h * f_old[i] - dl
            F[2, i] = 2 * dl - h * (f[i] + f_old[i])
        for r in range(_NP - 3):
            for i in range(n):
                s_ = 0.0
                for j in range(_NSE):
                    s_ += _D[r, j] * K[j, i]
                F[3 + r, i] = h * s_
        t_out = t
        y_out = y
        if with_event:
            g_new = _perilune(t, y, x, pc, vc)
            if g <= 0 and g_new >= 0:
                root = _brentq_event(t_old, h, y_old, F, t_old, t, x, pc, vc)
                t_event = root
                y_event = dense_eval(t_old, h, y_old, F, root)
                status = 1
                t_out = root
                y_out = y_event
            g = g_new
        if not (m >= 1 and ts[m] == t_out):   # solve_ivp's "donot_append" for dense output
            if m + 1 >= cap:
                cap *= 2
                ts2 = np.empty(cap)
                ys2 = np.empty((cap, n))
                Fs2 = np.empty((cap, _NP, n))
                hs2 = np.empty(cap)
                ts2[:m + 1] = ts[:m + 1]
                ys2[:m + 1] = ys[:m + 1]
                Fs2[:m] = Fs[:m]
                hs2[:m] = hs[:m]
                ts, ys, Fs, hs = ts2, ys2, Fs2, hs2
            Fs[m] = F
            hs[m] = h
            ts[m + 1] = t_out
            ys[m + 1] = y_out
            m += 1
    return ts[:m + 1].copy(), hs[:m].copy(), ys[:m + 1].copy(), Fs[:m].copy(), status, t_event, y_event


class DenseSolution:
    """The `sol` of a solve_ivp result: callable on a time or an array of times."""

    def __init__(self, ts, hs, ys, Fs):
        self.ts, self._hs, self._ys, self._Fs = ts, hs, ys, Fs

    def __call__(self, t):
        if np.ndim(t) == 0:
            return sol_eval(self.ts, self._hs, self._ys, self._Fs, float(t))
        return sol_eval_many(self.ts, self._hs, self._ys, self._Fs, np.asarray(t, dtype=float))


class Result:
    """The parts of scipy's OdeResult that the targeting code uses."""

    def __init__(self, ts, hs, ys, Fs, status, t_event, y_event):
        self.t = ts
        self.y = np.ascontiguousarray(ys.T)
        self.sol = DenseSolution(ts, hs, ys, Fs)
        self.status = status
        self.success = status >= 0
        has = status == 1
        self.t_events = [np.array([t_event]) if has else np.empty(0)]
        self.y_events = [np.array([y_event]) if has else np.empty((0, ys.shape[1]))]


def solve(t0, y0, t1, rtol, atol, knots, pos_c, vel_c, mu_e, mu_m, perilune_event=False) -> Result:
    return Result(*integrate(float(t0), np.ascontiguousarray(y0, dtype=float), float(t1), float(rtol), float(atol),
                             knots, pos_c, vel_c, float(mu_e), float(mu_m), bool(perilune_event)))
