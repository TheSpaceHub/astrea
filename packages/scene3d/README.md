# @lunar/scene3d (W2)

All 3D rendering. Exports two things; keep their props interfaces stable.

| Export | What | Used by |
|---|---|---|
| `<SpaceScene>` | Full canvas: Earth, Moon, Sun, site markers, trajectory | `/` and `/plan` |
| `<SurfaceWorld>` | Scene content only (no canvas, no camera): ground, Sun, Earth | `/explore` through `@lunar/firstperson` |

Inputs are contract types (`BodiesResponse`, `TrajectoryResponse`, `EphemerisSample`, `Site`) passed as props.
Develop on the mock data: `npm run dev` and open `/` or `/plan`.

`/explore` is a first-person view from 1.7 m above a curved lunar surface. Its
global albedo and low-resolution elevation textures come from NASA's [CGI Moon
Kit](https://svs.gsfc.nasa.gov/4720/). Earth uses NASA's equirectangular Blue
Marble cloud composite, and the sky uses the Gaia DR3 star catalog through
`@lunar/firstperson`.

The current lunar ground mesh keeps the camera on its surface and adds local
procedural relief. The bundled global LOLA map is only 16 pixels per degree, so
it cannot provide meter-scale site topography. Wire in W4's local elevation
tiles when that pipeline step is ready; keep the global texture as the fallback.

To do:
- Replace procedural local relief with W4's real site elevation tiles when available
- Apply `moonQuat` so site markers sit on the right spot as the Moon rotates
- Risk/illumination overlay on the globe from the layer manifest (`Layer` type)
- Trajectory playback: opaque current Moon, translucent arrival Moon at `moonPosAtArrivalKm`, red landing marker
- Camera transitions (Earth view -> transfer -> Moon close-up -> site)
- `SurfaceWorld`: terrain mesh from W4's height tiles (`terrainUrl`), shadows, skyline
- Level of detail: never load the 5 m data for the globe view

Rules: no data fetching, no `process.env`, no imports from `@lunar/firstperson` or `apps/web`.
