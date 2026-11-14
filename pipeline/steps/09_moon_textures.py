"""Step 09: web textures for the Moon globe (`<MoonCentricScene>`, page /moon).

Inputs (NASA SVS "CGI Moon Kit", kept locally in data/visualizacion de la luna/, never in git):
    lroc_color_poles_16k.tif   LROC WAC colour mosaic, 16384x8192 RGB 8-bit, poles filled
    ldem_64_uint.tif           LOLA elevation, 64 px/deg (23040x11520), uint16 half-metres

Both are simple cylindrical: row 0 = 90N, column 0 = 180W, longitude 0 in the middle.

    python steps/09_moon_textures.py                      # everything, default paths
    python steps/09_moon_textures.py --only slope         # just the relief map
    python steps/09_moon_textures.py --dem-scale 0.5      # override metres per DN

Outputs (small enough for git; the frontend loads them from /moon/...):
    apps/web/public/moon/moon_color_8k.jpg, moon_color_4k.jpg
    apps/web/public/moon/moon_slope_4k.png (the 8k one is also written but stays local:
        ~40 MB, gitignored, and the site only loads the 4k one)
        R = 128 + 127 * clip(dh/d_east / S), G = same for dh/d_north, B = 128, S = SLOPE_SCALE.
        The shader turns it back into a surface normal: no tangent frame needed.
    apps/web/public/moon/moon_textures.json   provenance + encoding
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "data" / "visualizacion de la luna"
OUT = ROOT / "apps" / "web" / "public" / "moon"
R_MOON_M = 1_737_400.0
SLOPE_SCALE = 0.8  # |dh/dx| that maps to the edge of the byte range (about 39 degrees)
Image.MAX_IMAGE_PIXELS = None


def read_resampled(path: Path, width: int, height: int) -> np.ndarray:
    """Area-averaged read straight to the target size, without loading the full raster."""
    try:
        import rasterio
        from rasterio.enums import Resampling

        with rasterio.open(path) as ds:
            data = ds.read(out_shape=(ds.count, height, width), resampling=Resampling.average)
        return np.moveaxis(data, 0, -1)  # (h, w, bands)
    except ImportError:  # Pillow fallback: needs RAM for the full image
        im = Image.open(path)
        if im.mode in ("I;16", "I;16B", "I"):
            im = im.convert("F")
        return np.asarray(im.resize((width, height), Image.BOX))[..., None] if im.mode == "F" \
            else np.asarray(im.convert("RGB").resize((width, height), Image.BOX))


def color(src: Path):
    for w in (8192, 4096):
        rgb = read_resampled(src, w, w // 2)[..., :3]
        out = OUT / f"moon_color_{w // 1024}k.jpg"
        Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8)).save(out, quality=90, optimize=True, progressive=True)
        print(f"wrote {out.relative_to(ROOT)}  {out.stat().st_size / 1e6:.1f} MB")


def slope(src: Path, dem_scale: float | None):
    w = 8192
    dn = read_resampled(src, w, w // 2)[..., 0].astype(np.float64)
    lo, hi = float(dn.min()), float(dn.max())
    # SVS ldem_*_uint: half-metres. Sanity check against LOLA's ~19.9 km total relief.
    scale = dem_scale if dem_scale else 0.5
    relief_km = (hi - lo) * scale / 1000
    print(f"DEM DN range {lo:.0f}..{hi:.0f} -> relief {relief_km:.1f} km at {scale} m/DN (LOLA: ~19.9 km)")
    if not 12 < relief_km < 30:
        print("WARNING: relief looks wrong; pass --dem-scale <metres per DN>")
    h = dn * scale
    ny, nx = h.shape
    dlat = np.pi / ny
    dlon = 2 * np.pi / nx
    lat = (0.5 - (np.arange(ny) + 0.5) / ny) * np.pi
    coslat = np.maximum(np.cos(lat), 0.01)[:, None]
    # east: wraps around in longitude; north: rows go from north to south
    dh_e = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) / (2 * R_MOON_M * dlon * coslat)
    hp = np.vstack([h[:1], h, h[-1:]])
    dh_n = (hp[:-2] - hp[2:]) / (2 * R_MOON_M * dlat)
    def enc(x):
        return np.clip(128 + 127 * np.clip(x / SLOPE_SCALE, -1, 1), 0, 255).round().astype(np.uint8)
    rgb = np.dstack([enc(dh_e), enc(dh_n), np.full_like(enc(dh_e), 128)])
    img = Image.fromarray(rgb)
    for size in (8192, 4096):
        out = OUT / f"moon_slope_{size // 1024}k.png"
        (img if size == w else img.resize((size, size // 2), Image.BOX)).save(out, optimize=True)
        print(f"wrote {out.relative_to(ROOT)}  {out.stat().st_size / 1e6:.1f} MB")
    return scale


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--color", type=Path, default=SRC / "lroc_color_poles_16k.tif")
    ap.add_argument("--dem", type=Path, default=SRC / "ldem_64_uint.tif")
    ap.add_argument("--only", choices=["color", "slope"])
    ap.add_argument("--dem-scale", type=float, help="metres per DN (default 0.5)")
    a = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    meta_path = OUT / "moon_textures.json"
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    if a.only in (None, "color"):
        color(a.color)
        meta["color"] = {"source": a.color.name, "files": ["moon_color_8k.jpg", "moon_color_4k.jpg"]}
    if a.only in (None, "slope"):
        s = slope(a.dem, a.dem_scale)
        meta["slope"] = {"source": a.dem.name, "metresPerDn": s, "slopeScale": SLOPE_SCALE,
                         "files": ["moon_slope_4k.png"],
                         "encoding": "R,G = 128 + 127*clip(dh/dEast, dh/dNorth / slopeScale)"}
    meta["projection"] = "simple cylindrical, row 0 = 90N, column 0 = 180W"
    meta_path.write_text(json.dumps(meta, indent=2))
    print(f"wrote {meta_path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
