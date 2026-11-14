"use client";
/**
 * Shared Gaia DR3 + Hipparcos 3D skybox (91,875 real stars, mag <= 8.2) on a unit-sphere
 * BufferGeometry scaled cleanly to any scene's far-plane radius and centered on the camera.
 */
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";

let cachedGaiaUnitGeometry: THREE.BufferGeometry | null = null;
let gaiaLoadStarted = false;
const gaiaListeners = new Set<() => void>();

/** Fetch and cache `/stars/gaia-bright-v1.bin` once on a unit sphere (1 unit radius). */
export function ensureGaiaStars(onReady?: (geom: THREE.BufferGeometry) => void): THREE.BufferGeometry | null {
  if (cachedGaiaUnitGeometry) {
    onReady?.(cachedGaiaUnitGeometry);
    return cachedGaiaUnitGeometry;
  }
  if (typeof window === "undefined") return null;
  if (onReady) {
    const cb = () => {
      if (cachedGaiaUnitGeometry) onReady(cachedGaiaUnitGeometry);
    };
    gaiaListeners.add(cb);
  }
  if (gaiaLoadStarted) return null;
  gaiaLoadStarted = true;

  fetch("/stars/gaia-bright-v1.bin")
    .then((res) => (res.ok ? res.arrayBuffer() : null))
    .then((buf) => {
      if (!buf || buf.byteLength < 12) return;
      const view = new DataView(buf);
      const magic = String.fromCharCode(
        view.getUint8(0),
        view.getUint8(1),
        view.getUint8(2),
        view.getUint8(3),
      );
      const ver = view.getUint32(4, true);
      const count = view.getUint32(8, true);
      if (magic !== "LPWS" || ver !== 1 || buf.byteLength < 12 + count * 20) return;

      const positions = new Float32Array(count * 3);
      const colors = new Float32Array(count * 3);
      const sizes = new Float32Array(count);

      for (let i = 0; i < count; i++) {
        const off = 12 + i * 20;
        const ux = view.getFloat32(off, true);
        const uy = view.getFloat32(off + 4, true);
        const uz = view.getFloat32(off + 8, true);
        const mag = view.getFloat32(off + 12, true);
        const r = view.getUint8(off + 16) / 255;
        const g = view.getUint8(off + 17) / 255;
        const b = view.getUint8(off + 18) / 255;

        const i3 = i * 3;
        positions[i3] = ux;
        positions[i3 + 1] = uy;
        positions[i3 + 2] = uz;

        const lum = r * 0.299 + g * 0.587 + b * 0.114;
        const sat = 1.25;
        const sr = THREE.MathUtils.clamp(lum + (r - lum) * sat, 0, 1);
        const sg = THREE.MathUtils.clamp(lum + (g - lum) * sat, 0, 1);
        const sb = THREE.MathUtils.clamp(lum + (b - lum) * sat, 0, 1);
        const brightness = THREE.MathUtils.clamp(Math.pow(10, -0.25 * (mag - 1.2)), 0.14, 1.35);

        colors[i3] = sr * brightness;
        colors[i3 + 1] = sg * brightness;
        colors[i3 + 2] = sb * brightness;
        sizes[i] = THREE.MathUtils.clamp(5.4 - mag * 0.48, 1.15, 6.4);
      }

      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geom.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
      geom.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
      geom.computeBoundingSphere();
      cachedGaiaUnitGeometry = geom;
      gaiaListeners.forEach((cb) => cb());
      gaiaListeners.clear();
    })
    .catch(() => {
      // Keep deep-space background if static catalog cannot be fetched
    });

  return null;
}

export const gaiaStarsVertex = /* glsl */ `
attribute float aSize;
attribute vec3 aColor;
uniform float uPixelRatio;
varying vec3 vColor;
#include <common>
#include <logdepthbuf_pars_vertex>
void main() {
  vColor = aColor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uPixelRatio;
  #include <logdepthbuf_vertex>
}
`;

export const gaiaStarsFragment = /* glsl */ `
varying vec3 vColor;
#include <logdepthbuf_pars_fragment>
void main() {
  #include <logdepthbuf_fragment>
  vec2 uv = gl_PointCoord - 0.5;
  float r2 = dot(uv, uv);
  if (r2 > 0.25) discard;
  float core = exp(-r2 * 28.0);
  float halo = exp(-r2 * 7.5) * 0.28;
  gl_FragColor = vec4(vColor * (core + halo), 1.0);
}
`;

export function createGaiaStarMaterial(pixelRatio = 1): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPixelRatio: { value: Math.min(2, pixelRatio || 1) },
    },
    vertexShader: gaiaStarsVertex,
    fragmentShader: gaiaStarsFragment,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
}

export interface GalaxySkyboxProps {
  /** Sky sphere radius (should sit comfortably inside the scene camera's far plane). */
  radius?: number;
  /** Keep the skybox centered on the active camera so stars sit at infinity with zero parallax. */
  followCamera?: boolean;
}

/**
 * Reusable R3F Gaia DR3 skybox with 91,875 real stars in J2000 equatorial coordinates.
 */
export function GalaxySkybox({ radius = 550_000, followCamera = true }: GalaxySkyboxProps) {
  const { gl } = useThree();
  const pointsRef = useRef<THREE.Points>(null);
  const [geom, setGeom] = useState<THREE.BufferGeometry | null>(() => cachedGaiaUnitGeometry);

  const material = useMemo(() => createGaiaStarMaterial(gl.getPixelRatio()), [gl]);

  useEffect(() => {
    const ready = ensureGaiaStars((g) => setGeom(g));
    if (ready) setGeom(ready);
  }, []);

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  useFrame(({ camera }) => {
    material.uniforms.uPixelRatio.value = Math.min(2, gl.getPixelRatio() || 1);
    if (pointsRef.current && followCamera) {
      pointsRef.current.position.copy(camera.position);
    }
  });

  if (!geom) return null;
  return (
    <points
      ref={pointsRef}
      geometry={geom}
      material={material}
      scale={[radius, radius, radius]}
      frustumCulled={false}
      renderOrder={-10}
    />
  );
}
