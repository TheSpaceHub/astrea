# @lunar/firstperson (W5)

Turns device motion into a camera pose and renders any scene content from that viewpoint.

- `PoseSource` (src/pose.ts): the one interface. `start()`, `stop()`, `read()`.
- `createDeviceOrientationSource()`: gyroscope/compass rotation relative to the phone's starting pose. Requires a secure context; iOS asks for permission when the user taps Start. Rotating the screen recalibrates the reference pose.
- `createPointerSource()`: drag with a mouse or finger to look around; this is the fallback on touch devices without working motion sensors.
- `<Starfield />`: loads Gaia DR3 best from `/gaia/gaia-dr3-best-v1.bin` and renders stars through magnitude 9 as 3D points. The checked-in magnitude-6 subset displays as a loading/offline fallback.
- `createWebXRSource()`: real walking through WebXR `immersive-ar`. **TODO.** Android Chrome only; iPhone Safari has no WebXR.
- `<FirstPersonView source={...}>children</FirstPersonView>`: canvas + camera driven by the source.

The first-person canvas uses ACES filmic tone mapping, a mobile-safe DPR cap,
and soft shadow maps. `Starfield` combines the Gaia DR3 catalog with a
procedural Milky Way band and Gaia Sky galaxy sprites published under
`/textures/sky-galaxy` by the Site 04 texture preparation step.

To do:
- WebXR source (see comment in src/webxr.ts); use `isWalkingSupported()` to decide what to offer
- On-screen movement control to change position across the surface (separate from looking around)
- `createTrajectorySource(trajectory, progress)`: cockpit view along a `TrajectoryResponse`, looking along velocity
- Compass alignment so scene north matches real north (optional)

Generate the full Gaia point cloud with `pipeline/steps/08_convert_gaia.py`, then publish it with `pipeline/steps/11_publish_gaia_best.mjs`. The renderer parses it asynchronously and keeps the small checked-in catalog visible while the larger file loads. Retain Gaia Sky/ESA/Gaia/DPAC attribution and confirm redistribution terms before public deployment.

Testing on a phone needs HTTPS: use the Vercel preview URL of your branch, or `npm run dev:https`. On iOS, tap Start and allow motion access when prompted. If access was previously denied, enable it in the browser/site settings and retry. The first sensor reading becomes the neutral camera direction. The source reports orientation only, so the view stays at the starting position; use a separate movement control to change position.

Rules: no imports from `@lunar/scene3d` or `apps/web`. Scene content is passed in as children by the page.
