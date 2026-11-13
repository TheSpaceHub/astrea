import { Euler, MathUtils, Quaternion, Vector3 } from "three";
import { IDENTITY_POSE, type Pose, type PoseSource } from "./pose";

/**
 * Rotation from the phone's gyroscope/compass. Works in every mobile browser over HTTPS.
 * No position: pair it with a joystick for moving around.
 */
export function createDeviceOrientationSource(eyeHeightM = 1.7): PoseSource {
  const q = new Quaternion();
  const euler = new Euler();
  const zee = new Vector3(0, 0, 1);
  const q0 = new Quaternion();
  const q1 = new Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // camera looks out the back of the phone
  let pose: Pose = { ...IDENTITY_POSE, position: [0, eyeHeightM, 0] };

  const onOrientation = (e: DeviceOrientationEvent) => {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    const orient = MathUtils.degToRad((screen.orientation?.angle ?? 0) as number);
    euler.set(MathUtils.degToRad(e.beta), MathUtils.degToRad(e.alpha), -MathUtils.degToRad(e.gamma), "YXZ");
    q.setFromEuler(euler).multiply(q1).multiply(q0.setFromAxisAngle(zee, -orient));
    pose = { position: [0, eyeHeightM, 0], quaternion: [q.x, q.y, q.z, q.w] };
  };

  return {
    kind: "device-orientation",
    tracksPosition: false,
    async start() {
      // iOS 13+ needs an explicit permission prompt, triggered by a tap.
      const D = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
      if (typeof D.requestPermission === "function") {
        const res = await D.requestPermission();
        if (res !== "granted") throw new Error("Motion sensor permission was denied");
      }
      window.addEventListener("deviceorientation", onOrientation);
    },
    stop: () => window.removeEventListener("deviceorientation", onOrientation),
    read: () => pose,
  };
}
