"use client";
import { Canvas, useFrame } from "@react-three/fiber";
import { ACESFilmicToneMapping, Quaternion, SRGBColorSpace } from "three";
import { useMemo, useRef, type ReactNode } from "react";
import type { PoseSource } from "./pose";

function PoseCamera({ source }: { source: PoseSource }) {
  const targetQ = useRef(new Quaternion());
  const initialized = useRef(false);

  useFrame(({ camera }, delta) => {
    const p = source.read();
    camera.position.set(p.position[0], p.position[1], p.position[2]);
    targetQ.current.set(p.quaternion[0], p.quaternion[1], p.quaternion[2], p.quaternion[3]);

    if (source.kind === "device-orientation" && initialized.current) {
      const alpha = 1 - Math.exp(-20 * Math.min(delta, 0.05));
      camera.quaternion.slerp(targetQ.current, alpha);
    } else {
      camera.quaternion.copy(targetQ.current);
      initialized.current = true;
    }
  });
  return null;
}

/**
 * Renders `children` (scene content, e.g. <SurfaceWorld/> from @lunar/scene3d, or a
 * spacecraft cockpit) from the viewpoint reported by `source`.
 */
export function FirstPersonView({ source, children }: { source: PoseSource; children: ReactNode }) {
  const isMobile = useMemo(() => {
    if (typeof window === "undefined") return false;
    return window.matchMedia?.("(pointer: coarse)").matches || window.innerWidth <= 820;
  }, []);

  return (
    <Canvas
      camera={{ fov: 54, near: 0.4, far: 140000, position: [0, 2.2, 0] }}
      dpr={isMobile ? 1 : [1, 1.5]}
      shadows={isMobile ? "basic" : true}
      gl={{ antialias: !isMobile, powerPreference: "high-performance" }}
      onCreated={({ gl }) => {
        gl.toneMapping = ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.12;
        gl.outputColorSpace = SRGBColorSpace;
      }}
    >
      <PoseCamera source={source} />
      {children}
    </Canvas>
  );
}
