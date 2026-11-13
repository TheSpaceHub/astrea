# @lunar/scene3d (W2)

All 3D rendering. Exports two things; keep their props interfaces stable.

| Export | What | Used by |
|---|---|---|
| `<SpaceScene>` | Full canvas: Earth, Moon, Sun, site markers, trajectory | `/` and `/plan` |
| `<SurfaceWorld>` | Scene content only (no canvas, no camera): ground, Sun, Earth | `/explore` through `@lunar/firstperson` |

Inputs are contract types (`BodiesResponse`, `TrajectoryResponse`, `EphemerisSample`, `Site`) passed as props.
Develop on the mock data: `npm run dev` and open `/` or `/plan`.

To do:
- Moon colour and displacement textures (NASA SVS CGI Moon Kit; start with the 4k colour and 16 px/degree elevation)
- Apply `moonQuat` so site markers sit on the right spot as the Moon rotates
- Risk/illumination overlay on the globe from the layer manifest (`Layer` type)
- Trajectory playback: opaque current Moon, translucent arrival Moon at `moonPosAtArrivalKm`, red landing marker
- Camera transitions (Earth view -> transfer -> Moon close-up -> site)
- `SurfaceWorld`: terrain mesh from W4's height tiles (`terrainUrl`), shadows, skyline
- Level of detail: never load the 5 m data for the globe view

Rules: no data fetching, no `process.env`, no imports from `@lunar/firstperson` or `apps/web`.
