"""Lunar planner API. Run: uvicorn app.main:app --reload --port 8000 (from services/api)."""
from collections import OrderedDict
from dataclasses import asdict
import os
import threading
from typing import Callable, TypeVar

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from .core import bodies, ephemeris, launch_windows, mission_window, risk, trajectory
from .core.kernels import KernelsMissing, OutOfCoverage
from .models import (BodiesRequest, BodiesResponse, EphemerisRequest, EphemerisResponse,
                     TrajectoryRequest, TrajectoryResponse,
                     LaunchWindowsRequest, LaunchWindowsResponse,
                     MissionSiteRequest, MissionSiteResponse, MissionMapRequest, MissionMapResponse, MissionLongTermRequest,
                     RiskEvaluateRequest, RiskEvaluateResponse, RiskMapRequest, RiskMapResponse)

app = FastAPI(title="Lunar planner API", version="0.1.0")

_T = TypeVar("_T")
_CACHE_MAX = int(os.environ.get("FAST_CACHE_MAX", "128"))
_CACHE_LOCK = threading.Lock()
_FAST_CACHE: OrderedDict[tuple[str, str], object] = OrderedDict()


def _cached(endpoint: str, req: BaseModel, compute_fn: Callable[[], _T]) -> _T:
    """Thread-safe bounded LRU cache for deterministic sub-second endpoints."""
    if _CACHE_MAX <= 0:
        return compute_fn()
    key = (endpoint, req.model_dump_json())
    with _CACHE_LOCK:
        hit = _FAST_CACHE.get(key)
        if hit is not None:
            _FAST_CACHE.move_to_end(key)
            return hit  # type: ignore[return-value]
    result = compute_fn()
    with _CACHE_LOCK:
        _FAST_CACHE[key] = result
        _FAST_CACHE.move_to_end(key)
        while len(_FAST_CACHE) > _CACHE_MAX:
            _FAST_CACHE.popitem(last=False)
    return result


def _warm_up() -> None:
    """Pay each worker's one-time costs at startup instead of on the first user request: compiled
    trajectory code (loaded from numba's cache), the ephemeris engine, and (unless SKIP_MAP_WARMUP=1)
    the mission solver with its terrain map. Failures only mean the first request pays them."""
    import numpy as np
    from .core import dop853, skyfield_eph
    try:
        knots = np.arange(3.0) * 600.0
        pc = np.zeros((4, 2, 3))
        pc[3, :, 0] = 384400.0
        r = dop853.solve(0.0, np.array([6678.0, 0, 0, 0, 7.7, 0]), 60.0, 1e-11, 1e-7, knots, pc, np.zeros((3, 2, 3)),
                         398600.4418, 4902.800066, True)
        r.sol(30.0), r.sol(np.array([30.0]))
        skyfield_eph._engine()
    except Exception:
        pass
    if os.environ.get("SKIP_MAP_WARMUP", "").strip() in ("1", "true", "TRUE", "yes", "YES"):
        return
    try:
        mission_window.warm(mission_window._step14())
    except Exception:
        pass


@app.on_event("startup")
def _start_warm_up() -> None:
    import threading
    threading.Thread(target=_warm_up, name="warm-up", daemon=True).start()

