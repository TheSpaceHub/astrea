"""Power and comms during a mission window: /mission/site and /mission/map.

Thin adapter over pipeline/steps/14_mission_window.py (the solver, its cascade and its GPU path),
so the API and the pipeline give identical answers. It needs data the API image does not carry:

    LUNAR_PIPELINE_DIR   the repo's pipeline/ folder (default: <repo>/pipeline when run in the repo)
    MISSION_REDUCED_DIR  step 15 --reduce output, used when present (default: <pipeline>/out/horizons_reduced)
    MISSION_SKYLINES_DIR step 15 prepared output, the fallback (default: <pipeline>/out/horizons_prepared)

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
_STATE: dict = {}
# Map images and data files live on disk (RAM-backed /dev/shm where available), so every API worker
# process can serve what any other one computed. Oldest files are deleted beyond these counts.
STORE_DIR = Path(os.environ.get("MISSION_STORE_DIR") or
                 ("/dev/shm/lunar-mission" if Path("/dev/shm").is_dir() else "/tmp/lunar-mission"))
_IMAGES = "png"
_FILES = "tif"
MAX_IMAGES = 400  # PNGs kept (each map request makes about 12)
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
    "viability": "expected landing viability 0-100 (gates + margins as /risk), averaged over a normal landing "
                 "dispersion of sigma = landingSigmaM",
    "passProbability": "probability of touching down in a cell that passes every viability gate, under a normal "
                       "landing dispersion of sigma = landingSigmaM",
}
# The viability layers, same scoring as packages/contracts/src/risk.ts evaluateLandingRisk.
RISK_LAYERS = ("viability", "passProbability")
VIABLE_PCT = 99.0  # worst slope in a cell = the slope at which 99 % of its 59/60 m pixels are landable
SURFACE_BANDS = {"slopeMeanDeg": (1, 0.01), "slopeMaxDeg": (2, 0.01), "roughnessM": (3, 0.01)}  # band, scale
WORSE_WHEN_HIGH = {"sunLongestDarkHours", "earthLongestBlackoutHours", "slopeMeanDeg", "slopeMaxDeg", "roughnessM"}
# Maps solve one 1 km cell per MAP_STRIDE x MAP_STRIDE block (default 5: ~5 km grid, 4 % of the cells).
# A server with only a coarse skyline pack (step 15 --coarse N, e.g. the CPU backup) sets N here.
MAP_STRIDE = int(os.environ.get("MISSION_MAP_STRIDE", "5"))
METRIC_COL = {"sunLitFraction": 0, "sunLongestDarkHours": 1, "earthVisibleFraction": 2, "earthLongestBlackoutHours": 3}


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


def _reduced_dir() -> Path:
    return Path(os.environ.get("MISSION_REDUCED_DIR", str(_pipeline_dir() / "out" / "horizons_reduced")))


def _missing_bands(m, store, r0: int, r1: int) -> list[str]:
    """Latitude ranges in rows [r0, r1) whose skylines are not on disk for this store."""
    S13 = m.S13
    out = []
    for a in range((r0 // S13.BAND_ROWS) * S13.BAND_ROWS, r1, S13.BAND_ROWS):
        if not store.has_band(a):
            out.append(f"{90 - (a + S13.BAND_ROWS) / S13.PPD:g}..{90 - a / S13.PPD:g} deg")
    return out


def _store(m, need_files: bool):
    """Reduced skylines when present (kept on the GPU for maps), else step 15's prepared files."""
    if "store" in _STATE:
        return _STATE["store"]
    red = _reduced_dir()
    if any(red.glob("r*/values.npy")):
        _STATE["store"] = m.Skylines("reduced", red)
        return _STATE["store"]
    folder = _prepared_dir()
    if any(folder.glob("az_32ppd_r*.tif")):
        return m.Skylines("prepared", folder)
    coarse = sorted(_pipeline_dir().glob("out/horizons_coarse_s*/meta.json"))
    if coarse:  # low-resolution pack: every MAP_STRIDE-th cell; other cells use the nearest stored one
        _STATE["store"] = m.Skylines("coarse", coarse[0].parent)
        return _STATE["store"]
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
    import fcntl
    STORE_DIR.mkdir(parents=True, exist_ok=True)
    # one map at a time across all worker processes (the GPU and RAM are sized for one); a second
    # request is refused (429), not queued
    with open(STORE_DIR / "map.lock", "w") as slot:
        try:
            fcntl.flock(slot, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise MissionBusy("another map is being computed; try again in a few seconds") from None
        try:
            return _map_query(req)
        except SystemExit as exc:
            raise MissionDataUnavailable(str(exc)) from exc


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
        if store.mode == "live" or _missing_bands(m, store, row, row + 1):  # band not prepared (yet): compute this one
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
        surface = None
        if m.S15.SURFACE.exists():  # the cell's slope and roughness, as the map's surface layers
            import rasterio
            from rasterio.windows import Window
            with rasterio.open(m.S15.SURFACE) as ds:
                sv = ds.read(window=Window(col, row, 1, 1))[:, 0, 0].astype(np.float64)
                nodata = ds.nodata
            surface = {name: (None if sv[band - 1] == nodata else float(sv[band - 1] * scale))
                       for name, (band, scale) in SURFACE_BANDS.items()}
    return {"site": {"latDeg": float(clat[0]), "lonDeg": float(clon[0])}, "heightM": hgt,
            "surface": surface,
            "startUtc": _iso(start), "endUtc": _iso(end),
            "skyline": {"source": "stored" if store.mode != "live" else "live", "maxDeg": float(hdeg.max()),
                        "minDeg": float(hdeg.min())},
            "sun": bodies[0], "earth": bodies[1], "landable": landable,
            "meetsConstraints": bool(m.meets(res, lim)[0]) if has else None}


# Images are 8-bit palette PNGs (one byte per pixel, transparency per palette entry): 4x less to
# encode and to download than RGBA.
_BOOL_PAL = np.array([(0, 0, 0, 0), (46, 204, 113, 230), (40, 44, 52, 150), (120, 120, 120, 120)], dtype=np.uint8)


def _bool_idx(ok: np.ndarray, known: np.ndarray, masked: np.ndarray | None = None):
    code = np.where(known, np.where(ok, 1, 2), 0).astype(np.uint8)
    if masked is not None:
        code[masked] = 3
    return code, _BOOL_PAL


BOOL_COLORS = {"pass": "#2ecc71", "fail": "#282c34", "tooSteep": "#787878"}
_RAMP_N = 255  # ramp palette entries; entry 255 is transparent (unknown value)


def _ramp_pal(reverse: bool) -> np.ndarray:
    """The colour ramp (dark = bad, yellow = good) sampled at _RAMP_N points, plus a transparent entry."""
    x = np.linspace(0.0, 1.0, _RAMP_N)
    if reverse:
        x = 1 - x
    stops = np.array([[30, 30, 60], [37, 99, 235], [245, 158, 11], [254, 240, 138]], dtype=np.float64)
    pos = x * (len(stops) - 1)
    i = np.clip(np.floor(pos).astype(int), 0, len(stops) - 2)
    t = (pos - i)[..., None]
    pal = np.zeros((_RAMP_N + 1, 4), dtype=np.uint8)
    pal[:_RAMP_N, :3] = (stops[i] * (1 - t) + stops[i + 1] * t).astype(np.uint8)
    pal[:_RAMP_N, 3] = 230
    return pal


_PALS = {False: _ramp_pal(False), True: _ramp_pal(True)}


def _risk_pal() -> np.ndarray:
    """Risk scoring scale (same as RISK_SCALE in packages/contracts/src/risk.ts): red and fully
    transparent at 0, yellow half-opaque at 0.12, green from 0.45 up; plus the transparent
    'unknown' entry."""
    stops = np.array([
        [0.0, 239, 68, 68, 0.0],
        [0.12, 234, 179, 8, 0.6],
        [0.45, 34, 197, 94, 0.95],
        [1.0, 34, 197, 94, 1.0],
    ], dtype=np.float64)
    x = np.linspace(0.0, 1.0, _RAMP_N)
    pal = np.zeros((_RAMP_N + 1, 4), dtype=np.uint8)
    for k in range(4):
        col = np.interp(x, stops[:, 0], stops[:, k + 1])
        pal[:_RAMP_N, k] = np.round(col * 255 if k == 3 else col).astype(np.uint8)
    return pal


_RISK_PAL = _risk_pal()


def _metric_idx(v: np.ndarray, layer: str):
    """Colour ramp (dark = bad, yellow = good) as palette indices; transparent where the value is unknown."""
    fin = np.isfinite(v)
    rev = layer in WORSE_WHEN_HIGH  # more darkness / blackout / slope / roughness = worse = darker
    if not fin.any():
        return np.full(v.shape, _RAMP_N, dtype=np.uint8), _PALS[rev], {"min": None, "max": None}
    if "Fraction" in layer or layer == "passProbability":
        lo, hi = 0.0, 1.0
    elif layer == "viability":
        lo, hi = 0.0, 100.0
    elif layer.startswith("slope"):
        lo, hi = 0.0, 30.0
    else:
        lo, hi = 0.0, float(np.nanpercentile(v[fin], 99)) or 1.0
    x = np.clip((v.astype(np.float32) - np.float32(lo)) / np.float32(max(hi - lo, 1e-9)), 0, 1)
    idx = np.where(fin, x * (_RAMP_N - 1) + 0.5, _RAMP_N).astype(np.uint8)
    pal = _RISK_PAL if layer in RISK_LAYERS else _PALS[rev]
    return idx, pal, {"min": lo, "max": hi}


def _png_indexed(idx: np.ndarray, pal: np.ndarray) -> bytes:
    """Palette PNG, fast compression (level 1)."""
    from PIL import Image
    im = Image.fromarray(np.ascontiguousarray(idx), "P")
    im.putpalette(pal[:, :3].ravel().tolist())
    buf = io.BytesIO()
    im.save(buf, "PNG", compress_level=1, transparency=bytes(pal[:, 3].tolist()))
    return buf.getvalue()


def _sample_index(H: int, W: int, mx: int) -> tuple[np.ndarray, np.ndarray]:
    """Row/column indices of the output pixels (nearest cell), shared by the images and the data file."""
    if W > mx and H > mx:  # both too big: shrink evenly, keeping the region's shape
        f = mx / max(W, H)
        h2, w2 = max(1, round(H * f)), max(1, round(W * f))
    else:  # a thin strip only shrinks along its long axis, so a polar strip keeps its rows
        h2, w2 = min(H, mx), min(W, mx)
    return (np.floor((np.arange(h2) + 0.5) * H / h2).astype(int), np.floor((np.arange(w2) + 0.5) * W / w2).astype(int))


def _store_bytes(kind: str, data: bytes, key: str | None = None) -> str:
    key = key or uuid.uuid4().hex
    STORE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = STORE_DIR / f".{key}.{kind}"
    tmp.write_bytes(data)
    tmp.replace(STORE_DIR / f"{key}.{kind}")  # atomic: readers never see a partial file
    aged = []
    for p in STORE_DIR.glob(f"*.{kind}"):
        try:
            aged.append((p.stat().st_mtime, p))
        except FileNotFoundError:  # removed meanwhile by another worker
            pass
    aged.sort()
    for _, p in aged[:max(0, len(aged) - (MAX_FILES if kind == _FILES else MAX_IMAGES))]:
        p.unlink(missing_ok=True)
    return key


def _load_bytes(kind: str, key: str) -> bytes | None:
    if not (len(key) == 32 and all(c in "0123456789abcdef" for c in key)):
        return None
    try:
        return (STORE_DIR / f"{key}.{kind}").read_bytes()
    except FileNotFoundError:
        return None


def _geotiff_later(bands: dict[str, np.ndarray], region: dict) -> str:
    """Id of the GeoTIFF, written in the background: it is downloaded only on request, so the map
    response does not wait for it (data_file waits for it instead)."""
    key = uuid.uuid4().hex
    STORE_DIR.mkdir(parents=True, exist_ok=True)
    pending = STORE_DIR / f"{key}.pending"
    pending.touch()

    def write():
        try:
            _geotiff(bands, region, key)
        finally:
            pending.unlink(missing_ok=True)

    threading.Thread(target=write, name="geotiff", daemon=True).start()
    return key


def _geotiff(bands: dict[str, np.ndarray], region: dict, key: str | None = None) -> str:
    """Float32 GeoTIFF (lat/lon, north up) of the per-pixel numbers, one named band per quantity."""
    import rasterio
    from rasterio.io import MemoryFile
    from rasterio.transform import from_bounds
    names = list(bands)
    h, w = bands[names[0]].shape
    tr = from_bounds(region["lonMinDeg"], region["latMinDeg"], region["lonMaxDeg"], region["latMaxDeg"], w, h)
    with MemoryFile() as mf:
        with mf.open(driver="GTiff", width=w, height=h, count=len(names), dtype="float32", nodata=np.nan,
                     crs="+proj=longlat +R=1737400 +no_defs", transform=tr, compress="zstd", zstd_level=1,
                     predictor=3, num_threads="all_cpus") as ds:
            for k, n in enumerate(names, 1):
                ds.write(bands[n].astype(np.float32), k)
                ds.set_band_description(k, n)
        return _store_bytes(_FILES, mf.read(), key)


_SURF: dict = {}


def _surface_grid(m):
    """The surface map at the map grid's cells for the whole Moon (read once per worker, ~32 MB):
    {name: (rows, cols) float32}, or {} if the 1 km surface map (step 15 --surface) is absent."""
    path = m.S15.SURFACE
    if not path.exists():
        return {}
    key = (str(path), path.stat().st_mtime, MAP_STRIDE)
    if _SURF.get("key") != key:
        import rasterio
        rr, cc = m.grid_rc(0, m.S13.H, 0, m.S13.W, MAP_STRIDE)
        out = {}
        with rasterio.open(path) as ds:
            for name, (band, scale) in SURFACE_BANDS.items():
                a = ds.read(band)[np.ix_(rr, cc)].astype(np.float32)
                a[a == ds.nodata] = np.nan
                out[name] = a * np.float32(scale)
        _SURF.update(key=key, grid=out)
    return _SURF["grid"]


def _surface(m, r0: int, r1: int, c0: int, c1: int, rr: np.ndarray, cc: np.ndarray) -> dict[str, np.ndarray]:
    """Slope and roughness at the solved cells rr x cc (flattened, NaN where unknown); {} if the 1 km
    surface map (pipeline step 15 --surface) is not on this server."""
    path = m.S15.SURFACE
    if not path.exists():
        return {}
    off = MAP_STRIDE // 2
    if ((rr - off) % MAP_STRIDE == 0).all() and ((cc - off) % MAP_STRIDE == 0).all():  # on the cached grid
        g = _surface_grid(m)
        ix = np.ix_((rr - off) // MAP_STRIDE, (cc - off) // MAP_STRIDE)
        return {name: v[ix].ravel() for name, v in g.items()}
    import rasterio
    from rasterio.windows import Window
    with rasterio.open(path) as ds:
        a = ds.read(window=Window(c0, r0, c1 - c0, r1 - r0)).astype(np.float32)
        a[a == ds.nodata] = np.nan
    a = a[:, (rr - r0)[:, None], (cc - c0)[None, :]]
    return {name: a[band - 1].ravel() * scale for name, (band, scale) in SURFACE_BANDS.items()}


_LAND: dict = {}


def _landable_grid(m):
    """Landable % per slope limit (pipeline step 15 --landable) at the map grid's cells for the whole
    Moon, (bands, rows, cols) uint8 with 255 = unknown, read once per worker (~19 MB); None if absent."""
    path = m.S15.LANDABLE
    if not path.exists():
        return None
    key = (str(path), path.stat().st_mtime, MAP_STRIDE)
    if _LAND.get("key") != key:
        import rasterio
        rr, cc = m.grid_rc(0, m.S13.H, 0, m.S13.W, MAP_STRIDE)
        with rasterio.open(path) as ds:
            grid = np.stack([ds.read(b)[np.ix_(rr, cc)] for b in range(1, ds.count + 1)])
        _LAND.update(key=key, grid=grid)
    return _LAND["grid"]


def _landable(m, r0: int, r1: int, c0: int, c1: int, rr: np.ndarray, cc: np.ndarray) -> np.ndarray | None:
    """Landable % at the solved cells rr x cc, (len(SLOPE_LIMITS), n) float32 with NaN where unknown;
    None if the landable map is not on this server."""
    path = m.S15.LANDABLE
    if not path.exists():
        return None
    off = MAP_STRIDE // 2
    if ((rr - off) % MAP_STRIDE == 0).all() and ((cc - off) % MAP_STRIDE == 0).all():
        g = _landable_grid(m)
        a = g[:, ((rr - off) // MAP_STRIDE)[:, None], ((cc - off) // MAP_STRIDE)[None, :]]
    else:
        import rasterio
        from rasterio.windows import Window
        with rasterio.open(path) as ds:
            a = ds.read(window=Window(c0, r0, c1 - c0, r1 - r0))
        a = a[:, (rr - r0)[:, None], (cc - c0)[None, :]]
    a = a.reshape(a.shape[0], -1).astype(np.float32)
    a[a == 255] = np.nan
    return a


def slope_worst_from_landable(pct: np.ndarray, limits) -> np.ndarray:
    """Worst slope per cell from its landable curve: the slope at which VIABLE_PCT % of the cell's
    pixels are landable, interpolated between slope limits (as slopeWorstFromLandable in risk.ts).
    pct: (len(limits), n) with NaN = unknown. NaN where the cell has no known value at all."""
    n = pct.shape[1]
    res = np.full(n, np.nan, dtype=np.float64)
    prev_s = np.full(n, np.nan)
    prev_p = np.full(n, np.nan)
    for k in np.argsort(limits):
        s = float(limits[k])
        p = pct[k].astype(np.float64)
        valid = np.isfinite(p)
        hit = valid & np.isnan(res) & (p >= VIABLE_PCT)
        span = p - prev_p
        with np.errstate(invalid="ignore", divide="ignore"):
            t = np.where(span <= 1e-9, 1.0, (VIABLE_PCT - prev_p) / span)
        val = np.where(np.isnan(prev_p), s, prev_s + t * (s - prev_s))
        res = np.where(hit, val, res)
        prev_s = np.where(valid, s, prev_s)
        prev_p = np.where(valid, p, prev_p)
    return np.where(np.isnan(res), prev_s, res)  # never reaches 99 %: the steepest limit, as risk.ts


def viability_of(factors: list[tuple[np.ndarray, float]]) -> tuple[np.ndarray, np.ndarray]:
    """Viability 0-100 and suitability (1/0) per cell from (worst, limit) pairs, the formula of
    evaluateLandingRisk (risk.ts / risk.py): any worst > limit fails a gate (viability 0); otherwise
    the equally weighted geometric mean of the margins 100 * (1 - worst / limit). NaN where any
    input is unknown."""
    n = factors[0][0].size
    known = np.ones(n, dtype=bool)
    gate = np.zeros(n, dtype=bool)
    zero = np.zeros(n, dtype=bool)
    log_sum = np.zeros(n)
    for worst, limit in factors:
        w = worst.astype(np.float64)
        known &= np.isfinite(w)
        gate |= w > limit
        if limit <= 0:
            s = np.where(w > 0, 0.0, 100.0)
        else:
            s = np.clip((1.0 - w / limit) * 100.0, 0.0, 100.0)
        zero |= s <= 0
        log_sum += np.log(np.maximum(s, 1e-12) / 100.0)
    v = np.where(gate | zero, 0.0, 100.0 * np.exp(log_sum / len(factors)))
    v = np.where(known, v, np.nan).astype(np.float32)
    ok = np.where(known, (~gate).astype(np.float32), np.nan).astype(np.float32)
    return v, ok


def _risk_factors(m, c, out, surface, r0, r1, c0, c1, rr, cc):
    """(worst, limit) per viability factor for the solved cells, for the limits the request gives."""
    if c is None:
        return []
    factors = []
    if c.maxDarkHours is not None:
        factors.append((out[:, 1], float(c.maxDarkHours)))
    if c.maxBlackoutHours is not None:
        factors.append((out[:, 3], float(c.maxBlackoutHours)))
    if c.maxSlopeDeg is not None:
        pct = _landable(m, r0, r1, c0, c1, rr, cc)
        if pct is not None:
            factors.append((slope_worst_from_landable(pct, m.S15.SLOPE_LIMITS), float(c.maxSlopeDeg)))
        elif "slopeMaxDeg" in surface:
            factors.append((surface["slopeMaxDeg"], float(c.maxSlopeDeg)))
    if getattr(c, "maxRoughnessM", None) is not None and "roughnessM" in surface:
        factors.append((surface["roughnessM"], float(c.maxRoughnessM)))
    return factors


def warm(m) -> None:
    """One-time per-worker loads, called at startup: terrain, the surface map grid, and the map grid's
    skylines on the GPU (~0.4 GB per worker)."""
    m.TERRAIN()
    _surface_grid(m)
    _landable_grid(m)
    try:
        _long_term_data(m)
    except MissionDataUnavailable:
        pass
    store = _store(m, need_files=False)
    if m.BACKEND == "cuda" and store.mode == "reduced":
        m.grid_store(store, MAP_STRIDE).upload_all()
        start = datetime(2030, 1, 1, tzinfo=timezone.utc)  # compile the GPU kernels on a small region
        tracks = m.body_tracks(start, start + timedelta(days=1))
        t_a = (start - tracks[0].t0).total_seconds() / 60
        with _LOCK:
            m.solve_grid(store, 2880, 2960, 0, 800, MAP_STRIDE, tracks, t_a, t_a + 1440.0)
    # one site: compiles the CPU solver (built from generated source, so numba cannot cache it on disk)
    _site(SimpleNamespace(site=SimpleNamespace(latDeg=-89.45, lonDeg=-137.0), startUtc="2030-01-01T00:00:00Z", days=1.0,
                          constraints=None))


def _top_sites(m, all_ok, vals, lat_all, lon_all, rows, cols, window_h, req, viability=None, prob=None):
    """Best cells: the best cell of each 1 deg tile (rows/cols: the solved cells' grid indices,
    row-major), then the tile winners in order of quality, kept spacingKm apart.
    With `viability` (expected viability under the landing dispersion): cells with viability > 0,
    ranked by it, ties by the order below. Without it: passing cells ranked by Sun lit fraction
    first, then shorter darkness, more Earth, shorter blackout."""
    PPD = m.S13.PPD
    cand = (np.isfinite(viability) & (viability > 0) & np.isfinite(vals[:, 0])) if viability is not None else all_ok
    if req.top == 0 or not cand.any():
        return []
    ok = np.nonzero(cand)[0]
    sun, dark, earth, blk = (vals[ok, k] for k in range(4))
    score = sun - 1e-3 * dark / window_h + 1e-6 * earth - 1e-9 * blk / window_h
    score = np.nan_to_num(score, nan=-1.0)
    if viability is not None:
        score = viability[ok].astype(np.float64) + 1e-3 * score
    tile = (rows[ok] // PPD) * (360 * PPD) + cols[ok] // PPD
    order = np.lexsort((-score, tile))           # by tile, best first, ties in grid order
    first = np.ones(order.size, dtype=bool)
    first[1:] = tile[order[1:]] != tile[order[:-1]]
    win = order[first]                           # each tile's best, in tile order
    idx = ok[win[np.argsort(-score[win], kind="stable")]]
    picked = []
    for i in idx:
        la, lo = float(lat_all[i]), float(lon_all[i])
        if any(m._dist_km(la, lo, p[0], p[1]) < req.spacingKm for p in picked):
            continue
        extra = {}
        if viability is not None:
            extra["viability"] = float(viability[i])
        if prob is not None and np.isfinite(prob[i]):
            extra["passProbability"] = float(prob[i])
        picked.append((la, lo, [float(x) for x in vals[i]], extra))
        if len(picked) >= req.top:
            break
    return [{"site": {"latDeg": la, "lonDeg": lo}, "sunLitFraction": v[0], "sunLongestDarkHours": v[1],
             "earthVisibleFraction": v[2], "earthLongestBlackoutHours": v[3], **extra}
            for la, lo, v, extra in picked]


def long_term(req) -> dict:
    """The long-term map (one lunar nodal cycle, precomputed by step 14 --long-term) for a region and
    constraints: same images, data file and top sites as /mission/map, served from the stored metrics."""
    try:
        return _map_query(req, long_term=True)
    except SystemExit as exc:
        raise MissionDataUnavailable(str(exc)) from exc


def _long_term_data(m) -> dict:
    """The precomputed long-term metrics (grid rows, grid cols, 4) and their metadata, loaded once."""
    import json
    path = Path(os.environ.get("MISSION_LONG_TERM", str(m.long_term_path())))
    if not path.exists():
        raise MissionDataUnavailable(f"no long-term map at {path} (run pipeline step 14 --long-term)")
    key = (str(path), path.stat().st_mtime)
    if _STATE.get("lt_key") != key:
        meta = json.loads(path.with_suffix(".json").read_text())
        _STATE["lt"] = {"arr": np.load(path), "meta": meta, "start": _parse(meta["start_utc"]),
                        "end": _parse(meta["end_utc"]), "stride": int(meta["stride"]),
                        "off": int(meta["grid_rows"][0])}
        _STATE["lt_key"] = key
    return _STATE["lt"]


def _map_query(req, long_term: bool = False) -> dict:
    m = _step14()
    S13 = m.S13
    store = None if long_term else _store(m, need_files=True)
    r = req.region
    lat0, lat1 = (r.latMinDeg, r.latMaxDeg) if r else (-90.0, 90.0)
    lon0, lon1 = (r.lonMinDeg, r.lonMaxDeg) if r else (-180.0, 180.0)
    r0, r1 = int((90 - lat1) * S13.PPD), min(S13.H, int(math.ceil((90 - lat0) * S13.PPD)))
    c0, c1 = int((lon0 + 180) * S13.PPD), min(S13.W, int(math.ceil((lon1 + 180) * S13.PPD)))
    rr, cc = m.grid_rc(r0, r1, c0, c1, MAP_STRIDE)
    H, W = rr.size, cc.size
    rows_all = np.repeat(rr, W)
    cols_all = np.tile(cc, H)
    sel_all = (rows_all - r0) * (c1 - c0) + (cols_all - c0)  # solved cells within the full window
    missing = [] if long_term else _missing_bands(m, store, r0, r1)
    if missing:
        raise MissionDataUnavailable(f"skylines not prepared yet for latitudes {', '.join(missing)} (pipeline step 15)")
    c = req.constraints
    max_slope = c.maxSlopeDeg if c else None
    t0 = time.perf_counter()
    with _LOCK:
        if long_term:
            lt = _long_term_data(m)
            start, end = lt["start"], lt["end"]
            a_, st_, off = lt["arr"], lt["stride"], lt["off"]
            # stored grid cells; a region thinner than a block takes the nearest grid cell's numbers
            gi = np.clip((rr - off + st_ // 2) // st_, 0, a_.shape[0] - 1)
            gj = np.clip((cc - off + st_ // 2) // st_, 0, a_.shape[1] - 1)
            out = np.ascontiguousarray(a_[np.ix_(gi, gj)].reshape(-1, 4))
            lat_all, lon_all = S13.cell_latlon(np.repeat(gi * st_ + off, W), np.tile(gj * st_ + off, H))
        else:
            start, end, tracks, t_a, t_b = _window(m, req.startUtc, req.days)
            # every solved cell fully solved (no bounds, no early stop), so every metric is exact;
            # the constraints and the slope limit are applied afterwards
            _, _, lat_all, lon_all, out = m.solve_grid(store, r0, r1, c0, c1, MAP_STRIDE, tracks, t_a, t_b)
        window_h = (end - start).total_seconds() / 3600
        sun, dark, earth, blk = out[:, 0], out[:, 1], out[:, 2], out[:, 3]
        known = np.isfinite(sun)
        slope_ok = m.landable_ok(r0, r1, c0, c1, max_slope)[sel_all] if max_slope else None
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
        n_pass = int(all_ok.sum())
        surface = _surface(m, r0, r1, c0, c1, rr, cc)
        # Viability per cell (same gates + margins as the site score), then its expectation under a
        # normal landing dispersion of sigma = landingSigmaM: expected viability and the probability
        # of touching down in a cell that passes every gate.
        risk: dict[str, np.ndarray] = {}
        factors = _risk_factors(m, c, out, surface, r0, r1, c0, c1, rr, cc)
        if factors:
            from .gauss import expect_latlon
            via, suit = viability_of(factors)
            lat_rows = lat_all.reshape(H, W)[:, 0].astype(np.float64)
            dlat = float(rr[1] - rr[0]) / S13.PPD if H > 1 else MAP_STRIDE / S13.PPD
            dlon = float(cc[1] - cc[0]) / S13.PPD if W > 1 else MAP_STRIDE / S13.PPD
            wrap = c0 == 0 and c1 == S13.W
            sigma = req.landingSigmaM
            risk["viability"] = expect_latlon(via.reshape(H, W), lat_rows, dlat, dlon, sigma, wrap).ravel()
            risk["passProbability"] = expect_latlon(suit.reshape(H, W), lat_rows, dlat, dlon, sigma, wrap).ravel()
        top = _top_sites(m, all_ok, out[:, :4], lat_all, lon_all, rows_all, cols_all, window_h, req,
                         risk.get("viability"), risk.get("passProbability"))
    region = {"latMinDeg": 90 - r1 / S13.PPD, "latMaxDeg": 90 - r0 / S13.PPD,
              "lonMinDeg": -180 + c0 / S13.PPD, "lonMaxDeg": -180 + c1 / S13.PPD}
    ri, ci = _sample_index(H, W, req.maxImageWidth)
    ix = np.ix_(ri, ci)
    pick = lambda v: v.reshape(H, W)[ix]
    # each layer downsampled once, shared by the images and the data file
    p_metric = out[:, :4].reshape(H, W, 4)[ix]
    p_known, p_ok = pick(known), pick(all_ok)
    p_cond = {k: pick(v) for k, v in conds.items()}
    p_surf = {k: pick(v) for k, v in surface.items()}
    p_risk = {k: pick(v) for k, v in risk.items()}
    def render(layer):  # colour and encode one layer (numpy and PNG encoding release the GIL)
        if layer in p_risk:
            idx, pal, leg = _metric_idx(p_risk[layer], layer)
            if req.landingSigmaM:
                leg = {**leg, "note": f"landing sigma {req.landingSigmaM:g} m"}
        elif layer == "pass":
            (idx, pal), leg = _bool_idx(p_ok, p_known), {"colors": BOOL_COLORS}
        elif layer in conds:
            (idx, pal), leg = _bool_idx(p_cond[layer], np.ones_like(p_known) if layer == "passSlope" else p_known), \
                {"colors": {"pass": BOOL_COLORS["pass"], "fail": BOOL_COLORS["fail"]}}
        else:
            idx, pal, leg = _metric_idx(p_surf[layer] if layer in surface else p_metric[..., METRIC_COL[layer]], layer)
        return layer, _png_indexed(idx, pal), leg

    from concurrent.futures import ThreadPoolExecutor
    layers = ["pass", *conds, *METRIC_COL, *surface, *risk]
    with ThreadPoolExecutor(max_workers=max(1, min(os.cpu_count() or 2, 8, len(layers)))) as pool:
        rendered = list(pool.map(render, layers))
    images = [{"layer": layer, "url": f"/mission/map/{_store_bytes(_IMAGES, png)}.png", "description": LAYERS[layer], **leg}
              for layer, png, leg in rendered]
    main_img = next((i for i in images if i["layer"] == req.layer), images[0])
    bands = {n: np.ascontiguousarray(p_metric[..., k]) for n, k in METRIC_COL.items()}
    bands["pass"] = np.where(p_known, p_ok.astype(np.float32), np.nan)
    if slope_ok is not None:
        bands["landable"] = p_cond["passSlope"].astype(np.float32)
    bands.update(p_surf)
    bands.update(p_risk)
    legend = {k: v for k, v in main_img.items() if k not in ("layer", "url")}
    via_all = risk.get("viability")
    return {
        "startUtc": _iso(start), "endUtc": _iso(end), "layer": main_img["layer"], "region": region,
        "imageUrl": main_img["url"], "imageWidth": int(ci.size), "imageHeight": int(ri.size), "legend": legend,
        "images": images, "dataUrl": f"/mission/data/{_geotiff_later(bands, region)}.tif",
        "cells": {"total": int(H * W), "passing": n_pass,
                  "excludedBySlope": int((~slope_ok).sum()) if slope_ok is not None else 0,
                  "viable": int(np.count_nonzero(via_all > 0)) if via_all is not None else None},
        "landingSigmaM": req.landingSigmaM,
        "backend": "precomputed" if long_term else m.BACKEND, "seconds": round(time.perf_counter() - t0, 2), "topSites": top,
    }


def data_file(data_id: str) -> bytes | None:
    """The GeoTIFF; waits up to 20 s for one still being written (_geotiff_later, maybe in another worker)."""
    for _ in range(100):
        data = _load_bytes(_FILES, data_id)
        if data is not None or not (STORE_DIR / f"{data_id}.pending").exists():  # _load_bytes checked the id
            return data
        time.sleep(0.2)
    return None


def image(image_id: str) -> bytes | None:
    return _load_bytes(_IMAGES, image_id)
