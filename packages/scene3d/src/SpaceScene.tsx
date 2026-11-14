"use client";
/**
 * Earth, Moon, Sun and an optional trajectory. Space scene: 1 unit = 1000 km, Y up.
 * Everything arrives as props in contract types; this package never fetches anything.
 * STUB: plain spheres. W2 adds textures, displacement, orbits, the translucent
 * "final Moon", the rocket marker and the camera transitions.
 */
import { Canvas } from "@react-three/fiber";
import { Line, OrbitControls, Stars } from "@react-three/drei";
import { useMemo } from "react";
import {
  EARTH_RADIUS_KM, MOON_RADIUS_KM, SPACE_SCENE_KM_PER_UNIT, eciToScene, latLonToMoonFixed,
  type BodiesResponse, type Site, type TrajectoryResponse, type Vec3,
} from "@lunar/contracts";

export interface SpaceSceneProps {
  /** One sample = one instant. The scene shows `bodies.samples[timeIndex]`. */
  bodies: BodiesResponse | null;
  timeIndex?: number;
  trajectory?: TrajectoryResponse | null;
  /** 0..1 along the trajectory, driven by the app's timeline. */
  trajectoryProgress?: number;
  sites?: Site[];
  selectedSiteId?: string | null;
  onSelectSite?: (id: string) => void;
  /** "earth" for the launch view, "moon" for site selection. */
  focus?: "earth" | "moon";
}

const k = 1 / SPACE_SCENE_KM_PER_UNIT;

export function SpaceScene({
  bodies, timeIndex = 0, trajectory, trajectoryProgress = 0, sites = [], selectedSiteId, onSelectSite, focus = "moon",
}: SpaceSceneProps) {
  const sample = bodies?.samples[Math.min(timeIndex, (bodies?.samples.length ?? 1) - 1)];
  const moonPos: Vec3 = sample ? eciToScene(sample.moonPosKm) : [384.4, 0, 0];
  const sunEci: Vec3 = sample ? eciToScene(sample.sunPosKm) : [1e5, 0, 0];
  // Place a visible Sun marker along the true direction (AU is too far to read at Moon scale).
  const sunMarker = useMemo(() => {
    const len = Math.hypot(sunEci[0], sunEci[1], sunEci[2]) || 1;
    const d = 1200; // scene units (~1.2e6 km) — far past the Moon, correct bearing
    return [ (sunEci[0] / len) * d, (sunEci[1] / len) * d, (sunEci[2] / len) * d ] as Vec3;
  }, [sunEci]);
  const path = useMemo(() => trajectory?.points.map((p) => eciToScene(p.posKm)) ?? [], [trajectory]);
  const ship = path.length ? path[Math.round(trajectoryProgress * (path.length - 1))] : null;
  const target: Vec3 = focus === "moon" ? moonPos : [0, 0, 0];

  return (
    // Moon focus: close-up of the Moon. Earth focus: far enough back to see the whole transfer.
    <Canvas
      camera={{
        position: focus === "moon" ? [target[0] + 6, target[1] + 3, target[2] + 6] : [150, 350, 650],
        near: 0.01, far: 1e7, fov: 45,
      }}
    >
      <color attach="background" args={["#000005"]} />
      <Stars radius={5e5} depth={1e5} count={4000} factor={2e4} fade={false} />
      <ambientLight intensity={0.15} />
      <directionalLight position={sunMarker} intensity={2.5} />

      <mesh>{/* Earth at the origin */}
        <sphereGeometry args={[EARTH_RADIUS_KM * k, 48, 32]} />
        <meshStandardMaterial color="#2a5db0" />
      </mesh>

      {/* Sun marker: true direction from Earth, scaled in for visual checks */}
      <mesh position={sunMarker}>
        <sphereGeometry args={[25, 24, 24]} />
        <meshBasicMaterial color="#fff2a8" />
      </mesh>

      <group position={moonPos}>
        <mesh>
          <sphereGeometry args={[MOON_RADIUS_KM * k, 64, 48]} />
          <meshStandardMaterial color="#9a9a9a" roughness={1} />
        </mesh>
        {sites.map((s) => {
          const [x, y, z] = latLonToMoonFixed(s.latDeg, s.lonDeg, 5000);
          return (
            <mesh key={s.id} position={[x * k, z * k, -y * k]} onClick={() => onSelectSite?.(s.id)}>
              <sphereGeometry args={[0.03, 12, 12]} />
              <meshBasicMaterial color={s.id === selectedSiteId ? "#ff3030" : "#ffd24a"} />
            </mesh>
          );
        })}
      </group>

      {path.length > 1 && <Line points={path} color="#59d0ff" lineWidth={1.5} />}
      {ship && (
        <mesh position={ship}>
          <sphereGeometry args={[4, 12, 12]} />
          <meshBasicMaterial color="#ffffff" />
        </mesh>
      )}
      <OrbitControls target={target} enablePan={false} minDistance={focus === "moon" ? 2.2 : 8} maxDistance={2000} />
    </Canvas>
  );
}