app.add_middleware(
    CORSMiddleware,
    allow_origins=os.environ.get("CORS_ORIGINS", "*").split(","),
    allow_origin_regex=os.environ.get("CORS_ORIGIN_REGEX") or None,  # e.g. Vercel preview deployments
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(KernelsMissing)
def kernels_missing(_: Request, exc: KernelsMissing) -> JSONResponse:
    return JSONResponse(status_code=503, content={"detail": str(exc)})


@app.exception_handler(OutOfCoverage)
def out_of_coverage(_: Request, exc: OutOfCoverage) -> JSONResponse:
    return JSONResponse(status_code=422, content={"detail": str(exc)})


@app.exception_handler(mission_window.MissionBusy)
def mission_busy(_: Request, exc: mission_window.MissionBusy) -> JSONResponse:
    return JSONResponse(status_code=429, content={"detail": str(exc)}, headers={"Retry-After": "30"})


@app.exception_handler(mission_window.MissionDataUnavailable)
def mission_data_unavailable(_: Request, exc: mission_window.MissionDataUnavailable) -> JSONResponse:
    return JSONResponse(status_code=503, content={"detail": str(exc)})


@app.get("/health")
def health() -> dict:
    return {"ok": True}


@app.post("/ephemeris", response_model=EphemerisResponse)
def post_ephemeris(req: EphemerisRequest) -> EphemerisResponse:
    return _cached("ephemeris", req, lambda: ephemeris.compute(req))


@app.post("/bodies", response_model=BodiesResponse)
def post_bodies(req: BodiesRequest) -> BodiesResponse:
    return _cached("bodies", req, lambda: bodies.compute(req))


@app.post("/trajectory", response_model=TrajectoryResponse)
def post_trajectory(req: TrajectoryRequest) -> TrajectoryResponse:
    return _cached("trajectory", req, lambda: trajectory.compute(req))


@app.post("/launch-windows", response_model=LaunchWindowsResponse)
def post_launch_windows(req: LaunchWindowsRequest) -> LaunchWindowsResponse:
    """Earth launch windows for a landing at `landing` at `landingUtc` (launch_windows.py)."""
    def _run() -> LaunchWindowsResponse:
        from .core.kernels import check_coverage
        from .core.timeutil import parse_utc
        check_coverage(parse_utc(req.landingUtc))
        op = launch_windows.find_launch_windows((req.launch.latDeg, req.launch.lonDeg),
                                                (req.landing.latDeg, req.landing.lonDeg), req.landingUtc)
        return LaunchWindowsResponse(**asdict(op))
    return _cached("launch-windows", req, _run)


def _check_window(start_utc: str, days: float) -> None:
    from datetime import timedelta
    from .core.kernels import check_coverage
    from .core.timeutil import parse_utc
    try:
        start = parse_utc(start_utc)
    except ValueError as exc:
        raise HTTPException(422, f"bad startUtc: {exc}") from exc
    check_coverage(start)
    check_coverage(start + timedelta(days=days))


@app.post("/mission/site", response_model=MissionSiteResponse)
def post_mission_site(req: MissionSiteRequest) -> MissionSiteResponse:
    """Sun (power) and Earth (comms) at one site during [startUtc, startUtc + days]: visible fraction,
    longest hidden period and every rise/set, from the 1 km skyline (pipeline step 14)."""
    _check_window(req.startUtc, req.days)
    return MissionSiteResponse(**mission_window.site(req))


@app.post("/mission/map", response_model=MissionMapResponse)
def post_mission_map(req: MissionMapRequest) -> MissionMapResponse:
    """Which 1 km cells meet the power/comms constraints during the window. Every cell is solved
    exactly; `images` always holds the overall pass map, one yes/no map per given condition and the
    four metric maps (sun lit fraction, longest darkness, earth visible fraction, longest blackout),
    and `dataUrl` a GeoTIFF of the numbers. Whole Moon by default; needs the prepared skylines."""
    _check_window(req.startUtc, req.days)
    r = req.region
    if r and (r.latMinDeg >= r.latMaxDeg or r.lonMinDeg >= r.lonMaxDeg):
        raise HTTPException(422, "region: min must be below max")
    return MissionMapResponse(**mission_window.map_query(req))


@app.post("/mission/longterm", response_model=MissionMapResponse)
def post_mission_long_term(req: MissionLongTermRequest) -> MissionMapResponse:
    """Long-term site selection: the same map as /mission/map, but over one lunar nodal cycle (18.6 years,
    from 2026-01-01; startUtc/endUtc in the response), precomputed once on the 5 km map grid. Sun and
    Earth fractions are averages over the whole cycle; longest darkness / blackout are the longest
    anywhere in it."""
    r = req.region
    if r and (r.latMinDeg >= r.latMaxDeg or r.lonMinDeg >= r.lonMaxDeg):
        raise HTTPException(422, "region: min must be below max")
    return MissionMapResponse(**mission_window.long_term(req))


@app.get("/mission/data/{data_id}.tif")
def get_mission_map_data(data_id: str) -> Response:
    data = mission_window.data_file(data_id)
    if data is None:
        raise HTTPException(404, "data file expired or unknown (kept for the last 32 maps)")
    return Response(content=data, media_type="image/tiff",
                    headers={"Content-Disposition": f'attachment; filename="mission-map-{data_id[:8]}.tif"'})


@app.get("/mission/map/{image_id}.png")
def get_mission_map_image(image_id: str) -> Response:
    data = mission_window.image(image_id)
    if data is None:
        raise HTTPException(404, "map image expired or unknown (images are kept for about the last 40 map requests)")
    return Response(content=data, media_type="image/png")


@app.post("/risk", response_model=RiskEvaluateResponse)
def post_risk(req: RiskEvaluateRequest) -> RiskEvaluateResponse:
    try:
        return risk.compute(req)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e


@app.post("/risk/map", response_model=RiskMapResponse)
def post_risk_map(req: RiskMapRequest) -> RiskMapResponse:
    try:
        return risk.compute_map(req)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
