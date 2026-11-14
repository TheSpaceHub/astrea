/**
 * A PoseSource says where the viewer's head is. The renderer does not care whether the
 * numbers come from a gyroscope, WebXR, a joystick, or a recorded spacecraft trajectory.
 * To support a new device, write a new PoseSource; nothing else changes.
 */
export interface Pose {
  /** Metres in the surface scene (X east, Y up, -Z north), relative to the start point. */
  position: [number, number, number];
  /** Orientation as a quaternion [x, y, z, w] in the same scene axes. */
  quaternion: [number, number, number, number];
}

export interface PoseSource {
  readonly kind: "device-orientation" | "webxr" | "pointer" | "trajectory";
  /** True if this source reports real walking (position changes). */
  readonly tracksPosition: boolean;
  /** Must be called from a user gesture (tap): browsers require it for sensor access. */
  start(): Promise<void>;
  stop(): void;
  /** Latest pose. Called every frame; must be cheap. */
  read(): Pose;
  /** Reorient toward a local azimuth/elevation when the source supports it. */
  lookAt?(azDeg: number, elDeg: number): void;
}

export const IDENTITY_POSE: Pose = { position: [0, 1.7, 0], quaternion: [0, 0, 0, 1] };
