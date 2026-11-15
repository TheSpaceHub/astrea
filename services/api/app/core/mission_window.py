"""Power and comms during a mission window: /mission/site and /mission/map.

Thin adapter over pipeline/steps/14_mission_window.py (the solver, its cascade and its GPU path),
so the API and the pipeline give identical answers. It needs data the API image does not carry:

    LUNAR_PIPELINE_DIR   the repo's pipeline/ folder (default: <repo>/pipeline when run in the repo)
    MISSION_SKYLINES_DIR step 15 output (default: <pipeline>/out/horizons_prepared)

and the pipeline's Python packages (numba, rasterio, scipy; numba-cuda for the GPU). Without them
the endpoints answer 503 and the rest of the API is unaffected. /mission/site falls back to
computing the one skyline it needs on the spot when the prepared files are absent.
"""
from __future__ import annotations

import importlib.util
import io
import math
import os
import sys
import threading
import time
import uuid
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import numpy as np

from .paths import repo_root


class MissionDataUnavailable(RuntimeError):
    """The pipeline code, its packages or its data are not present on this server."""


class MissionBusy(RuntimeError):
    """A map is already being computed; maps run one at a time so the GPU is never oversubscribed."""


_LOCK = threading.Lock()
_MAP_SLOT = threading.Lock()  # at most one map at a time; a second request is refused (429), not queued
_STATE: dict = {}
_IMAGES: OrderedDict[str, bytes] = OrderedDict()
MAX_IMAGES = 400  # PNGs kept in memory (each map request makes about 10)
MAX_FILES = 32    # GeoTIFF data files kept (one per map request)
LAYERS = {
    "pass": "all constraints met",
    "passSun": "Sun visible at least minSunFraction of the window",
    "passDark": "longest darkness at most maxDarkHours",
    "passEarth": "Earth visible at least minEarthFraction of the window",
    "passBlackout": "longest comms blackout at most maxBlackoutHours",
    "passSlope": "at least one 59/60 m pixel at or below maxSlopeDeg in the cell",
    "sunLitFraction": "fraction of the window with the Sun's centre above the skyline",
    "sunLongestDarkHours": "longest continuous darkness, hours",
    "earthVisibleFraction": "fraction of the window with Earth's centre above the skyline",
    "earthLongestBlackoutHours": "longest continuous comms blackout, hours",
    "slopeMeanDeg": "mean slope of the 59/60 m terrain in the cell, degrees (time-independent)",
    "slopeMaxDeg": "steepest 59/60 m slope in the cell, degrees (time-independent)",
    "roughnessM": "RMS height about the cell's best-fit plane, from its 59/60 m elevations, metres (time-independent)",
}
SURFACE_BANDS = {"slopeMeanDeg": (1, 0.01), "slopeMaxDeg": (2, 0.01), "roughnessM": (3, 0.01)}  # band, scale
WORSE_WHEN_HIGH = {"sunLongestDarkHours", "earthLongestBlackoutHours", "slopeMeanDeg", "slopeMaxDeg", "roughnessM"}
METRIC_COL = {"sunLitFraction": 0, "sunLongestDarkHours": 1, "earthVisibleFraction": 2, "earthLongestBlackoutHours": 3}
_FILES: OrderedDict[str, bytes] = OrderedDict()


def _pipeline_dir() -> Path:
    env = os.environ.get("LUNAR_PIPELINE_DIR")
    if env:
        return Path(env)
    root = repo_root()
    if root is None:
        raise MissionDataUnavailable("set LUNAR_PIPELINE_DIR to the pipeline folder (mission endpoints)")
    return root / "pipeline"


def _step14():
    """The pipeline's step 14 module, loaded once (heavy imports happen here, not at API start)."""
    if "m" in _STATE:
        return _STATE["m"]
    path = _pipeline_dir() / "steps" / "14_mission_window.py"
    if not path.exists():
        raise MissionDataUnavailable(f"pipeline step 14 not found at {path}")
    try:
        spec = importlib.util.spec_from_file_location("step14", path)
        mod = importlib.util.module_from_spec(spec)
        sys.modules["step14"] = mod
        spec.loader.exec_module(mod)
    except ImportError as exc:  # numba / rasterio not installed on this server
        raise MissionDataUnavailable(f"pipeline packages missing: {exc}") from exc
    try:
        mod.BACKEND = "cuda" if mod.cuda.is_available() else "cpu"
    except Exception:
        mod.BACKEND = "cpu"
    _STATE["m"] = mod
    return mod


