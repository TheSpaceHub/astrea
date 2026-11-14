# @lunar/scene3d (W2)

All 3D rendering. Exports two things; keep their props interfaces stable.

| Export | What | Used by |
|---|---|---|
| `<SpaceScene>` | Full canvas: Earth, Moon, Sun, site markers, trajectory | `/` and `/plan` |
| `<SurfaceWorld>` | Scene content only (no canvas, no camera): ground, Sun, Earth | `/explore` through `@lunar/firstperson` |

Inputs are contract types (`BodiesResponse`, `TrajectoryResponse`, `EphemerisSample`, `Site`) passed as props.
Develop on the mock data: `npm run dev` and open `/` or `/plan`.

`/explore` is a first-person view from 1.7 m above a curved lunar surface. At
`esqueleton-point`, it uses the supplied Site 04 float DEM crop at 5 m/pixel
for the 4 km foreground and a 50 m/pixel DEM ring out to 12 km,
plus the Gaia Sky 8k albedo and high-resolution height/normal maps. Added
impact craters and instanced boulders give the foreground sharper relief and
cast long shadows. Earth uses NASA's equirectangular Blue Marble cloud
composite; the Sun has a subtle corona, and the sky uses Gaia DR3 stars plus a
Milky Way band and packaged galaxy sprites through `@lunar/firstperson`.

Other landing sites still use the curved global-map fallback with procedural
local relief. Keep Site 04's high-resolution mesh specific to its matching site;
never use it for a different landing location or the Moon globe.

To do:
- Replace procedural relief at other sites with their matching W4 DEM tiles
- Apply `moonQuat` so site markers sit on the right spot as the Moon rotates
- Risk/illumination overlay on the globe from the layer manifest (`Layer` type)
- Trajectory playback: opaque current Moon, translucent arrival Moon at `moonPosAtArrivalKm`, red landing marker
- Camera transitions (Earth view -> transfer -> Moon close-up -> site)
- `SurfaceWorld`: terrain mesh from W4's height tiles (`terrainUrl`), shadows, skyline
- Level of detail: never load the 5 m data for the globe view

Rules: no data fetching, no `process.env`, no imports from `@lunar/firstperson` or `apps/web`.

## Moon-centred view (`<MoonCentricScene>`, page `/moon`)

QuickMap-style view with the Moon at the origin, real sizes and distances (1 unit = 1000 km).

| File | What |
|---|---|
| `src/moon-centric/model.ts` | Pure maths, no three.js: Sun/Moon positions from mean elements + main periodic terms, Moon rotation by Cassini's laws (gives optical libration), Earth spin, phases, eclipses, sub-solar / sub-Earth points, `localSky(lat, lon)` (Sun and Earth az/el from a surface point). PLACEHOLDER until W3's `/bodies` is real. |
| `src/moon-centric/shaders.ts` | Procedural Moon (craters with rim shadows, near-side maria, lunar photometry, earthshine, Earth's umbra) and Earth (continents, clouds, ocean glint, night lights, Moon's shadow). |
| `src/moon-centric/system.ts` | Imperative three.js builder + camera rig, shared by the component and any standalone preview. |
| `src/MoonCentricScene.tsx` | R3F wrapper. Props: `tDays`, `frame` (`"inertial"` / `"moonFixed"`), layers, `cameraPreset`, `followEarth`, `picked`, `onPickSurface`. |

Frames: `inertial` keeps the stars fixed (Earth circles the Moon); `moonFixed` follows the Moon's
rotation (MOON_ME-like: +X = 0° lon, +Y = north), so the Earth just wobbles by libration.
Next steps: swap the procedural albedo/normals for the SVS CGI Moon Kit, feed `/bodies` into the model.
