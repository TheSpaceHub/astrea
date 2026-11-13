import { Euler, Quaternion } from "three";
import type { Pose, PoseSource } from "./pose";

/** Drag to look around. The desktop fallback, and handy for developing without a phone. */
export function createPointerSource(target: () => HTMLElement | null, eyeHeightM = 1.7): PoseSource {
  let yaw = 0, pitch = 0, down = false;
  const q = new Quaternion();
  const move = (e: PointerEvent) => {
    if (!down) return;
    yaw -= e.movementX * 0.004;
    pitch = Math.max(-1.5, Math.min(1.5, pitch - e.movementY * 0.004));
  };
  const onDown = () => (down = true);
  const onUp = () => (down = false);
  return {
    kind: "pointer",
    tracksPosition: false,
    async start() {
      const el = target();
      el?.addEventListener("pointerdown", onDown);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointermove", move);
    },
    stop() {
      target()?.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointermove", move);
    },
    read(): Pose {
      q.setFromEuler(new Euler(pitch, yaw, 0, "YXZ"));
      return { position: [0, eyeHeightM, 0], quaternion: [q.x, q.y, q.z, q.w] };
    },
  };
}
