# services/api (W3)

FastAPI service. Three endpoints with their final signatures. `/ephemeris` and `/bodies` are still
PLACEHOLDER physics; `/trajectory` is real, but it uses the Moon from `/bodies`, so its dates and
positions are only as real as that.

| Endpoint | Code to replace | Real implementation |
|---|---|---|
| `POST /ephemeris` | `app/core/ephemeris.py` | SPICE or Skyfield with kernels in `kernels/`; skyline from W4's horizon files |
| `POST /bodies` | `app/core/bodies.py` | Same kernels: Moon and Sun state in J2000, Moon orientation quaternion |
| `POST /trajectory` | `app/core/trajectory.py` | Done except the vehicle check: `app/core/targeting.py` integrates Earth + Moon gravity and targets TLI so the lunar orbit passes over the site, then LOI and a guided descent onto the exact coordinates (1-4 s). TODO: rocket-equation feasibility against the spacecraft catalog |

Launch windows (not an endpoint yet, see below): `app/core/launch_windows.py` works backwards from a
lunar landing site and time to Earth launch windows (lunar arrival -> Moon direction -> TLI point ->
parking-orbit plane -> launch times and azimuths). No lunar constraints: any site, any time; choosing
a sensible site and time happens elsewhere. It uses `bodies.moon_position`, so it becomes accurate
when that does. Try it:
`python -m app.core.launch_windows --landing=-89.45,-137 --time 2027-03-15T12:00:00Z`.
Physics checks: `tests/test_launch_windows.py`. Exposing it as `POST /launch-windows` is a contract
change (CONTRIBUTING.md rule 2) and waits for team approval.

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
