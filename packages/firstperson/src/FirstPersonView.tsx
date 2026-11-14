"use client";
import { Canvas, useFrame } from "@react-three/fiber";
import { ACESFilmicToneMapping, SRGBColorSpace } from "three";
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
    <Canvas
      camera={{ fov: 54, near: 0.15, far: 140000, position: [0, 2.2, 0] }}
      dpr={[1, 1.6]}
      shadows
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
