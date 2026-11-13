# @lunar/firstperson (W5)

Turns device motion into a camera pose and renders any scene content from that viewpoint.

- `PoseSource` (src/pose.ts): the one interface. `start()`, `stop()`, `read()`.
- `createDeviceOrientationSource()`: gyroscope rotation. Works on every phone over HTTPS. Done (needs testing on real phones).
- `createPointerSource()`: drag to look, for desktop development. Done.
- `createWebXRSource()`: real walking through WebXR `immersive-ar`. **TODO.** Android Chrome only; iPhone Safari has no WebXR.
- `<FirstPersonView source={...}>children</FirstPersonView>`: canvas + camera driven by the source.

To do:
- WebXR source (see comment in src/webxr.ts); use `isWalkingSupported()` to decide what to offer
- On-screen joystick `PoseSource` that adds position to the gyroscope rotation (iPhone fallback)
- `createTrajectorySource(trajectory, progress)`: cockpit view along a `TrajectoryResponse`, looking along velocity
- Compass alignment so scene north matches real north (optional)

Testing on a phone needs HTTPS: use the Vercel preview URL of your branch, or `next dev --experimental-https`.

Rules: no imports from `@lunar/scene3d` or `apps/web`. Scene content is passed in as children by the page.
