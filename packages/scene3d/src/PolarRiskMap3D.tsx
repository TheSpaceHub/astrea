"use client";
/**
 * 3D local risk patch centred on the selected site (same framing idea as RiskMap2D).
 * Labels use canvas sprites (not drei Html) — Html + React 19 / R3F 9.8 races multiple portals.
 */
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Layer, Site } from "@lunar/contracts";

export interface PolarLandmark {
  id: string;
  name: string;
  latDeg: number;
  lonDeg: number;
}

export interface PolarRiskMap3DProps {
  layer: Layer | null;
  imageUrl?: string | null;
  layersBaseUrl?: string;
  sites?: Site[];
  landmarks?: PolarLandmark[];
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
  return Math.max(80, ((diskRadiusM || 100) * 50) / 1000, 50);
}

function shortLabel(name: string) {
  const cut = name.split(",")[0] ?? name;
  return cut.length <= 22 ? cut : `${cut.slice(0, 20)}…`;
}

function makeLabelTexture(text: string, selected: boolean, landmark: boolean): THREE.CanvasTexture {
  const padX = 14;
  const padY = 8;
  const font = landmark ? "600 20px system-ui,sans-serif" : "600 22px system-ui,sans-serif";
  const measure = document.createElement("canvas").getContext("2d")!;
  measure.font = font;
  const tw = Math.ceil(measure.measureText(text).width);
  const w = tw + padX * 2;
  const h = (landmark ? 28 : 32) + padY;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const r = 10;
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.arcTo(w, 0, w, h, r);
  ctx.arcTo(w, h, 0, h, r);
  ctx.arcTo(0, h, 0, 0, r);
  ctx.arcTo(0, 0, w, 0, r);
  ctx.closePath();
  ctx.fillStyle = landmark ? "rgba(5,8,16,0.55)" : "rgba(5,8,16,0.72)";
  ctx.fill();
  ctx.strokeStyle = selected
    ? "rgba(255,230,168,0.75)"
    : landmark
      ? "rgba(200,220,235,0.3)"
      : "rgba(168,208,255,0.4)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = selected ? "#ffe6a8" : landmark ? "rgba(210,225,240,0.9)" : "#d7e8ff";
  ctx.fillText(text, w / 2, h / 2 + 1);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

function LabelSprite({
  text,
  selected = false,
  landmark = false,
  scale = 6,
}: {
  text: string;
  selected?: boolean;
  landmark?: boolean;
  scale?: number;
}) {
  const mat = useMemo(() => {
    const map = makeLabelTexture(text, selected, landmark);
    const m = new THREE.SpriteMaterial({
      map,
      transparent: true,
      // alphaTest avoids transparent-sort flicker that hides labels at some camera angles
      alphaTest: 0.15,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      sizeAttenuation: true,
    });
    return m;
  }, [text, selected, landmark]);

  useEffect(() => () => {
    mat.map?.dispose();
    mat.dispose();
  }, [mat]);

  const img = mat.map?.image as { width: number; height: number } | undefined;
  const aspect = img ? img.width / img.height : 4;
  return (
    <sprite
      position={[0, 3.5, 0]}
      scale={[scale * aspect, scale, 1]}
      material={mat}
      renderOrder={1000}
      frustumCulled={false}
    />
  );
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
  const ready = useRef(false);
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
      ready.current = true;
    }
  }, [camera, controls, target, spanKm]);
  // OrbitControls may mount one frame after makeDefault — nudge once it appears
  useFrame(() => {
    if (ready.current || !controls) return;
    const [x, y] = target;
    controls.target.set(x, 0, -y);
    controls.update();
    ready.current = true;
  });
  return null;
}

