# services/api (W3)

FastAPI service. All three endpoints are real: `/ephemeris` and `/bodies` use Skyfield with DE440,
and `/trajectory` targets a full Earth-to-surface trajectory against the DE440 Moon.

| Endpoint | Code to replace | Real implementation |
|---|---|---|
| `POST /ephemeris` | `app/core/ephemeris.py` | SPICE or Skyfield with kernels in `kernels/`; skyline from W4's horizon files |
| `POST /bodies` | `app/core/bodies.py` | Same DE440 kernels: Moon/Sun in ECI J2000 + `moonQuat` (MOON_ME→J2000) |
| `POST /trajectory` | `app/core/trajectory.py` → `trajectory_solver.py` → `targeting.py` | Launch window nearest the departure, Earth + Moon gravity integration with the TLI burn targeted so the lunar orbit passes over the site, LOI, and a guided descent onto the exact coordinates (1-4 s). `feasible` / `propellantUsedKg` come from the rocket equation with `spacecraft.py`. |

Launch windows (not an endpoint yet, see below): `app/core/launch_windows.py` works backwards from a
lunar landing site and time to Earth launch windows (lunar arrival -> Moon direction -> TLI point ->
parking-orbit plane -> launch times and azimuths). No lunar constraints: any site, any time; choosing
a sensible site and time happens elsewhere. It uses `bodies.moon_position` (DE440). Try it:
`python -m app.core.launch_windows --landing=-89.45,-137 --time 2027-03-15T12:00:00Z`.
Physics checks: `tests/test_launch_windows.py`. Exposing it as `POST /launch-windows` is a contract
change (CONTRIBUTING.md rule 2) and waits for team approval.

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

### Trajectory

`trajectory.compute` -> `trajectory_solver.solve_earth_to_moon` -> `targeting.solve`. The request's
`departureUtc` picks the nearest launch window; the response's `departureUtc` is the actual launch
minute. `totalDeltaVKmS` is from the parking orbit (TLI + LOI + descent), and `feasible` /
`propellantUsedKg` are the rocket equation against that spacecraft (`spacecraft.py`). No launch
window or no converged transfer gives 422. The web launch site is Kennedy (`28.573, -80.649`) in
`apps/web/app/plan/page.tsx`.

`app/models.py` mirrors `packages/contracts/src/schemas.ts`. `tests/test_contract.py` checks both
the models and the live endpoints against the shared fixtures. After an agreed contract change,
regenerate response fixtures with `python tools_write_fixtures.py`.

Standalone deploys: the API only reads files inside this folder. `data/spacecraft.json` is a copy of
`packages/catalog/src/spacecraft.json` (a test fails if they differ; copy it over after catalog edits),
and `LUNAR_SPACECRAFT_CATALOG` can point elsewhere. Repo-only inputs (pipeline skylines and DEMs) are
used when the API runs inside the monorepo, or via `LUNAR_HORIZONS_DIR` / `LUNAR_DEM_DIR`.

Deploying (Google Cloud Run, recommended): `Dockerfile` here builds an image with the NAIF kernels
baked in (the API needs no network at runtime). With the Google Cloud CLI logged in and a project
selected (`gcloud auth login`, `gcloud config set project <PROJECT_ID>`), from the repo root:

```bash
gcloud run deploy lunar-planner-api --source services/api --region europe-west1 \
  --cpu 2 --memory 2Gi --min-instances 1 --timeout 300 \
  --allow-unauthenticated --set-env-vars "CORS_ORIGINS=*"
```

`--min-instances 1` keeps one instance warm (no cold starts) and is billed while idle; drop it to
scale to zero. The command prints the service URL; put it in the web project's
`NEXT_PUBLIC_API_URL` and redeploy the web app. Rerun the same command after API changes.
Local check: `docker build -t lunar-planner-api . && docker run -p 8080:8080 lunar-planner-api`.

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