def _prepared_dir() -> Path:
    return Path(os.environ.get("MISSION_SKYLINES_DIR", str(_pipeline_dir() / "out" / "horizons_prepared")))


def _missing_bands(m, r0: int, r1: int) -> list[str]:
    """Latitude ranges in rows [r0, r1) whose prepared skyline file is not on disk."""
    S13, folder = m.S13, _prepared_dir()
    out = []
    for a in range((r0 // S13.BAND_ROWS) * S13.BAND_ROWS, r1, S13.BAND_ROWS):
        if not m.S15.az_path(folder, a).exists():
            out.append(f"{90 - (a + S13.BAND_ROWS) / S13.PPD:g}..{90 - a / S13.PPD:g} deg")
    return out


def _store(m, need_files: bool):
    folder = _prepared_dir()
    if any(folder.glob("az_32ppd_r*.tif")):
        return m.Skylines("prepared", folder)
    if need_files:
        raise MissionDataUnavailable(f"no prepared skylines in {folder} (run pipeline steps 13 and 15)")
    if not m.S13.TERRAIN.exists():
        raise MissionDataUnavailable(f"no skylines and no terrain map ({m.S13.TERRAIN}) on this server")
    return m.Skylines("live")


def _parse(utc: str) -> datetime:
    return datetime.fromisoformat(utc.replace("Z", "+00:00")).astimezone(timezone.utc)


def _iso(t: datetime) -> str:
    return t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _limits(m, c) -> tuple[np.ndarray, SimpleNamespace]:
    ns = SimpleNamespace(min_sun=None, max_dark_h=None, min_earth=None, max_blackout_h=None)
    if c is not None:
        ns = SimpleNamespace(min_sun=c.minSunFraction, max_dark_h=c.maxDarkHours,
                             min_earth=c.minEarthFraction, max_blackout_h=c.maxBlackoutHours)
    return m.limits_of(ns), ns


def _window(m, start_utc: str, days: float):
    start = _parse(start_utc)
    end = start + timedelta(days=days)
    tracks = m.body_tracks(start, end)
    t_a = (start - tracks[0].t0).total_seconds() / 60
    t_b = (end - tracks[0].t0).total_seconds() / 60
    return start, end, tracks, t_a, t_b


def site(req) -> dict:
    """Metrics and every rise/set of the Sun and Earth at one site during the window."""
    try:
        return _site(req)
    except SystemExit as exc:  # the pipeline signals missing files this way
        raise MissionDataUnavailable(str(exc)) from exc


def map_query(req) -> dict:
    """Pass/fail and metrics over a region for a window; stores a PNG and returns its id."""
    if not _MAP_SLOT.acquire(blocking=False):
        raise MissionBusy("another map is being computed; try again in a few seconds")
    try:
        return _map_query(req)
    except SystemExit as exc:
        raise MissionDataUnavailable(str(exc)) from exc
    finally:
        _MAP_SLOT.release()


def _site(req) -> dict:
    m = _step14()
    S13 = m.S13
    store = _store(m, need_files=False)
    with _LOCK:
        start, end, tracks, t_a, t_b = _window(m, req.startUtc, req.days)
        lat, lon = req.site.latDeg, req.site.lonDeg
        row = min(S13.H - 1, max(0, int((90 - lat) * S13.PPD)))
        col = int(((lon + 180) % 360) * S13.PPD) % S13.W
        clat, clon = S13.cell_latlon(np.array([row]), np.array([col]))
        hgt = float(m.TERRAIN()[row, col])
        if store.mode == "live" or _missing_bands(m, row, row + 1):  # band not prepared (yet): compute this one
            store = m.Skylines("live")
            hor = S13.to_int16(S13.horizons_cpu(m.TERRAIN(), clat, clon, S13.N_AZ, S13.MAX_DIST_M, S13.CELL_M))
        else:
            hor = store.read(row, row + 1, col, col + 1)
        res = np.empty((1, 12))
        nolim = np.array([m.NO_LIMIT, -1.0, m.NO_LIMIT, -1.0])
        backend = m.BACKEND
        m.BACKEND = "cpu"  # one cell: the CPU is faster than a GPU launch
        try:
            m.solve_cells(clat, clon, np.array([hgt]), np.ascontiguousarray(hor), S13.HORIZON_SCALE,
                          tracks[0].args(), tracks[1].args(), t_a, t_b, nolim, res)
        finally:
            m.BACKEND = backend
        hdeg = hor[0].astype(np.float64) * S13.HORIZON_SCALE
        f = m._frame(float(clat[0]), float(clon[0]), hgt)
        bodies = []
        for k in range(2):
            ev = m.site_events(tracks[k], t_a, t_b, f, hdeg)
            r = res[0, 6 * k:6 * k + 6]
            bodies.append({"visibleFraction": float(r[0]), "longestHiddenHours": float(r[1] / 60),
                           "hiddenPeriods": int(r[2]),
                           "events": [{"utc": _iso(t), "kind": kind} for t, kind in ev]})
        lim, _ = _limits(m, req.constraints)
        has = (lim != nolim).any()
        landable = None
        if m.S15.LANDABLE.exists():
            import rasterio
            from rasterio.windows import Window
            with rasterio.open(m.S15.LANDABLE) as ds:
                v = ds.read(window=Window(col, row, 1, 1))[:, 0, 0]
            landable = [{"maxSlopeDeg": float(s), "landablePct": float(p)}
                        for s, p in zip(m.S15.SLOPE_LIMITS, v) if p != 255]
    return {"site": {"latDeg": float(clat[0]), "lonDeg": float(clon[0])}, "heightM": hgt,
            "startUtc": _iso(start), "endUtc": _iso(end),
            "skyline": {"source": "stored" if store.mode != "live" else "live", "maxDeg": float(hdeg.max()),
                        "minDeg": float(hdeg.min())},
            "sun": bodies[0], "earth": bodies[1], "landable": landable,
            "meetsConstraints": bool(m.meets(res, lim)[0]) if has else None}


def _bool_rgba(ok: np.ndarray, known: np.ndarray, masked: np.ndarray | None = None) -> np.ndarray:
    rgba = np.zeros(ok.shape + (4,), dtype=np.uint8)
    rgba[known & ok] = (46, 204, 113, 230)
    rgba[known & ~ok] = (40, 44, 52, 150)
    if masked is not None:
        rgba[masked] = (120, 120, 120, 120)
    return rgba


BOOL_COLORS = {"pass": "#2ecc71", "fail": "#282c34", "tooSteep": "#787878"}


def _metric_rgba(v: np.ndarray, layer: str) -> tuple[np.ndarray, dict]:
    """Colour ramp (dark = bad, yellow = good); transparent where the value is unknown."""
    rgba = np.zeros(v.shape + (4,), dtype=np.uint8)
    fin = np.isfinite(v)
    if not fin.any():
        return rgba, {"min": None, "max": None}
    if "Fraction" in layer:
        lo, hi = 0.0, 1.0
    elif layer.startswith("slope"):
        lo, hi = 0.0, 30.0
    else:
        lo, hi = 0.0, float(np.nanpercentile(v[fin], 99)) or 1.0
    x = np.clip((v - lo) / max(hi - lo, 1e-9), 0, 1)
    if layer in WORSE_WHEN_HIGH:
        x = 1 - x  # more darkness / blackout / slope / roughness = worse = darker
    stops = np.array([[30, 30, 60], [37, 99, 235], [245, 158, 11], [254, 240, 138]], dtype=np.float64)
    pos = x * (len(stops) - 1)
    i = np.clip(np.floor(pos).astype(int), 0, len(stops) - 2)
    t = (pos - i)[..., None]
    rgb = stops[i] * (1 - t) + stops[i + 1] * t
    rgba[..., :3] = np.where(fin[..., None], rgb, 0).astype(np.uint8)
    rgba[..., 3] = np.where(fin, 230, 0)
    return rgba, {"min": lo, "max": hi}


def _sample_index(H: int, W: int, mx: int) -> tuple[np.ndarray, np.ndarray]:
    """Row/column indices of the output pixels (nearest cell), shared by the images and the data file."""
    if W > mx and H > mx:  # both too big: shrink evenly, keeping the region's shape
        f = mx / max(W, H)
        h2, w2 = max(1, round(H * f)), max(1, round(W * f))
    else:  # a thin strip only shrinks along its long axis, so a polar strip keeps its rows
        h2, w2 = min(H, mx), min(W, mx)
    return (np.floor((np.arange(h2) + 0.5) * H / h2).astype(int), np.floor((np.arange(w2) + 0.5) * W / w2).astype(int))


def _store_bytes(cache: OrderedDict, data: bytes) -> str:
    key = uuid.uuid4().hex
    cache[key] = data
    while len(cache) > (MAX_FILES if cache is _FILES else MAX_IMAGES):
        cache.popitem(last=False)
    return key


def _png(rgba: np.ndarray) -> str:
    from PIL import Image
    buf = io.BytesIO()
    Image.fromarray(rgba, "RGBA").save(buf, "PNG", optimize=True)
    return _store_bytes(_IMAGES, buf.getvalue())


def _geotiff(bands: dict[str, np.ndarray], region: dict) -> str:
    """Float32 GeoTIFF (lat/lon, north up) of the per-pixel numbers, one named band per quantity."""
    import rasterio
    from rasterio.io import MemoryFile
    from rasterio.transform import from_bounds
    names = list(bands)
    h, w = bands[names[0]].shape
    tr = from_bounds(region["lonMinDeg"], region["latMinDeg"], region["lonMaxDeg"], region["latMaxDeg"], w, h)
    with MemoryFile() as mf:
        with mf.open(driver="GTiff", width=w, height=h, count=len(names), dtype="float32", nodata=np.nan,
                     crs="+proj=longlat +R=1737400 +no_defs", transform=tr, compress="deflate", predictor=3) as ds:
            for k, n in enumerate(names, 1):
                ds.write(bands[n].astype(np.float32), k)
                ds.set_band_description(k, n)
        return _store_bytes(_FILES, mf.read())


def _surface(m, r0: int, r1: int, c0: int, c1: int) -> dict[str, np.ndarray]:
    """Slope and roughness per cell for the window (flattened, NaN where unknown); {} if the 1 km
    surface map (pipeline step 15 --surface) is not on this server."""
    path = m.S15.SURFACE
    if not path.exists():
        return {}
    import rasterio
    from rasterio.windows import Window
    with rasterio.open(path) as ds:
        a = ds.read(window=Window(c0, r0, c1 - c0, r1 - r0)).astype(np.float32)
        a[a == ds.nodata] = np.nan
    return {name: a[band - 1].ravel() * scale for name, (band, scale) in SURFACE_BANDS.items()}


def _top_sites(m, cand, rank_keys, lat_all, lon_all, W, req, vals):
    """Best passing cells: the best per 1 deg tile first (so one cluster cannot fill the list), then
    greedily kept spacingKm apart. `vals` holds each cell's exact metrics (lit, dark h, earth, blackout h)."""
    S13 = m.S13
    if cand.size == 0 or req.top == 0:
        return []
    order = cand[np.lexsort(rank_keys[::-1])]
    tile = (order // W) // S13.PPD * 1000 + (order % W) // S13.PPD
    _, first = np.unique(tile, return_index=True)
    picked = []
    for i in order[np.sort(first)]:
        la, lo = float(lat_all[i]), float(lon_all[i])
        if any(m._dist_km(la, lo, p[0], p[1]) < req.spacingKm for p in picked):
            continue
        picked.append((la, lo, [float(x) for x in vals[i]]))
        if len(picked) >= req.top:
            break
    picked.sort(key=lambda p: (-p[2][0], p[2][1], -p[2][2], p[2][3]))
    return [{"site": {"latDeg": la, "lonDeg": lo}, "sunLitFraction": v[0], "sunLongestDarkHours": v[1],
             "earthVisibleFraction": v[2], "earthLongestBlackoutHours": v[3]} for la, lo, v in picked]


def _map_query(req) -> dict:
    m = _step14()
    S13 = m.S13
    store = _store(m, need_files=True)
    r = req.region
    lat0, lat1 = (r.latMinDeg, r.latMaxDeg) if r else (-90.0, 90.0)
    lon0, lon1 = (r.lonMinDeg, r.lonMaxDeg) if r else (-180.0, 180.0)
    r0, r1 = int((90 - lat1) * S13.PPD), min(S13.H, int(math.ceil((90 - lat0) * S13.PPD)))
    c0, c1 = int((lon0 + 180) * S13.PPD), min(S13.W, int(math.ceil((lon1 + 180) * S13.PPD)))
    H, W = r1 - r0, c1 - c0
    missing = _missing_bands(m, r0, r1)
    if missing:
        raise MissionDataUnavailable(f"skylines not prepared yet for latitudes {', '.join(missing)} (pipeline step 15)")
    c = req.constraints
    max_slope = c.maxSlopeDeg if c else None
    t0 = time.perf_counter()
    with _LOCK:
        start, end, tracks, t_a, t_b = _window(m, req.startUtc, req.days)
        lim, _ = _limits(m, c)
        out = np.empty((H * W, 5), dtype=np.float32)
        lat_all = np.empty(H * W)
        lon_all = np.empty(H * W)
        st = m.new_stats()
        for ra, rb in m.chunks(r0, r1):
            # every cell fully solved (no bounds, no early stop), so every metric is exact everywhere;
            # the slope limit is applied afterwards as its own condition
            lat, lon, o, _ = m.solve_chunk(store, ra, rb, c0, c1, tracks, t_a, t_b, lim, None, False, st)
            sl = slice((ra - r0) * W, (rb - r0) * W)
            out[sl], lat_all[sl], lon_all[sl] = o, lat, lon
        sun, dark, earth, blk = out[:, 0], out[:, 1], out[:, 2], out[:, 3]
        known = np.isfinite(sun)
        slope_ok = m.landable_ok(r0, r1, c0, c1, max_slope) if max_slope else None
        conds: dict[str, np.ndarray] = {}
        if c is not None:
            if c.minSunFraction is not None:
                conds["passSun"] = sun >= c.minSunFraction
            if c.maxDarkHours is not None:
                conds["passDark"] = dark <= c.maxDarkHours
            if c.minEarthFraction is not None:
                conds["passEarth"] = earth >= c.minEarthFraction
            if c.maxBlackoutHours is not None:
                conds["passBlackout"] = blk <= c.maxBlackoutHours
        if slope_ok is not None:
            conds["passSlope"] = slope_ok
        all_ok = known.copy()
        for v in conds.values():
            all_ok &= v
        cand = np.nonzero(all_ok)[0]
        surface = _surface(m, r0, r1, c0, c1)
        rank = (-sun[cand], dark[cand], -earth[cand], blk[cand])
        top = _top_sites(m, cand, rank, lat_all, lon_all, W, req, out[:, :4])
    region = {"latMinDeg": 90 - r1 / S13.PPD, "latMaxDeg": 90 - r0 / S13.PPD,
              "lonMinDeg": -180 + c0 / S13.PPD, "lonMaxDeg": -180 + c1 / S13.PPD}
    ri, ci = _sample_index(H, W, req.maxImageWidth)
    pick = lambda v: v.reshape(H, W)[np.ix_(ri, ci)]
    images = []
    for layer in ["pass", *conds, *METRIC_COL, *surface]:
        if layer == "pass":
            rgba, leg = _bool_rgba(pick(all_ok), pick(known)), {"colors": BOOL_COLORS}
        elif layer in conds:
            rgba, leg = _bool_rgba(pick(conds[layer]), np.ones_like(pick(known)) if layer == "passSlope" else pick(known)), \
                {"colors": {"pass": BOOL_COLORS["pass"], "fail": BOOL_COLORS["fail"]}}
        elif layer in surface:
            rgba, leg = _metric_rgba(pick(surface[layer]), layer)
        else:
            rgba, leg = _metric_rgba(pick(out[:, METRIC_COL[layer]]), layer)
        images.append({"layer": layer, "url": f"/mission/map/{_png(rgba)}.png", "description": LAYERS[layer], **leg})
    main_img = next((i for i in images if i["layer"] == req.layer), images[0])
    bands = {n: pick(out[:, k]) for n, k in METRIC_COL.items()}
    bands["pass"] = np.where(pick(known), pick(all_ok).astype(np.float32), np.nan)
    if slope_ok is not None:
        bands["landable"] = pick(slope_ok).astype(np.float32)
    for name, v in surface.items():
        bands[name] = pick(v)
    legend = {k: v for k, v in main_img.items() if k not in ("layer", "url")}
    return {
        "startUtc": _iso(start), "endUtc": _iso(end), "layer": main_img["layer"], "region": region,
        "imageUrl": main_img["url"], "imageWidth": int(ci.size), "imageHeight": int(ri.size), "legend": legend,
        "images": images, "dataUrl": f"/mission/data/{_geotiff(bands, region)}.tif",
        "cells": {"total": int(H * W), "passing": int(cand.size),
                  "excludedBySlope": int((~slope_ok).sum()) if slope_ok is not None else 0},
        "backend": m.BACKEND, "seconds": round(time.perf_counter() - t0, 2), "topSites": top,
    }


def data_file(data_id: str) -> bytes | None:
    return _FILES.get(data_id)


def image(image_id: str) -> bytes | None:
    return _IMAGES.get(image_id)
