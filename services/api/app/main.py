"""Lunar planner API. Run: uvicorn app.main:app --reload --port 8000 (from services/api)."""
import os

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .core import bodies, ephemeris, trajectory
from .core.kernels import KernelsMissing, OutOfCoverage
from .models import (BodiesRequest, BodiesResponse, EphemerisRequest, EphemerisResponse,
                     TrajectoryRequest, TrajectoryResponse)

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
