# services/api (W3)

FastAPI service. Three endpoints, all currently PLACEHOLDER physics with the final signatures.

| Endpoint | Code to replace | Real implementation |
|---|---|---|
| `POST /ephemeris` | `app/core/ephemeris.py` | SPICE or Skyfield with kernels in `kernels/`; skyline from W4's horizon files |
| `POST /bodies` | `app/core/bodies.py` | Same kernels: Moon and Sun state in J2000, Moon orientation quaternion |
| `POST /trajectory` | `app/core/trajectory.py` | Lambert / patched conics first, then numerical refinement, then rocket-equation feasibility |

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
uvicorn app.main:app --reload --port 8000     # docs at http://localhost:8000/docs
pytest                                        # contract tests
```

`app/models.py` mirrors `packages/contracts/src/schemas.ts`. `tests/test_contract.py` checks both
the models and the live endpoints against the shared fixtures. After an agreed contract change,
regenerate response fixtures with `python tools_write_fixtures.py`.

Deploying: create a second Vercel project with this folder as its root directory (Vercel runs
FastAPI apps as Python functions; check their current FastAPI guide for the expected entry file),
or run `uvicorn app.main:app --host 0.0.0.0 --port $PORT` on any container host. Then set
`NEXT_PUBLIC_API_URL` in the web project and `CORS_ORIGINS` here.

Keep responses under 4.5 MB (Vercel limit): cap sample counts, and let the client ask for coarser steps.
