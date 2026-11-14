"use client";
import { Canvas, useFrame } from "@react-three/fiber";
import type { ReactNode } from "react";
import type { PoseSource } from "./pose";

function PoseCamera({ source }: { source: PoseSource }) {
  useFrame(({ camera }) => {
    const p = source.read();
    camera.position.set(...p.position);
    camera.quaternion.set(...p.quaternion);
  });
  return null;
}

/**
 * Renders `children` (scene content, e.g. <SurfaceWorld/> from @lunar/scene3d, or a
 * spacecraft cockpit) from the viewpoint reported by `source`.
 */
export function FirstPersonView({ source, children }: { source: PoseSource; children: ReactNode }) {
  return (
    <Canvas camera={{ fov: 82, near: 0.05, far: 20000, position: [0, 1.7, 0] }}>
      <PoseCamera source={source} />
      {children}
    </Canvas>
  );
}
