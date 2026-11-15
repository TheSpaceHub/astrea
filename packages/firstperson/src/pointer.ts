import { Euler, Quaternion } from "three";
import type { Pose, PoseSource } from "./pose";

/** Drag to look around. The desktop fallback, and handy for developing without a phone. */
export function createPointerSource(
  target: () => HTMLElement | null,
  eyeHeightM = 1.7,
  initialAzDeg = 0,
  initialElDeg = 0,
): PoseSource {
  let yaw = -initialAzDeg * Math.PI / 180;
  let pitch = Math.max(-1.5, Math.min(1.5, initialElDeg * Math.PI / 180));
  let activePointerId: number | null = null;
  let lastX = 0, lastY = 0;
  const q = new Quaternion();
  const move = (e: PointerEvent) => {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    yaw -= dx * 0.004;
    pitch = Math.max(-1.5, Math.min(1.5, pitch - dy * 0.004));
  };
  const onDown = (e: PointerEvent) => {
    if (e.target instanceof Element && e.target.closest("button")) return;
    if (activePointerId !== null) return;
    activePointerId = e.pointerId;
    lastX = e.clientX;
    lastY = e.clientY;
  };
  const onUp = (e: PointerEvent) => {
    if (e.pointerId === activePointerId) activePointerId = null;
  };
  return {
    kind: "pointer",
    tracksPosition: false,
    async start() {
      const el = target();
      el?.addEventListener("pointerdown", onDown);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      window.addEventListener("pointermove", move);
    },
    stop() {
      target()?.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("pointermove", move);
      activePointerId = null;
    },
    read(): Pose {
      q.setFromEuler(new Euler(pitch, yaw, 0, "YXZ"));
      return { position: [0, eyeHeightM, 0], quaternion: [q.x, q.y, q.z, q.w] };
    },
    lookAt(azDeg, elDeg) {
      yaw = -azDeg * Math.PI / 180;
      pitch = Math.max(-1.5, Math.min(1.5, elDeg * Math.PI / 180));
    },
  };
}
