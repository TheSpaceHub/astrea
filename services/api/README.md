# services/api (W3)

FastAPI service. `/ephemeris` and `/bodies` are real (Skyfield DE440). `/trajectory` is still
PLACEHOLDER physics behind the final signature.

| Endpoint | Code to replace | Real implementation |
|---|---|---|
| `POST /ephemeris` | `app/core/ephemeris.py` | SPICE or Skyfield with kernels in `kernels/`; skyline from W4's horizon files |
| `POST /bodies` | `app/core/bodies.py` | Same DE440 kernels: Moon/Sun in ECI J2000 + `moonQuat` (MOON_ME→J2000) |
| `POST /trajectory` | `app/core/trajectory.py` + `trajectory_solver.py` | Drawable placeholder today; **implement** `solve_earth_to_moon` next (Lambert → RK → rocket eq). Moon at arrival already DE440; masses from catalog. |

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
python tools_download_kernels.py              # DE440s + lunar frames into kernels/
uvicorn app.main:app --reload --port 8000     # docs at http://localhost:8000/docs
pytest                                        # contract tests
```

`/ephemeris` uses Skyfield + **DE440s / MOON_ME** for Sun/Earth az/el (kernels auto-download
via `tools_download_kernels.py`). If kernels fail, it falls back to the JPL Horizons HTTP API.
With `useTerrain=true` it loads a skyline from `LUNAR_HORIZONS_DIR`, `pipeline/out/horizons`,
or `data/horizons` (LOLA preferred over `data/horizons/demo`). Observer height = DEM (if present)
+ `heightM`. Visibility uses the upper limb (solar/terrestrial angular radius).

### Trajectory handoff (next implementer)

1. Edit only [`app/core/trajectory_solver.py`](app/core/trajectory_solver.py) → implement `solve_earth_to_moon`.
2. Use [`bodies.moon_position_at`](app/core/bodies.py) for the Moon at arrival (already DE440).
3. Use [`spacecraft.py`](app/core/spacecraft.py) for masses / Isp / rocket equation (`feasible`).
4. Leave [`trajectory.compute`](app/core/trajectory.py) alone: it already switches from placeholder → real when the solver stops raising `NotImplementedError`.
5. Web launch site is fixed at **Kennedy** (`28.573, -80.649`) in `apps/web/app/plan/page.tsx`.

`app/models.py` mirrors `packages/contracts/src/schemas.ts`. `tests/test_contract.py` checks both
the models and the live endpoints against the shared fixtures. After an agreed contract change,
regenerate response fixtures with `python tools_write_fixtures.py`.

Standalone deploys: the API only reads files inside this folder. `data/spacecraft.json` is a copy of
`packages/catalog/src/spacecraft.json` (a test fails if they differ; copy it over after catalog edits),
and `LUNAR_SPACECRAFT_CATALOG` can point elsewhere. Repo-only inputs (pipeline skylines and DEMs) are
used when the API runs inside the monorepo, or via `LUNAR_HORIZONS_DIR` / `LUNAR_DEM_DIR`.

Deploying: create a second Vercel project with this folder as its root directory (Vercel runs
FastAPI apps as Python functions; check their current FastAPI guide for the expected entry file),
or run `uvicorn app.main:app --host 0.0.0.0 --port $PORT` on any container host. Then set
`NEXT_PUBLIC_API_URL` in the web project and `CORS_ORIGINS` here.

Keep responses under 4.5 MB (Vercel limit): cap sample counts, and let the client ask for coarser steps.
