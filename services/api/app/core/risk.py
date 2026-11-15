"""Landing viability scoring. Mirrors packages/contracts/src/risk.ts.

PLACEHOLDER measurements until DEM disk stats + Sun/Earth visibility series are wired
(pipeline steps 3–5 and /ephemeris). The scoring / gates / weights are the real contract.
"""
from __future__ import annotations

import json
import math
from typing import Any

from ..models import (
    RiskEvaluateRequest,
    RiskEvaluateResponse,
    RiskFactorResult,
    RiskFactors,
    RiskMapRequest,
    RiskMapResponse,
    RiskWeights,
)
from .spacecraft import catalog_path

EXTENT_M = (-304_000.0, -304_000.0, 304_000.0, 304_000.0)
R_MOON_M = 1_737_400.0
DEFAULT_MAP_RES_M = 2375.0

# Exponents of the four margins in the product (they sum to 1).
WEIGHTS = RiskWeights(slope=0.25, roughness=0.25, power=0.25, comms=0.25)


def _combine(scores: list[float], weights: list[float]) -> float:
    """Weighted geometric mean of 0-100 scores (weighted sum of logs). Any 0 gives 0."""
    log_sum = 0.0
    w_sum = 0.0
    for s, w in zip(scores, weights):
        s = min(100.0, max(0.0, s)) / 100.0
        if s <= 0.0:
            return 0.0
        log_sum += w * math.log(s)
        w_sum += w
    return 100.0 * math.exp(log_sum / w_sum) if w_sum > 0 else 0.0

DEFAULT_LIMITS = {
    "batteryAutonomyHours": 72.0,
    "maxCommsOutageHours": 6.0,
    "maxLandingSlopeDeg": 15.0,
    "maxRoughnessM": 10.0,  # terrain relief: RMS height in each 1 km cell (m)
    "landingAccuracyM": 100.0,
}


def _margin(worst: float, limit: float) -> float:
    if limit <= 0:
        return 0.0 if worst > 0 else 100.0
    return max(0.0, min(100.0, (1.0 - worst / limit) * 100.0))


def _load_craft_limits(spacecraft_id: str) -> dict[str, float]:
    entries = json.loads(catalog_path().read_text(encoding="utf-8"))
    raw = next((e for e in entries if e["id"] == spacecraft_id), None)
    if raw is None:
        raise ValueError(f"unknown spacecraftId: {spacecraft_id}")
    out = dict(DEFAULT_LIMITS)
    for k in DEFAULT_LIMITS:
        if raw.get(k) is not None:
            out[k] = float(raw[k])
    return out


def _merge_limits(craft: dict[str, float], overrides: Any) -> dict[str, float]:
    out = dict(craft)
    if overrides is None:
        return out
    data = overrides.model_dump(exclude_none=True)
    out.update(data)
    return out


def placeholder_measurements(lat_deg: float, lon_deg: float, limits: dict[str, float]) -> dict[str, float]:
    """Deterministic fake DEM/ephemeris until real rasters exist."""
    polar = min(1.0, max(0.0, (abs(lat_deg) - 70.0) / 20.0))
    lon_wave = 0.5 + 0.5 * math.sin(math.radians(lon_deg))
    return {
        "slopeWorstDeg": 4.0 + (1.0 - polar) * 18.0 + lon_wave * 3.0,
        "roughnessWorstM": 0.05 + (1.0 - polar) * 0.8 + lon_wave * 0.1,
        "maxDarkGapHours": limits["batteryAutonomyHours"] * (0.15 + (1.0 - polar) * 0.9),
        "maxNoEarthGapHours": limits["maxCommsOutageHours"]
        * (0.2 + (0.2 if lat_deg < -85 else 0.7) * (1.0 - polar * 0.5)),
    }