function RiskScene({
  layer, imageUrl, layersBaseUrl, sites, landmarks, selectedSiteId, diskRadiusM, onSelectSite,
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
    const [fx, fy] = focus;
    const u0 = (fx * KM - halfKm * KM - lxmin) / (lxmax - lxmin);
    const u1 = (fx * KM + halfKm * KM - lxmin) / (lxmax - lxmin);
    const v0 = (lymax - (fy * KM + halfKm * KM)) / (lymax - lymin);
    const v1 = (lymax - (fy * KM - halfKm * KM)) / (lymax - lymin);
    tex.offset.set(u0, 1 - v1);
    tex.repeat.set(u1 - u0, v1 - v0);
    return tex;
  }, [url, focus, halfKm, lxmin, lymin, lxmax, lymax]);

  useEffect(() => () => {
    texture?.dispose();
  }, [texture]);

  // Drop landmarks that sit on top of a catalog site (same place → “double” labels)
  const visibleLandmarks = useMemo(() => {
    const list = landmarks ?? [];
    const sitePts = (sites ?? []).map((s) => latLonToStereoKm(s.latDeg, s.lonDeg));
    return list.filter((lm) => {
      const [x, y] = latLonToStereoKm(lm.latDeg, lm.lonDeg);
      if (Math.hypot(x - focus[0], y - focus[1]) > halfKm * 1.05) return false;
      return !sitePts.some(([sx, sy]) => Math.hypot(x - sx, y - sy) < 5);
    });
  }, [landmarks, sites, focus, halfKm]);

  return (
    <>
      <FrameCamera target={focus} spanKm={halfKm * 2} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[focus[0], 0, -focus[1]]} renderOrder={0}>
        <circleGeometry args={[halfKm, 96]} />
        <meshBasicMaterial
          map={texture}
          side={THREE.DoubleSide}
          toneMapped={false}
          depthWrite
          depthTest
        />
      </mesh>

      {visibleLandmarks.map((lm) => {
        const [x, y] = latLonToStereoKm(lm.latDeg, lm.lonDeg);
        return (
          <group key={lm.id} position={[x, 0.35, -y]}>
            <mesh rotation={[0, Math.PI / 4, 0]} renderOrder={2}>
              <octahedronGeometry args={[0.55, 0]} />
              <meshBasicMaterial color="#d2e6f5" depthTest depthWrite />
            </mesh>
            <LabelSprite text={lm.name} landmark scale={5.5} />
          </group>
        );
      })}

      {sites?.map((s) => {
        const [x, y] = latLonToStereoKm(s.latDeg, s.lonDeg);
        if (Math.hypot(x - focus[0], y - focus[1]) > halfKm * 1.05) return null;
        const isSel = s.id === selectedSiteId;
        return (
          <group key={s.id} position={[x, 0.4, -y]}>
            <mesh
              renderOrder={3}
              onClick={(e) => { e.stopPropagation(); onSelectSite?.(s.id); }}
            >
              <sphereGeometry args={[isSel ? 1.1 : 0.7, 16, 12]} />
              <meshBasicMaterial color={isSel ? "#ffe6a0" : "#9ec9ff"} depthTest depthWrite />
            </mesh>
            {isSel && diskRadiusM && diskRadiusM > 0 && (
              <AccuracyDisk radiusKm={diskRadiusM / KM} />
            )}
            <LabelSprite text={shortLabel(s.name)} selected={isSel} scale={6.5} />
          </group>
        );
      })}
    </>
  );
}

export function PolarRiskMap3D(props: PolarRiskMap3DProps) {
  return (
    <div style={{ width: "100%", height: "100%" }}>
      <Canvas
        style={{ width: "100%", height: "100%" }}
        camera={{ position: [0, 80, 80], near: 0.05, far: 5000, fov: 45 }}
      >
        <color attach="background" args={["#05060a"]} />
        <ambientLight intensity={0.65} />
        <RiskScene {...props} />
        <OrbitControls makeDefault enableDamping maxPolarAngle={Math.PI / 2.05} minDistance={5} maxDistance={400} />
      </Canvas>
    </div>
  );
}
