"""Viability per map cell and its expectation under a normal landing dispersion (no pipeline data needed)."""
import math

import numpy as np

from app.core.gauss import expect_latlon, expect_uniform
from app.core.mission_window import slope_worst_from_landable, viability_of
from app.core.risk import _combine, _margin


def test_expectation_keeps_constants_and_unknown_cells():
    v = np.full((6, 8), 40.0, dtype=np.float32)
    v[2, 3] = np.nan
    out = expect_latlon(v, np.linspace(-80, -85, 6), 0.15, 0.15, 5000.0, wrap_lon=True)
    assert np.isnan(out[2, 3])
    assert np.allclose(out[np.isfinite(out)], 40.0, atol=1e-4)


def test_expectation_smooths_a_step_and_no_sigma_is_identity():
    v = np.zeros((1, 40), dtype=np.float32)
    v[0, 20:] = 100.0
    lat = np.array([0.0])
    m_per_deg = math.pi / 180 * 1_737_400
    out = expect_latlon(v, lat, 1.0, 1.0, 2 * m_per_deg, wrap_lon=False)  # sigma = 2 columns
    assert 0 < out[0, 19] < 50 < out[0, 20] < 100
    assert np.array_equal(expect_latlon(v, lat, 1.0, 1.0, None, wrap_lon=False), v)


def test_longitude_sigma_grows_towards_the_pole():
    # same sigma in metres covers more columns where a degree of longitude is shorter
    v = np.zeros((2, 360), dtype=np.float32)
    v[:, 180] = 100.0
    m_per_deg = math.pi / 180 * 1_737_400
    out = expect_latlon(v, np.array([0.0, -80.0]), 100.0, 1.0, 0.5 * m_per_deg, wrap_lon=True)
    assert out[1, 182] > out[0, 182]


def test_uniform_grid_expectation():
    v = np.zeros((5, 5), dtype=np.float32)
    v[2, 2] = 100.0
    out = expect_uniform(v, 100.0, 100.0)
    assert out[2, 2] < 100 and out[2, 3] > 0
    assert math.isclose(float(out.sum()), 100.0, rel_tol=0.35)


def test_slope_worst_matches_risk_ts():
    limits = [5, 8, 10, 12, 15, 20, 25]
    pct = np.full((7, 3), np.nan, dtype=np.float32)
    pct[:3, 0] = [67, 96, 100]   # risk.test.ts case: between 8 and 10
    pct[:, 1] = 100              # flat: first limit
    pct[:, 2] = 50               # never 99 %: steepest limit
    w = slope_worst_from_landable(pct, limits)
    assert 8 < w[0] <= 10
    assert w[1] == 5 and w[2] == 25


def test_viability_matches_the_site_formula():
    dark = np.array([10.0, 80.0, np.nan])
    slope = np.array([3.0, 3.0, 3.0])
    v, ok = viability_of([(dark, 72.0), (slope, 15.0)])
    expected = _combine([_margin(10, 72), _margin(3, 15)], [0.25, 0.25])
    assert math.isclose(float(v[0]), expected, rel_tol=1e-5)
    assert v[1] == 0 and ok[1] == 0  # battery gate fails
    assert np.isnan(v[2]) and np.isnan(ok[2])