def evaluate_from_measurements(limits: dict[str, float], m: dict[str, float]) -> dict[str, Any]:
    slope_gate = m["slopeWorstDeg"] > limits["maxLandingSlopeDeg"]
    rough_gate = m["roughnessWorstM"] > limits["maxRoughnessM"]
    power_gate = m["maxDarkGapHours"] > limits["batteryAutonomyHours"]
    comms_gate = m["maxNoEarthGapHours"] > limits["maxCommsOutageHours"]

    failed: list[str] = []
    if slope_gate:
        failed.append("slope")
    if rough_gate:
        failed.append("roughness")
    if power_gate:
        failed.append("power")
    if comms_gate:
        failed.append("comms")

    factors = {
        "slope": RiskFactorResult(
            score=_margin(m["slopeWorstDeg"], limits["maxLandingSlopeDeg"]),
            gateFailed=slope_gate,
            worst=m["slopeWorstDeg"],
            limit=limits["maxLandingSlopeDeg"],
        ),
        "roughness": RiskFactorResult(
            score=_margin(m["roughnessWorstM"], limits["maxRoughnessM"]),
            gateFailed=rough_gate,
            worst=m["roughnessWorstM"],
            limit=limits["maxRoughnessM"],
        ),
        "power": RiskFactorResult(
            score=_margin(m["maxDarkGapHours"], limits["batteryAutonomyHours"]),
            gateFailed=power_gate,
            worst=m["maxDarkGapHours"],
            limit=limits["batteryAutonomyHours"],
        ),
        "comms": RiskFactorResult(
            score=_margin(m["maxNoEarthGapHours"], limits["maxCommsOutageHours"]),
            gateFailed=comms_gate,
            worst=m["maxNoEarthGapHours"],
            limit=limits["maxCommsOutageHours"],
        ),
    }

    suitable = len(failed) == 0
    if suitable:
        viability = _combine(
            [factors["slope"].score, factors["roughness"].score, factors["power"].score, factors["comms"].score],
            [WEIGHTS.slope, WEIGHTS.roughness, WEIGHTS.power, WEIGHTS.comms],
        )
    else:
        viability = 0.0

    return {
        "viability": viability,
        "risk": 100.0 - viability,
        "suitable": suitable,
        "failedGates": failed,
        "factors": factors,
        "weights": WEIGHTS,
        "diskRadiusM": limits["landingAccuracyM"],
    }


def compute(req: RiskEvaluateRequest) -> RiskEvaluateResponse:
    """Score a site. Uses placeholder measurements until real layers/ephemeris are plugged in."""
    limits = _merge_limits(_load_craft_limits(req.spacecraftId), req.overrides)
    # TODO(W4): sample slope/roughness over landingAccuracyM disk from rasters;
    # TODO(W3): max dark / no-Earth gaps from /ephemeris over [landingUtc, +surfaceStayHours].
    measured = placeholder_measurements(req.site.latDeg, req.site.lonDeg, limits)
    scored = evaluate_from_measurements(limits, measured)
    return RiskEvaluateResponse(
        viability=scored["viability"],
        risk=scored["risk"],
        suitable=scored["suitable"],
        failedGates=scored["failedGates"],
        factors=RiskFactors(**scored["factors"]),
        weights=scored["weights"],
        diskRadiusM=scored["diskRadiusM"],
        placeholder=True,
        notes="PLACEHOLDER measurements; replace with DEM disk stats + ephemeris gap series.",
    )


def _stereo_latlon(x_m: float, y_m: float) -> tuple[float, float]:
    rho = math.hypot(x_m, y_m)
    lat = math.degrees(2.0 * math.atan(rho / (2.0 * R_MOON_M)) - 0.5 * math.pi)
    lon = math.degrees(math.atan2(x_m, y_m))
    return lat, lon


def compute_map(req: RiskMapRequest) -> RiskMapResponse:
    """Parametric polar viability grid for the mission. Swap measurements for real DEM/ephemeris.

    Returns `values` (and optionally later `pngBase64` / `url`). The web client refreshes this
    whenever craft limits or the surface window change.
    """
    limits = _merge_limits(_load_craft_limits(req.spacecraftId), req.overrides)
    res = float(req.resolutionM or DEFAULT_MAP_RES_M)
    xmin, ymin, xmax, ymax = EXTENT_M
    width = max(1, round((xmax - xmin) / res))
    height = max(1, round((ymax - ymin) / res))
    r_max = 2.0 * R_MOON_M * math.tan(math.radians(5.0))  # 80°S
    values: list[float] = []
    # TODO(W4/W3): replace placeholder_measurements with raster + ephemeris sampler using
    # req.landingUtc and req.surfaceStayHours.
    for row in range(height):
        y = ymax - (row + 0.5) * res
        for col in range(width):
            x = xmin + (col + 0.5) * res
            if x * x + y * y > r_max * r_max:
                values.append(-1.0)
                continue
            lat, lon = _stereo_latlon(x, y)
            measured = placeholder_measurements(lat, lon, limits)
            values.append(evaluate_from_measurements(limits, measured)["viability"])
    # Expected viability under a normal landing dispersion, sigma = landing precision (gauss.py).
    import numpy as np

    from .gauss import expect_uniform
    grid = np.array(values, dtype=np.float32).reshape(height, width)
    grid[grid < 0] = np.nan
    grid = expect_uniform(grid, res, limits["landingAccuracyM"])
    values = np.where(np.isfinite(grid), grid, -1.0).astype(float).ravel().tolist()
    return RiskMapResponse(
        extentM=EXTENT_M,
        resolutionM=res,
        width=width,
        height=height,
        valueMin=0,
        valueMax=100,
        units="viability score, 0 = unsuitable, 100 = best",
        values=values,
        placeholder=True,
        notes="PLACEHOLDER parametric map; plug DEM/ephemeris into the per-cell sampler.",
    )
