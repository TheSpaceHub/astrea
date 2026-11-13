"use client";
/**
 * What you see standing at a site. Surface scene: 1 unit = 1 m, Y up, -Z = north, +X = east.
 * This component is ONLY scene content (no <Canvas>, no camera) so that both the desktop
 * site viewer and the phone first-person view (packages/firstperson) can mount it.
 * STUB: flat ground plus Sun and Earth discs. W2 adds the terrain mesh from the 5 m DEM
 * tiles, shadows and the skyline.
 */
import { azElToEnu, enuToScene, type EphemerisSample, type Vec3 } from "@lunar/contracts";

export interface SurfaceWorldProps {
  /** Sun and Earth directions for the instant being shown. */
  sample: EphemerisSample | null;
  /** Base URL of the terrain tiles for this site (from the layer manifest). Unused in the stub. */
  terrainUrl?: string | null;
}

const SKY_M = 5000; // discs are drawn on a sphere this far away; far enough to look fixed

function skyPoint(azDeg: number, elDeg: number): Vec3 {
  const [e, n, u] = azElToEnu(azDeg, elDeg);
  return enuToScene([e * SKY_M, n * SKY_M, u * SKY_M]);
}

export function SurfaceWorld({ sample }: SurfaceWorldProps) {
  const sun = sample ? skyPoint(sample.sun.azDeg, sample.sun.elDeg) : null;
  const earth = sample ? skyPoint(sample.earth.azDeg, sample.earth.elDeg) : null;
  return (
    <>
      <color attach="background" args={["#000000"]} />
      <ambientLight intensity={0.05} />
      {sun && <directionalLight position={sun} intensity={3} />}
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[4000, 4000, 64, 64]} />
        <meshBasicMaterial color="#3a3a3a" wireframe />{/* unlit so the stub is visible at night */}
      </mesh>
      {sun && (
        <mesh position={sun}>
          <sphereGeometry args={[SKY_M * 0.00465, 24, 24]} />{/* Sun: 0.53 deg across */}
          <meshBasicMaterial color="#fff6d0" />
        </mesh>
      )}
      {earth && (
        <mesh position={earth}>
          <sphereGeometry args={[SKY_M * 0.0166, 24, 24]} />{/* Earth: 1.9 deg across */}
          <meshBasicMaterial color="#3b7be0" />
        </mesh>
      )}
    </>
  );
}
