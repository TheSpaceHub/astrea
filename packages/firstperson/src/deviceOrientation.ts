import { Euler, MathUtils, Quaternion, Vector3 } from "three";
import { IDENTITY_POSE, type Pose, type PoseSource } from "./pose";

type PermissionAwareDeviceOrientationEvent = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<string>;
};

/**
 * Rotation from the phone's gyroscope/compass. Works in every mobile browser over HTTPS.
 * No position: pair it with a joystick for moving around.
 */
export function createDeviceOrientationSource(eyeHeightM = 1.7): PoseSource {
  const q = new Quaternion();
  const euler = new Euler();
  const zee = new Vector3(0, 0, 1);
  const q0 = new Quaternion();
  const currentDelta = new Quaternion();
  const targetQuaternion = new Quaternion();
  const viewOffset = new Quaternion();
  const poseQuaternion = new Quaternion();
  const q1 = new Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // camera looks out the back of the phone
  let pose: Pose = { ...IDENTITY_POSE, position: [0, eyeHeightM, 0] };
  let reference: Quaternion | null = null;
  let started = false;

  const updatePose = () => {
    poseQuaternion.copy(viewOffset).multiply(currentDelta).normalize();
    pose = {
      position: [0, eyeHeightM, 0],
      quaternion: [poseQuaternion.x, poseQuaternion.y, poseQuaternion.z, poseQuaternion.w],
    };
  };

  const onOrientation = (e: DeviceOrientationEvent) => {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    const orient = MathUtils.degToRad(window.screen.orientation?.angle ?? 0);
    euler.set(MathUtils.degToRad(e.beta), MathUtils.degToRad(e.alpha), -MathUtils.degToRad(e.gamma), "YXZ");
    q.setFromEuler(euler).multiply(q1).multiply(q0.setFromAxisAngle(zee, -orient));

    if (!reference) {
      reference = q.clone();
      currentDelta.identity();
      updatePose();
      return;
    }

    currentDelta.copy(reference).invert().multiply(q).normalize();
    updatePose();
  };

  const onScreenOrientationChange = () => {
    reference = null;
    currentDelta.identity();
    viewOffset.copy(targetQuaternion);
    updatePose();
  };

  return {
    kind: "device-orientation",
    tracksPosition: false,
    async start() {
      if (started) return;
      if (!window.isSecureContext) {
        throw new Error("Motion sensors require HTTPS. Open this page using a secure URL.");
      }

      // iOS 13+ needs an explicit permission prompt, triggered by a tap.
      const OrientationEvent = window.DeviceOrientationEvent as PermissionAwareDeviceOrientationEvent | undefined;
      if (!OrientationEvent) {
        throw new Error("This browser does not support device orientation sensors.");
      }
      if (typeof OrientationEvent.requestPermission === "function") {
        const permission = await OrientationEvent.requestPermission();
        if (permission !== "granted") {
          throw new Error("Motion sensor permission was denied. Allow motion access in your browser settings and try again.");
        }
      }

      window.addEventListener("deviceorientation", onOrientation);
      window.screen.orientation?.addEventListener?.("change", onScreenOrientationChange);
      started = true;
    },
    stop() {
      if (!started) return;
      window.removeEventListener("deviceorientation", onOrientation);
      window.screen.orientation?.removeEventListener?.("change", onScreenOrientationChange);
      reference = null;
      currentDelta.identity();
      targetQuaternion.identity();
      viewOffset.identity();
      updatePose();
      started = false;
    },
    read: () => pose,
    lookAt(azDeg, elDeg) {
      euler.set(Math.max(-1.5, Math.min(1.5, elDeg * Math.PI / 180)), -azDeg * Math.PI / 180, 0, "YXZ");
      targetQuaternion.setFromEuler(euler);
      viewOffset.copy(targetQuaternion).multiply(currentDelta.clone().invert()).normalize();
      updatePose();
    },
  };
}
