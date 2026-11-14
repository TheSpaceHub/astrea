"use client";
/**
 * Moon-centred view of the Earth-Moon-Sun system (QuickMap-style): the Moon sits at the origin,
 * real sizes and distances, procedural surfaces, eclipses, earthshine, libration.
 * The time-dependent geometry comes from `moon-centric/model.ts` (PLACEHOLDER maths, no data).
 * This component never fetches anything: time, frame and layers arrive as props.
 */
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Html } from "@react-three/drei";
import { Suspense, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { computeSystemState, type Frame, type LatLon } from "./moon-centric/model";
import {
  MOON_R, createCameraRig, createMoonCentricSystem, defaultOptions, moonTextureUrls, type CameraPreset,
} from "./moon-centric/system";
import { GalaxySkybox } from "./GalaxySkybox";

export interface MoonCentricSceneProps {
  /** Days since J2000 (2000-01-01T12:00Z). Use `daysSinceJ2000(date)`. */
  tDays: number;
  /** Optional live clock read every frame (takes precedence over `tDays`), so an animated
   *  time does not have to re-render React 60 times a second. */
  timeRef?: { current: number };
  frame?: Frame;
  showGrid?: boolean;
  showEclipses?: boolean;
  showOrbit?: boolean;
  showEarthshine?: boolean;
  showLabels?: boolean;
  /** Where 09_moon_textures.py published the real maps (default "/moon"); null = procedural only. */
  textureBaseUrl?: string | null;
  /** Moon brightness multiplier, default 0.72. */
  brightness?: number;
  /** Change `nonce` to fly to the preset again. */
  cameraPreset?: { kind: CameraPreset; nonce: number };
  /** Keep the camera on the Moon-Earth line (the near side as seen from Earth). */
  followEarth?: boolean;
  picked?: LatLon | null;
  onPickSurface?: (p: LatLon) => void;
}

function SystemContent({
  tDays, timeRef, frame = "inertial", showGrid = false, showEclipses = true, showOrbit = true, showEarthshine = true,
  showLabels = true, textureBaseUrl = "/moon", brightness = defaultOptions.exposure, cameraPreset, followEarth = false, picked = null, onPickSurface,
}: MoonCentricSceneProps) {
  const { camera, gl } = useThree();
  const setDpr = useThree((s) => s.setDpr);
  const system = useMemo(() => createMoonCentricSystem(), []);
  const controls = useMemo(() => {
    const c = new OrbitControls(camera, gl.domElement);
    c.enableDamping = true;
    c.enablePan = false;
    c.maxDistance = 4000;
    return c;
  }, [camera, gl]);
  const rig = useMemo(() => createCameraRig(system, camera, controls), [system, camera, controls]);
  useEffect(() => () => { controls.dispose(); system.dispose(); }, [controls, system]);
  // Render at lower resolution while the user drags or zooms, full resolution once it settles.
  useEffect(() => {
    const full = Math.min(window.devicePixelRatio || 1, 1.5);
    const low = Math.min(full, 0.75);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => { clearTimeout(timer); setDpr(low); };
    const end = () => { clearTimeout(timer); timer = setTimeout(() => setDpr(full), 350); };
    const onWheel = () => { start(); end(); };
    controls.addEventListener("start", start);
    controls.addEventListener("end", end);
    gl.domElement.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      clearTimeout(timer);
      controls.removeEventListener("start", start);
      controls.removeEventListener("end", end);
      gl.domElement.removeEventListener("wheel", onWheel);
    };
  }, [controls, gl, setDpr]);
  useEffect(() => {
    if (textureBaseUrl) system.loadTextures(moonTextureUrls(textureBaseUrl, gl.capabilities.maxTextureSize, gl.capabilities.getMaxAnisotropy()));
  }, [system, gl, textureBaseUrl]);

  const stateRef = useRef(computeSystemState(tDays));
  const lastT = useRef(tDays);
  if (!timeRef && tDays !== lastT.current) { lastT.current = tDays; stateRef.current = computeSystemState(tDays); }
  const opts = useMemo(() => ({
    ...defaultOptions, frame, showGrid, showEclipses, showOrbit, earthshine: showEarthshine ? 1 : 0, exposure: brightness,
  }), [frame, showGrid, showEclipses, showOrbit, showEarthshine, brightness]);

  // first frame: place the camera with the right geometry
  const placed = useRef(false);
  useEffect(() => {
    system.update(stateRef.current, opts, camera);
    if (!placed.current) { placed.current = true; rig.flyTo(cameraPreset?.kind ?? "moon", 0); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (cameraPreset) rig.flyTo(cameraPreset.kind); }, [cameraPreset?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => rig.setFollow(followEarth), [rig, followEarth]);
  useEffect(() => system.setPicked(picked), [system, picked]);

  const earthLabel = useRef<THREE.Group>(null);
  const sunLabel = useRef<THREE.Group>(null);
  useFrame(() => {
    if (timeRef && timeRef.current !== lastT.current) {
      lastT.current = timeRef.current;
      stateRef.current = computeSystemState(timeRef.current);
    }
    rig.update();
    system.update(stateRef.current, opts, camera);
    earthLabel.current?.position.copy(system.earthPosition).add(new THREE.Vector3(0, 9, 0));
    sunLabel.current?.position.copy(system.sunPosition);
  });

  return (
    <>
      <primitive
        object={system.root}
        onClick={(e: { object: THREE.Object3D; point: THREE.Vector3; delta: number; stopPropagation(): void }) => {
          if (e.object !== system.moon || e.delta > 4) return; // ignore drags
          e.stopPropagation();
          onPickSurface?.(system.pointToLatLon(e.point));
        }}
      />
      {showLabels && (
        <>
          <group ref={earthLabel}><Html center className="mc-label mc-earth" zIndexRange={[10, 0]}>Earth</Html></group>
          <group ref={sunLabel}><Html center className="mc-label mc-sun" zIndexRange={[10, 0]}>Sun</Html></group>
        </>
      )}
    </>
  );
}

export function MoonCentricScene(props: MoonCentricSceneProps) {
  return (
    <Canvas
      gl={{ antialias: true, logarithmicDepthBuffer: true, powerPreference: "high-performance" }}
      dpr={[1, 1.5]}
      camera={{ position: [4, 1.5, 4], near: 0.0005, far: 400_000, fov: 45 }}
      onCreated={({ gl, camera }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        (camera as THREE.PerspectiveCamera).position.setLength(MOON_R * 3);
      }}
    >
      <color attach="background" args={["#020306"]} />
      <Suspense fallback={null}>
        <GalaxySkybox radius={300_000} />
      </Suspense>
      <SystemContent {...props} />
    </Canvas>
  );
}
