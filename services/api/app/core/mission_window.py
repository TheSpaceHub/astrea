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
MAX_IMAGES = 32
LAYERS = {
    "pass": ("1 = all constraints met", None),
    "sunLitFraction": ("fraction of the window with the Sun's centre above the skyline", (0, 1)),
    "sunLongestDarkHours": ("longest continuous darkness, hours", None),
    "earthVisibleFraction": ("fraction of the window with Earth's centre above the skyline", (0, 1)),
    "earthLongestBlackoutHours": ("longest continuous comms blackout, hours", None),
}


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


def _colorize(layer: str, out: np.ndarray, h: int, w: int) -> tuple[np.ndarray, dict]:
    """RGBA image of one layer; transparent where there is no data or the cell was not computed."""
    dec = out[:, 4].reshape(h, w)
    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    if layer == "pass":
        ok = np.isin(dec, (2, 3))
        bad = np.isin(dec, (1, 4, 5))
        masked = dec == 0
        rgba[ok] = (46, 204, 113, 230)
        rgba[bad] = (40, 44, 52, 150)
        rgba[masked] = (120, 120, 120, 120)
        return rgba, {"colors": {"pass": "#2ecc71", "fail": "#282c34", "tooSteep": "#787878"}}
    col = {"sunLitFraction": 0, "sunLongestDarkHours": 1, "earthVisibleFraction": 2, "earthLongestBlackoutHours": 3}[layer]
    v = out[:, col].reshape(h, w)
    fin = np.isfinite(v)
    if not fin.any():
        return rgba, {"min": None, "max": None}
    lo, hi = (0.0, 1.0) if "Fraction" in layer else (0.0, float(np.nanpercentile(v[fin], 99)) or 1.0)
    x = np.clip((v - lo) / max(hi - lo, 1e-9), 0, 1)
    if "Hours" in layer:
        x = 1 - x  # more hours of darkness / blackout = worse = darker
    stops = np.array([[30, 30, 60], [37, 99, 235], [245, 158, 11], [254, 240, 138]], dtype=np.float64)
    pos = x * (len(stops) - 1)
    i = np.clip(np.floor(pos).astype(int), 0, len(stops) - 2)
    t = (pos - i)[..., None]
    rgb = stops[i] * (1 - t) + stops[i + 1] * t
    rgba[..., :3] = np.where(fin[..., None], rgb, 0).astype(np.uint8)
    rgba[..., 3] = np.where(fin, 230, 0)
    return rgba, {"min": lo, "max": hi, "note": "computed cells only: decided-by-bound cells show guaranteed values"}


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
    max_slope = req.constraints.maxSlopeDeg if req.constraints else None
    t0 = time.perf_counter()
    with _LOCK:
        start, end, tracks, t_a, t_b = _window(m, req.startUtc, req.days)
        lim, _ = _limits(m, req.constraints)
        out = np.empty((H * W, 5), dtype=np.float32)
        lat_all = np.empty(H * W)
        lon_all = np.empty(H * W)
        st = m.new_stats()
        for ra, rb in m.chunks(r0, r1):
            lat, lon, o, _ = m.solve_chunk(store, ra, rb, c0, c1, tracks, t_a, t_b, lim, max_slope, True, st)
            sl = slice((ra - r0) * W, (rb - r0) * W)
            out[sl], lat_all[sl], lon_all[sl] = o, lat, lon
        dec = out[:, 4]
        passing = np.nonzero(np.isin(dec, (2, 3)))[0]
        # top sites: best guaranteed/exact lit fraction, then re-solved exactly, kept spacingKm apart
        order = passing[np.lexsort((out[passing, 1], -out[passing, 0]))]
        picked = []
        for i in order[: req.top * 20]:
            la, lo = float(lat_all[i]), float(lon_all[i])
            if any(m._dist_km(la, lo, p[0], p[1]) < req.spacingKm for p in picked):
                continue
            rr = min(S13.H - 1, int((90 - la) * S13.PPD))
            cc = int(((lo + 180) % 360) * S13.PPD) % S13.W
            hor = store.read(rr, rr + 1, cc, cc + 1)
            res = np.empty((1, 12))
            m.solve_cells(np.array([la]), np.array([lo]), np.array([float(m.TERRAIN()[rr, cc])]), np.ascontiguousarray(hor),
                          S13.HORIZON_SCALE, tracks[0].args(), tracks[1].args(), t_a, t_b,
                          np.array([m.NO_LIMIT, -1.0, m.NO_LIMIT, -1.0]), res)
            picked.append((la, lo, res[0]))
            if len(picked) >= req.top:
                break
        picked.sort(key=lambda p: (-p[2][0], p[2][1]))
    rgba, legend = _colorize(req.layer, out, H, W)
    from PIL import Image
    img = Image.fromarray(rgba, "RGBA")
    mx = req.maxImageWidth
    if W > mx or H > mx:
        if W > mx and H > mx:  # both too big: shrink evenly, keeping the region's shape
            f = mx / max(W, H)
            size = (max(1, round(W * f)), max(1, round(H * f)))
        else:  # a thin strip: shrink only the long axis, so a polar strip keeps its rows
            size = (min(W, mx), min(H, mx))
        img = img.resize(size, Image.NEAREST)
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    image_id = uuid.uuid4().hex
    _IMAGES[image_id] = buf.getvalue()
    while len(_IMAGES) > MAX_IMAGES:
        _IMAGES.popitem(last=False)
    n = H * W
    return {
        "startUtc": _iso(start), "endUtc": _iso(end), "layer": req.layer,
        "region": {"latMinDeg": 90 - r1 / S13.PPD, "latMaxDeg": 90 - r0 / S13.PPD,
                   "lonMinDeg": -180 + c0 / S13.PPD, "lonMaxDeg": -180 + c1 / S13.PPD},
        "imageUrl": f"/mission/map/{image_id}.png", "imageWidth": img.width, "imageHeight": img.height,
        "legend": {"description": LAYERS[req.layer][0], **legend},
        "cells": {"total": int(n), "passing": int(passing.size), "excludedBySlope": int((dec == 0).sum()),
                  "decidedWithoutSkylines": int(st["bound_fail"] + st["bound_pass"]), "fullySolved": int(st["full"])},
        "backend": m.BACKEND, "seconds": round(time.perf_counter() - t0, 2),
        "topSites": [{"site": {"latDeg": la, "lonDeg": lo}, "sunLitFraction": float(r_[0]),
                      "sunLongestDarkHours": float(r_[1] / 60), "earthVisibleFraction": float(r_[6]),
                      "earthLongestBlackoutHours": float(r_[7] / 60)} for la, lo, r_ in picked],
    }


def image(image_id: str) -> bytes | None:
    return _IMAGES.get(image_id)
