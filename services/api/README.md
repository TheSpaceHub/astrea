# services/api (W3)

FastAPI service. `/ephemeris` is real (Skyfield DE440 / Horizons fallback). `/bodies` and
`/trajectory` are still PLACEHOLDER physics behind the final signatures.

| Endpoint | Code to replace | Real implementation |
|---|---|---|
| `POST /ephemeris` | `app/core/ephemeris.py` | SPICE or Skyfield with kernels in `kernels/`; skyline from W4's horizon files |
| `POST /bodies` | `app/core/bodies.py` | Same kernels: Moon and Sun state in J2000, Moon orientation quaternion |
| `POST /trajectory` | `app/core/trajectory.py` | Lambert / patched conics first, then numerical refinement, then rocket-equation feasibility |

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
python tools_download_kernels.py              # DE421 + lunar frames into kernels/
uvicorn app.main:app --reload --port 8000     # docs at http://localhost:8000/docs
pytest                                        # contract tests
```

`/ephemeris` uses Skyfield + **DE440s / MOON_ME** for Sun/Earth az/el (kernels auto-download
via `tools_download_kernels.py`). If kernels fail, it falls back to the JPL Horizons HTTP API.
With `useTerrain=true` it loads a skyline from `LUNAR_HORIZONS_DIR`, `pipeline/out/horizons`,
or `data/horizons` (LOLA preferred over `data/horizons/demo`). Observer height = DEM (if present)
+ `heightM`. Visibility uses the upper limb (solar/terrestrial angular radius).

`app/models.py` mirrors `packages/contracts/src/schemas.ts`. `tests/test_contract.py` checks both
the models and the live endpoints against the shared fixtures. After an agreed contract change,
regenerate response fixtures with `python tools_write_fixtures.py`.

Deploying: create a second Vercel project with this folder as its root directory (Vercel runs
FastAPI apps as Python functions; check their current FastAPI guide for the expected entry file),
or run `uvicorn app.main:app --host 0.0.0.0 --port $PORT` on any container host. Then set
`NEXT_PUBLIC_API_URL` in the web project and `CORS_ORIGINS` here.

Keep responses under 4.5 MB (Vercel limit): cap sample counts, and let the client ask for coarser steps.
