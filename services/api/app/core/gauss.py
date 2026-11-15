"""Landing dispersion as a 2-D normal distribution: Gaussian-weighted means over map grids.

A lander aimed at a point touches down somewhere around it; we model the touchdown point as a
normal distribution with standard deviation sigma (metres, the mission's "landing precision").
The value of a map at a point is then the expectation over that distribution:

    E[v](p) = sum_c v(c) N(c; p, sigma) / sum_c N(c; p, sigma)

i.e. a normalised Gaussian convolution. Unknown cells (NaN) carry no weight. Applied to the
0-100 viability it gives the expected viability; applied to a 0/1 pass mask, the probability of
touching down in a passing cell. The kernel is separable (rows, then columns) and truncated at 3
sigma. numpy only, so the API needs no scipy for it.

Mirrors `gaussianExpectationGrid` in packages/contracts/src/risk.ts.
"""
from __future__ import annotations

import math

import numpy as np

R_MOON_M = 1_737_400.0
TRUNCATE = 3.0
MIN_SIGMA_PX = 0.1  # below this the kernel is a delta: no smoothing


def _kernel(s: float) -> np.ndarray:
    r = int(math.ceil(TRUNCATE * s))
    x = np.arange(-r, r + 1, dtype=np.float64)
    k = np.exp(-0.5 * (x / s) ** 2)
    return k / k.sum()


def _blur_1d(a: np.ndarray, s: float, wrap: bool) -> np.ndarray:
    """1-D Gaussian blur of `a` with sigma `s` pixels (wrap-around or edge-clamped ends)."""
    n = a.size
    if s < MIN_SIGMA_PX or n < 2:
        return a
    s = min(s, float(n))  # wider than the array: as good as flat, keeps the kernel bounded
    r = int(math.ceil(TRUNCATE * s))
    if wrap and 2 * r + 1 > n:
        # a ring narrower than the kernel (rows next to a pole): every cell sees the whole ring
        return np.full(n, a.mean())
    padded = np.pad(a, r, mode="wrap" if wrap else "edge")
    return np.convolve(padded, _kernel(s), mode="valid")


def _blur_axis0(a: np.ndarray, s: float) -> np.ndarray:
    """Gaussian blur down the columns of a 2-D array (constant sigma, edge-clamped)."""
    h = a.shape[0]
    if s < MIN_SIGMA_PX or h < 2:
        return a
    s = min(s, float(h))
    k = _kernel(s)
    r = (k.size - 1) // 2
    padded = np.pad(a, ((r, r), (0, 0)), mode="edge")
    out = np.zeros_like(a)
    for j in range(k.size):
        out += k[j] * padded[j:j + h]
    return out


def _normalised(v: np.ndarray, blur) -> np.ndarray:
    known = np.isfinite(v)
    num = blur(np.where(known, v, 0.0).astype(np.float64))
    den = blur(known.astype(np.float64))
    with np.errstate(invalid="ignore", divide="ignore"):
        out = num / den
    return np.where(known & (den > 1e-9), out, np.nan).astype(np.float32)


def expect_latlon(v: np.ndarray, lat_rows_deg: np.ndarray, dlat_deg: float, dlon_deg: float,
                  sigma_m: float | None, wrap_lon: bool) -> np.ndarray:
    """Expectation of `v` (rows x cols on a regular lat/lon grid, NaN = unknown) under a normal
    landing dispersion of `sigma_m` metres. A degree of longitude shrinks with cos(lat), so each
    row gets its own sigma in pixels; near the poles a row narrower than the kernel averages
    whole. Unknown cells stay unknown."""
    v = np.asarray(v, dtype=np.float32)
    if not sigma_m or sigma_m <= 0 or not np.isfinite(v).any():
        return v.copy()
    m_per_deg = math.pi / 180.0 * R_MOON_M
    cos_lat = np.maximum(np.cos(np.radians(lat_rows_deg)), 1e-9)
    s_cols = sigma_m / (dlon_deg * m_per_deg * cos_lat)
    s_rows = sigma_m / (dlat_deg * m_per_deg)

    def blur(a: np.ndarray) -> np.ndarray:
        a = a.copy()
        for i in range(a.shape[0]):
            a[i] = _blur_1d(a[i], float(s_cols[i]), wrap_lon)
        return _blur_axis0(a, s_rows)

    return _normalised(v, blur)


def expect_uniform(v: np.ndarray, resolution_m: float, sigma_m: float | None) -> np.ndarray:
    """Same expectation on a grid with square cells of `resolution_m` (e.g. polar stereographic)."""
    v = np.asarray(v, dtype=np.float32)
    if not sigma_m or sigma_m <= 0 or not np.isfinite(v).any():
        return v.copy()
    s = sigma_m / resolution_m

    def blur(a: np.ndarray) -> np.ndarray:
        return _blur_axis0(_blur_axis0(a.T, s).T, s)

    return _normalised(v, blur)
