import type { PoseSource } from "./pose";

/** True on Android Chrome with ARCore. False on iPhone Safari (no WebXR). */
export async function isWalkingSupported(): Promise<boolean> {
  const xr = (navigator as unknown as { xr?: { isSessionSupported(mode: string): Promise<boolean> } }).xr;
  if (!xr) return false;
  try {
    return await xr.isSessionSupported("immersive-ar");
  } catch {
    return false;
  }
}

/**
 * TODO (W5): real walking. Start an "immersive-ar" session on the three.js renderer
 * (renderer.xr.setSession), draw the Moon scene fully opaque so the camera feed is hidden,
 * and return the viewer pose each frame. 1 m walked = 1 m in the scene, no scaling.
 */
export function createWebXRSource(): PoseSource {
  throw new Error("WebXR pose source is not implemented yet (see packages/firstperson/README.md)");
}
