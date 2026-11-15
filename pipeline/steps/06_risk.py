"""Step 06: landing viability raster from slope + roughness + illumination + Earth visibility.

Until real inputs from steps 3 and 5 exist, writes deterministic PLACEHOLDER PNGs and a
manifest so the 2D/3D UI can ship. Scoring rules match packages/contracts/src/risk.ts:

  gates: slope > θ_max OR roughness > r_max OR dark_gap > battery OR noEarth_gap > 6h → V=0
  else:  V = 0.30 v_slope + 0.25 v_rough + 0.25 v_power + 0.20 v_comms

Raster convention: pixel encodes viability in [0,100] (0 = unsuitable, 100 = best).

    python steps/06_risk.py
    python steps/06_risk.py --publish   # also copy into apps/web/public/layers
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
from pathlib import Path

import numpy as np
from PIL import Image

PIPELINE = Path(__file__).resolve().parents[1]
OUT = PIPELINE / "out"
WEB_LAYERS = PIPELINE.parent / "apps" / "web" / "public" / "layers"

# South polar disk to 80°S (same as LayerManifest placeholder).
EXTENT_M = (-304_000.0, -304_000.0, 304_000.0, 304_000.0)
RES_M = 2375.0
R_MOON_M = 1_737_400.0

# Default mission limits baked into the placeholder map (replace when parametric).
THETA_MAX = 15.0
ROUGH_MAX = 0.5
BATTERY_H = 72.0
COMMS_H = 6.0
# Exponents of the four margins in the product (they sum to 1), as in contracts/risk.ts.
W = dict(slope=0.25, roughness=0.25, power=0.25, comms=0.25)


def rho_for_lat(lat_deg: float) -> float:
    return 2.0 * (R_MOON_M / 1000.0) * math.tan(math.radians(90.0 + lat_deg) / 2.0) * 1000.0


def grid():
    xmin, ymin, xmax, ymax = EXTENT_M
    xs = np.arange(xmin + RES_M / 2, xmax, RES_M)
    ys = np.arange(ymax - RES_M / 2, ymin, -RES_M)  # row 0 = top = +y
    return xs.astype(np.float64), ys.astype(np.float64)


def stereo_latlon(x_m: np.ndarray, y_m: np.ndarray):
    """South polar stereographic (LOLA sense) → lat/lon deg."""
    X, Y = np.meshgrid(x_m, y_m)
    rho = np.hypot(X, Y)
    lat = np.degrees(2.0 * np.arctan(rho / (2.0 * R_MOON_M)) - 0.5 * math.pi)
    lon = np.degrees(np.arctan2(X, Y))  # +x = 90E, +y = 0E
    return lat, lon, X, Y


def placeholder_layers(lat: np.ndarray, lon: np.ndarray):
    """Synthetic fields until PGDA / DEM products are plugged in."""
    polar = np.clip((np.abs(lat) - 70.0) / 20.0, 0.0, 1.0)
    lon_wave = 0.5 + 0.5 * np.sin(np.radians(lon))
    slope_deg = 4.0 + (1.0 - polar) * 18.0 + lon_wave * 3.0
    roughness_m = 0.05 + (1.0 - polar) * 0.8 + lon_wave * 0.1
    # Stand-ins for "max gap in a default stay": worse away from the pole.
    dark_gap_h = BATTERY_H * (0.15 + (1.0 - polar) * 0.9)
    no_earth_h = COMMS_H * (0.2 + np.where(lat < -85.0, 0.2, 0.7) * (1.0 - polar * 0.5))
    illum = np.clip(1.0 - dark_gap_h / (BATTERY_H * 1.2), 0.0, 1.0)
    earth = np.clip(1.0 - no_earth_h / (COMMS_H * 1.2), 0.0, 1.0)
    return slope_deg, roughness_m, dark_gap_h, no_earth_h, illum, earth


def score_viability(slope_deg, roughness_m, dark_gap_h, no_earth_h):
    gate = (
        (slope_deg > THETA_MAX)
        | (roughness_m > ROUGH_MAX)
        | (dark_gap_h > BATTERY_H)
        | (no_earth_h > COMMS_H)
    )
    v_s = np.clip(1.0 - slope_deg / THETA_MAX, 0.0, 1.0)
    v_r = np.clip(1.0 - roughness_m / ROUGH_MAX, 0.0, 1.0)
    v_p = np.clip(1.0 - dark_gap_h / BATTERY_H, 0.0, 1.0)
    v_c = np.clip(1.0 - no_earth_h / COMMS_H, 0.0, 1.0)
    # Weighted geometric mean = product of margins^weight (any margin at 0 gives 0).
    v = (v_s ** W["slope"] * v_r ** W["roughness"] * v_p ** W["power"] * v_c ** W["comms"]) * 100.0
    v = np.where(gate, 0.0, v)
    return v.astype(np.float32)


def save_gray(path: Path, arr: np.ndarray, vmax: float, disk: np.ndarray) -> None:
    img = np.zeros(arr.shape, dtype=np.uint8)
    valid = disk & np.isfinite(arr)
    img[valid] = np.clip(arr[valid] / vmax * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(img, mode="L").save(path)


def layer_entry(id_: str, title: str, url: str, vmin: float, vmax: float, units: str) -> dict:
    return {
        "id": id_,
        "title": title,
        "url": url,
        "format": "png8",
        "projection": "SOUTH_POLAR_STEREO",
        "extentM": list(EXTENT_M),
        "resolutionM": RES_M,
        "valueMin": vmin,
        "valueMax": vmax,
        "units": units,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--publish", action="store_true", help=f"copy PNGs + manifest to {WEB_LAYERS}")
    args = ap.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    xs, ys = grid()
    lat, lon, X, Y = stereo_latlon(xs, ys)
    disk = np.hypot(X, Y) <= rho_for_lat(-80.0)

    slope, rough, dark, no_e, illum, earth = placeholder_layers(lat, lon)
    viability = score_viability(slope, rough, dark, no_e)
    viability = np.where(disk, viability, np.nan)

    files = {
        "risk_placeholder.png": (viability, 100.0),
        "slope_placeholder.png": (slope, 32.5),
        "roughness_placeholder.png": (rough, 2.0),
        "illumination_placeholder.png": (illum, 1.0),
        "earth_visibility_placeholder.png": (earth, 1.0),
    }
    for name, (arr, vmax) in files.items():
        save_gray(OUT / name, np.nan_to_num(arr, nan=0.0), vmax, disk)
        print(f"wrote {OUT / name}")

    manifest = {
        "version": 1,
        "layers": [
            layer_entry("risk", "Landing viability (placeholder)", "risk_placeholder.png", 0, 100,
                        "viability score, 0 = unsuitable, 100 = best"),
            layer_entry("slope", "Slope (placeholder)", "slope_placeholder.png", 0, 32.5, "degrees"),
            layer_entry("roughness", "Roughness (placeholder)", "roughness_placeholder.png", 0, 2, "metres"),
            layer_entry("illumination", "Average illumination (placeholder)",
                        "illumination_placeholder.png", 0, 1, "fraction of time sunlit"),
            layer_entry("earth_visibility", "Earth visibility (placeholder)",
                        "earth_visibility_placeholder.png", 0, 1, "fraction of time Earth visible"),
        ],
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {OUT / 'manifest.json'}")

    if args.publish:
        WEB_LAYERS.mkdir(parents=True, exist_ok=True)
        for name in files:
            shutil.copy2(OUT / name, WEB_LAYERS / name)
        shutil.copy2(OUT / "manifest.json", WEB_LAYERS / "manifest.json")
        print(f"published to {WEB_LAYERS}")


if __name__ == "__main__":
    main()
