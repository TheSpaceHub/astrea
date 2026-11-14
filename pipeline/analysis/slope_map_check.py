"""Compare the team's 508 m slope map with slopes from the LOLA 30 m DEM.

Purpose: before fusing the slope map into the normal-vector estimate (maximum likelihood), find
out what it measures and how much independent information it carries. For every slope-map
point we build four candidate definitions from LDEM_75S_30M and compare:

  A  |mean gradient| over the 508 m block (one plane fitted to the block)
  B  mean of the 30 m slopes inside the block
  C  30 m slope at the nearest DEM pixel (point sample)
  D  DEM averaged into 508 m blocks, then central differences (np.gradient on a downsampled DEM)

30 m gradients come from a least-squares plane fit over each 3x3 window (the MLE of the local
tangent plane under i.i.d. Gaussian height errors; equal weights = Prewitt). Map distances are
corrected for the polar stereographic scale factor k = 1 + (rho / 2R)^2. The plane-fit residual
gives the per-pixel height scatter (noise + sub-30 m roughness).

The slope array's orientation is not assumed: all 8 flips/transposes are tried and the best
correlated one is used. Outputs a text report and a figure in pipeline/out/analysis/.

Run (pipeline venv): python pipeline/analysis/slope_map_check.py
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import rasterio

ROOT = Path(__file__).resolve().parents[2]
DEM = ROOT / "pipeline" / "raw" / "dem" / "lola_polar" / "LDEM_75S_30M.LBL"
SLOPE = ROOT / "data" / "pendiente_polo_sur.npz"
OUT = ROOT / "pipeline" / "out" / "analysis"
R_MOON_M = 1737400.0
STRIP = 2048


def load_slope_map():
    z = np.load(SLOPE)
    return z["pendiente_deg"].astype(np.float64), z["x_km"].astype(np.float64) * 1000, z["y_km"].astype(np.float64) * 1000


def plane_fit_strip(h: np.ndarray, step: float):
    """3x3 least-squares plane fit on a strip with one-row halo above and below.

    Returns (gx, gy, resid_var) for the strip's interior rows, columns 1..-2. gx is dz/dx along
    columns (east in map x), gy is dz/dy along map +y (rows go toward -y, hence the sign).
    """
    left = h[:-2, :-2] + h[1:-1, :-2] + h[2:, :-2]
    right = h[:-2, 2:] + h[1:-1, 2:] + h[2:, 2:]
    top = h[:-2, :-2] + h[:-2, 1:-1] + h[:-2, 2:]
    bottom = h[2:, :-2] + h[2:, 1:-1] + h[2:, 2:]
    gx = (right - left) / (6 * step)
    gy = (top - bottom) / (6 * step)
    s = sum(h[i:i + h.shape[0] - 2, j:j + h.shape[1] - 2] for i in range(3) for j in range(3))
    s2 = sum(h[i:i + h.shape[0] - 2, j:j + h.shape[1] - 2] ** 2 for i in range(3) for j in range(3))
    rss = s2 - s * s / 9 - 6 * step * step * (gx * gx + gy * gy)
    return gx, gy, np.maximum(rss, 0) / 6


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    slope, xs, ys = load_slope_map()
    ny, nx = slope.shape
    dx, dy = xs[1] - xs[0], ys[0] - ys[1]

    with rasterio.open(DEM) as ds:
        t = ds.transform
        step = t.a
        H, W = ds.height, ds.width
        scale = ds.scales[0]
        acc = {k: np.zeros(ny * nx) for k in ("n", "gx", "gy", "slope", "hsum", "rvar")}
        point = np.full(ny * nx, np.nan)
        col_x = t.c + (np.arange(1, W - 1) + 0.5) * step
        ix = np.rint((col_x - xs[0]) / dx).astype(np.int64)
        okx = (ix >= 0) & (ix < nx)
        ptx = np.abs(col_x - (xs[0] + ix * dx)) < step / 2
        for r0 in range(1, H - 1, STRIP):
            r1 = min(r0 + STRIP, H - 1)
            win = rasterio.windows.Window(0, r0 - 1, W, r1 - r0 + 2)
            h = ds.read(1, window=win).astype(np.float64) * scale
            gx, gy, rvar = plane_fit_strip(h, step)
            row_y = t.f - (np.arange(r0, r1) + 0.5) * step
            rho2 = col_x[None, :] ** 2 + row_y[:, None] ** 2
            k = 1 + rho2 / (4 * R_MOON_M ** 2)
            gx, gy = gx * k, gy * k
            iy = np.rint((ys[0] - row_y) / dy).astype(np.int64)
            oky = (iy >= 0) & (iy < ny)
            idx = (iy[:, None] * nx + ix[None, :])
            ok = oky[:, None] & okx[None, :]
            flat = idx[ok]
            sl = np.degrees(np.arctan(np.hypot(gx, gy)))
            for key, val in (("n", np.ones_like(gx)), ("gx", gx), ("gy", gy), ("slope", sl),
                             ("hsum", h[1:-1, 1:-1]), ("rvar", rvar)):
                acc[key] += np.bincount(flat, weights=val[ok], minlength=ny * nx)
            pty = np.abs(row_y - (ys[0] - iy * dy)) < step / 2
            pm = ok & pty[:, None] & ptx[None, :]
            point[idx[pm]] = sl[pm]
            print(f"\r  rows {r1}/{H}", end="", flush=True)
        print()

    n = acc["n"].reshape(ny, nx)
    with np.errstate(invalid="ignore", divide="ignore"):
        mgx, mgy = (acc["gx"].reshape(ny, nx) / n), (acc["gy"].reshape(ny, nx) / n)
        A = np.degrees(np.arctan(np.hypot(mgx, mgy)))
        B = acc["slope"].reshape(ny, nx) / n
        C = point.reshape(ny, nx)
        hb = acc["hsum"].reshape(ny, nx) / n
        gyb, gxb = np.gradient(hb, dy, dx)
        D = np.degrees(np.arctan(np.hypot(gxb, gyb)))
        sigma_pix = np.sqrt(acc["rvar"].sum() / acc["n"].sum())

    def orient(a, i):
        a = np.rot90(a, i % 4)
        return a.T if i >= 4 else a

    best = max(range(8), key=lambda i: _corr(orient(slope, i), A) if orient(slope, i).shape == A.shape else -1)
    S = orient(slope, best)

    lines = [f"slope map orientation: transform #{best} (0 = as stored)",
             f"DEM: {DEM.name}, {H}x{W} px at {step:.0f} m; slope map {ny}x{nx} at {dx:.1f} m",
             f"30 m plane-fit residual (noise + sub-30 m roughness): {sigma_pix:.2f} m RMS",
             "", "definition                              N      bias(deg)  RMS diff  robust sigma  corr"]
    stats = {}
    for name, cand in (("A |mean gradient| over block", A), ("B mean of 30 m slopes", B),
                       ("C 30 m slope at nearest pixel", C), ("D np.gradient on 508 m block means", D)):
        m = np.isfinite(S) & np.isfinite(cand) & (n >= 0.9 * np.nanmedian(n))
        d = S[m] - cand[m]
        mad = 1.4826 * np.median(np.abs(d - np.median(d)))
        stats[name] = (m.sum(), d.mean(), math.sqrt((d ** 2).mean()), mad, _corr(S[m], cand[m]))
        lines.append(f"{name:38s} {m.sum():7d}  {d.mean():+9.3f}  {math.sqrt((d ** 2).mean()):8.3f}  {mad:12.3f}  {_corr(S[m], cand[m]):.5f}")
    report = "\n".join(lines)
    (OUT / "slope_map_check.txt").write_text(report + "\n")
    print(report)
    _figure(S, A, D, stats)


def _corr(a, b):
    m = np.isfinite(a) & np.isfinite(b)
    return float(np.corrcoef(a[m], b[m])[0, 1]) if m.sum() > 10 else -1.0


def _figure(S, A, D, stats):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    best = min(stats, key=lambda k: stats[k][2])
    cand = {"A": A, "D": D}.get(best[0], A)
    fig, ax = plt.subplots(1, 3, figsize=(15, 4.6))
    ax[0].imshow(S, cmap="magma", vmin=0, vmax=30)
    ax[0].set_title("slope map (deg)")
    ax[1].imshow(S - cand, cmap="RdBu_r", vmin=-3, vmax=3)
    ax[1].set_title(f"slope map minus {best[:1]} (deg)")
    m = np.isfinite(S) & np.isfinite(cand)
    ax[2].hexbin(cand[m], S[m], gridsize=120, bins="log", cmap="viridis")
    ax[2].plot([0, 35], [0, 35], "w--", lw=0.8)
    ax[2].set_xlabel(f"{best[:1]} from LOLA 30 m (deg)")
    ax[2].set_ylabel("slope map (deg)")
    for a in ax[:2]:
        a.set_xticks([]); a.set_yticks([])
    fig.tight_layout()
    fig.savefig(OUT / "slope_map_check.png", dpi=110)


if __name__ == "__main__":
    main()
