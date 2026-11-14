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

`/ephemeris` uses Skyfield + **DE440s / MOON_ME** for Sun/Earth az/el (kernels installed with
`tools_download_kernels.py`; the API never downloads them itself, see Deploying below).
With `useTerrain=true` it loads a skyline from `LUNAR_HORIZONS_DIR`, `pipeline/out/horizons`,
or `data/horizons` (LOLA preferred). The synthetic skylines in `data/horizons/demo` are PLACEHOLDER
and only used with `LUNAR_ALLOW_DEMO_HORIZONS=1`; responses do not mark them, so never enable that
on a public deployment. Without a real skyline the response has `horizon: null` (no terrain). Observer height = DEM (if present)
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

Deploying (Render): `render.yaml` at the repo root is a Render Blueprint for this API. Its build
step runs `python tools_download_kernels.py`, so every deploy ships with the ~45 MB of NAIF kernels
already on disk; requests never download anything. Set `CORS_ORIGINS` to the web app's URL, then
put the API URL in the web project's `NEXT_PUBLIC_API_URL`. Any other host works the same way:
install requirements, run the kernel tool at build time, start
`uvicorn app.main:app --host 0.0.0.0 --port $PORT`.

Runtime behaviour: missing kernels give 503, times outside 1850-01-01..2150-01-01 give 422.
`LUNAR_HORIZONS_FALLBACK=1` makes /ephemeris query JPL Horizons when kernels are missing (one HTTP
request per body per sample; for local use only).

Keep responses small (a few MB at most): cap sample counts, and let the client ask for coarser steps.
