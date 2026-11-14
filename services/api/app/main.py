"""Lunar planner API. Run: uvicorn app.main:app --reload --port 8000 (from services/api)."""
import os

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from dataclasses import asdict

from .core import bodies, ephemeris, launch_windows, risk, trajectory
from .core.kernels import KernelsMissing, OutOfCoverage
from .models import (BodiesRequest, BodiesResponse, EphemerisRequest, EphemerisResponse,
                     TrajectoryRequest, TrajectoryResponse,
                     LaunchWindowsRequest, LaunchWindowsResponse,
                     RiskEvaluateRequest, RiskEvaluateResponse, RiskMapRequest, RiskMapResponse)

app = FastAPI(title="Lunar planner API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.environ.get("CORS_ORIGINS", "*").split(","),
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(KernelsMissing)
def kernels_missing(_: Request, exc: KernelsMissing) -> JSONResponse:
    return JSONResponse(status_code=503, content={"detail": str(exc)})


@app.exception_handler(OutOfCoverage)
def out_of_coverage(_: Request, exc: OutOfCoverage) -> JSONResponse:
    return JSONResponse(status_code=422, content={"detail": str(exc)})


@app.get("/health")
def health() -> dict:
    return {"ok": True}


@app.post("/ephemeris", response_model=EphemerisResponse)
def post_ephemeris(req: EphemerisRequest) -> EphemerisResponse:
    return ephemeris.compute(req)


@app.post("/bodies", response_model=BodiesResponse)
def post_bodies(req: BodiesRequest) -> BodiesResponse:
    return bodies.compute(req)


@app.post("/trajectory", response_model=TrajectoryResponse)
def post_trajectory(req: TrajectoryRequest) -> TrajectoryResponse:
    return trajectory.compute(req)


@app.post("/launch-windows", response_model=LaunchWindowsResponse)
def post_launch_windows(req: LaunchWindowsRequest) -> LaunchWindowsResponse:
    """Earth launch windows for a landing at `landing` at `landingUtc` (launch_windows.py)."""
    from .core.kernels import check_coverage
    from .core.timeutil import parse_utc
    check_coverage(parse_utc(req.landingUtc))
    op = launch_windows.find_launch_windows((req.launch.latDeg, req.launch.lonDeg),
                                            (req.landing.latDeg, req.landing.lonDeg), req.landingUtc)
    return LaunchWindowsResponse(**asdict(op))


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
