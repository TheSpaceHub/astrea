# @lunar/firstperson (W5)

Turns device motion into a camera pose and renders any scene content from that viewpoint.

- `PoseSource` (src/pose.ts): the one interface. `start()`, `stop()`, `read()`.
- `createDeviceOrientationSource()`: gyroscope/compass rotation relative to the phone's starting pose. Requires a secure context; iOS asks for permission when the user taps Start. Rotating the screen recalibrates the reference pose.
- `createPointerSource()`: drag with a mouse or finger to look around; this is the fallback on touch devices without working motion sensors.
- `<Starfield />`: lightweight Gaia DR3 star directions for the lunar sky. Its checked-in subset contains stars brighter than magnitude 6; it is a star catalog, not a galaxy image.
- `createWebXRSource()`: real walking through WebXR `immersive-ar`. **TODO.** Android Chrome only; iPhone Safari has no WebXR.
- `<FirstPersonView source={...}>children</FirstPersonView>`: canvas + camera driven by the source.

To do:
- WebXR source (see comment in src/webxr.ts); use `isWalkingSupported()` to decide what to offer
- On-screen movement control to change position across the surface (separate from looking around)
- `createTrajectorySource(trajectory, progress)`: cockpit view along a `TrajectoryResponse`, looking along velocity
- Compass alignment so scene north matches real north (optional)

Regenerate the Gaia subset from the processed W4 catalog with `npm run prepare:gaia -w @lunar/firstperson`. It keeps stars brighter than magnitude 6 and stores unit directions, apparent magnitudes, and source colors, reducing the 68 MB catalog to a small mobile-friendly asset. These are real Gaia catalog stars rendered as 3D points around the viewer, not a galaxy texture. Retain Gaia Sky/ESA/Gaia/DPAC attribution and confirm redistribution terms before public deployment.

Testing on a phone needs HTTPS: use the Vercel preview URL of your branch, or `npm run dev:https`. On iOS, tap Start and allow motion access when prompted. If access was previously denied, enable it in the browser/site settings and retry. The first sensor reading becomes the neutral camera direction. The source reports orientation only, so the view stays at the starting position; use a separate movement control to change position.

Rules: no imports from `@lunar/scene3d` or `apps/web`. Scene content is passed in as children by the page.
