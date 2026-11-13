# Lunar Planner

NASA Space Apps project: compare lunar landing sites and dates by Sun and Earth visibility,
plan a launch, and stand on the surface with your phone.

This repo is **scaffolding**: every module runs today on placeholder logic and mock data, so each
person can build their part alone. Placeholders are marked `STUB`, `PLACEHOLDER` or `TODO`.

## Run it

```bash
npm install
npm run dev            # http://localhost:3000, mock data, no backend needed
```

Backend (only the physics owner needs it running):

```bash
cd services/api
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
uvicorn app.main:app --reload --port 8000
# then put NEXT_PUBLIC_API_URL=http://localhost:8000 in apps/web/.env.local
```

Before every push: `npm run check` (types, contract tests, build) and, if you touched Python,
`cd services/api && pytest`.

## Who owns what

| # | Workstream | Folder you own | You deliver |
|---|---|---|---|
| W1 | App shell and UI | `apps/web` (except `app/explore`, `app/learn`) | Pages, panels, Advanced Mode, vehicle picker, timeline, site comparison |
| W2 | 3D scenes | `packages/scene3d` | Space scene (Earth, Moon, Sun, trajectory animation) and surface world (terrain, sky) |
| W3 | Physics API | `services/api` | Real `/ephemeris`, `/bodies`, `/trajectory` behind the existing signatures |
| W4 | Data pipeline and maps | `pipeline/`, `apps/web/public/layers` | Terrain tiles, skylines, illumination, Earth-visibility and risk rasters plus `manifest.json` |
| W5 | First-person / phone | `packages/firstperson`, `apps/web/app/explore` | Pose sources (gyroscope, WebXR walking, joystick), cockpit view along a trajectory |
| W6 | Content and validation | `packages/catalog`, `apps/web/app/learn`, `validation/` | Sites and spacecraft data, the maths/physics tab, checks against JPL Horizons |

With five people: W6 is split up. `packages/catalog` goes to W4, `app/learn` to W1, `validation/` to W3.

`packages/contracts` belongs to everyone and to no one: see CONTRIBUTING.md.

## How the pieces connect

```
packages/catalog ──┐                       pipeline/ ──writes──> apps/web/public/layers (or R2)
                   v                                                     │ manifest.json
packages/contracts (types, units, frames, fixtures, API client) <────────┘
     ^        ^         ^            ^
     │        │         │            └── services/api   (Python mirror: app/models.py)
 scene3d  firstperson  apps/web
     └────────┴────> apps/web is the ONLY place where packages are wired together
```

- `scene3d` and `firstperson` never fetch data and never import each other. They take props.
- `apps/web` fetches through `lib/api.ts` and passes data down.
- `services/api` and `pipeline/` never import frontend code. They share only JSON shapes.

Each folder has its own README with its inputs, outputs and to-do list.
