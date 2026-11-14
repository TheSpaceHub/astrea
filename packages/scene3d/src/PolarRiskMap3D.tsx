"use client";
/**
 * 3D local risk patch centred on the selected site (same framing idea as RiskMap2D).
 */
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { Layer, Site } from "@lunar/contracts";

export interface PolarRiskMap3DProps {
  layer: Layer | null;
  imageUrl?: string | null;
  layersBaseUrl?: string;
  sites?: Site[];
  selectedSiteId?: string | null;
  diskRadiusM?: number;
  onSelectSite?: (id: string) => void;
}

const R_MOON_M = 1_737_400;
const KM = 1000;

function latLonToStereoKm(latDeg: number, lonDeg: number): [number, number] {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const rho = 2 * R_MOON_M * Math.tan(Math.PI / 4 + lat / 2);
  return [(rho * Math.sin(lon)) / KM, (rho * Math.cos(lon)) / KM];
}

function viewHalfSpanKm(diskRadiusM: number): number {
  return Math.max(40, ((diskRadiusM || 100) * 50) / 1000, 25);
}

function AccuracyDisk({ radiusKm }: { radiusKm: number }) {
  const r = Math.max(radiusKm, 0.15);
  const ticks = useMemo(() => [0, 1, 2, 3].map((i) => {
    const a = (i * Math.PI) / 2;
    const len = r * 0.14;
    return (
      <mesh key={i} position={[Math.cos(a) * r, 0.06, Math.sin(a) * r]} rotation={[0, -a, 0]}>
        <boxGeometry args={[len, 0.04, len * 0.2]} />
        <meshBasicMaterial color="#ffe6a8" transparent opacity={0.9} />
      </mesh>
    );
  }), [r]);

  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]}>
        <circleGeometry args={[r, 64]} />
        <meshBasicMaterial color="#ffc85a" transparent opacity={0.16} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.04, 0]}>
        <ringGeometry args={[r * 0.96, r, 64]} />
        <meshBasicMaterial color="#ffd878" transparent opacity={0.95} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>
      {ticks}
    </group>
  );
}

function FrameCamera({ target, spanKm }: { target: [number, number]; spanKm: number }) {
  const camera = useThree((s) => s.camera as THREE.PerspectiveCamera);
  const controls = useThree((s) => s.controls) as unknown as {
    target: THREE.Vector3;
    update: () => void;
  } | null;
  useEffect(() => {
    const [x, y] = target;
    const h = spanKm * 1.35;
    camera.position.set(x, h, -y + spanKm * 0.15);
    camera.near = 0.05;
    camera.far = 5000;
    camera.updateProjectionMatrix();
    if (controls) {
      controls.target.set(x, 0, -y);
      controls.update();
    }
  }, [camera, controls, target, spanKm]);
  return null;
}

function RiskScene({
  layer, imageUrl, layersBaseUrl, sites, selectedSiteId, diskRadiusM, onSelectSite,
}: PolarRiskMap3DProps) {
  const selected = sites?.find((s) => s.id === selectedSiteId) ?? sites?.[0];
  const focus = useMemo(
    () => (selected ? latLonToStereoKm(selected.latDeg, selected.lonDeg) : [0, 0] as [number, number]),
    [selected],
  );
  const halfKm = viewHalfSpanKm(diskRadiusM ?? 100);
  const extent = layer?.extentM ?? [-304000, -304000, 304000, 304000];
  const [lxmin, lymin, lxmax, lymax] = extent;

  const url = imageUrl
    ?? (layer ? `${(layersBaseUrl ?? "/layers").replace(/\/$/, "")}/${layer.url}` : null);

  const texture = useMemo(() => {
    if (!url || typeof window === "undefined") return null;
    const loader = new THREE.TextureLoader();
    const tex = loader.load(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    // UV window into the full polar texture, centred on the site
    const [fx, fy] = focus;
    const u0 = (fx * KM - halfKm * KM - lxmin) / (lxmax - lxmin);
    const u1 = (fx * KM + halfKm * KM - lxmin) / (lxmax - lxmin);
    const v0 = (lymax - (fy * KM + halfKm * KM)) / (lymax - lymin);
    const v1 = (lymax - (fy * KM - halfKm * KM)) / (lymax - lymin);
    tex.offset.set(u0, 1 - v1);
    tex.repeat.set(u1 - u0, v1 - v0);
    return tex;
  }, [url, focus, halfKm, lxmin, lymin, lxmax, lymax]);

  return (
    <>
      <FrameCamera target={focus} spanKm={halfKm * 2} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[focus[0], 0, -focus[1]]}>
        <circleGeometry args={[halfKm, 96]} />
        <meshBasicMaterial
          map={texture}
          transparent
          opacity={1}
          side={THREE.DoubleSide}
          toneMapped={false}
          depthWrite={false}
        />
      </mesh>
      {sites?.map((s) => {
        const [x, y] = latLonToStereoKm(s.latDeg, s.lonDeg);
        if (Math.hypot(x - focus[0], y - focus[1]) > halfKm * 1.05) return null;
        const isSel = s.id === selectedSiteId;
        return (
          <group key={s.id} position={[x, 0.15, -y]}>
            <mesh onClick={(e) => { e.stopPropagation(); onSelectSite?.(s.id); }}>
              <sphereGeometry args={[isSel ? 0.9 : 0.55, 16, 12]} />
              <meshBasicMaterial color={isSel ? "#ffe6a0" : "#9ec9ff"} />
            </mesh>
            {isSel && diskRadiusM && diskRadiusM > 0 && (
              <AccuracyDisk radiusKm={diskRadiusM / KM} />
            )}
          </group>
        );
      })}
    </>
  );
}

export function PolarRiskMap3D(props: PolarRiskMap3DProps) {
  return (
    <Canvas camera={{ position: [0, 80, 80], near: 0.05, far: 5000, fov: 45 }}>
      <color attach="background" args={["#05060a"]} />
      <ambientLight intensity={0.65} />
      <RiskScene {...props} />
      <OrbitControls makeDefault enableDamping maxPolarAngle={Math.PI / 2.05} minDistance={5} maxDistance={400} />
    </Canvas>
  );
}
