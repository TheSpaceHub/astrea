"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { useTexture } from "@react-three/drei";
import {
  AdditiveBlending,
  BackSide,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Quaternion,
  SphereGeometry,
  LinearMipmapLinearFilter,
  SRGBColorSpace,
  type Texture,
  Vector3,
} from "three";
import catalog from "./data/gaia-visible-v1.json";
import { magnitudeToBrightness, magnitudeToSize, makeStarMaterial } from "./starPoints";

/**
 * Milky Way panorama: equirectangular, J2000 equatorial (RA 0→360° left to right, Dec +90°
 * at the top), with the galactic plane at its real position, so it lines up with the Gaia
 * stars below. Extracted from the high-fidelity Surface view environment.
 */
const MILKY_WAY_PANORAMA = "/textures/sky-galaxy/milky-way-equirect.jpg";
/** 8192×4096 version of the same panorama, used when the GPU supports 8K textures. */
const MILKY_WAY_PANORAMA_8K = "/textures/sky-galaxy/milky-way-equirect-8k.jpg";
const MILKY_WAY_EXPOSURE = 0.62;
const MAX_GAIA_MAGNITUDE = 9;

const GALAXY_SPRITES = [
  "/textures/sky-galaxy/blb-00.jpg",
  "/textures/sky-galaxy/irr-05.jpg",
  "/textures/sky-galaxy/irr-07.jpg",
  "/textures/sky-galaxy/irr-09.jpg",
];

const GALAXY_MARKERS = [
  { direction: [0.735, 0.139, 0.66] as const, size: [240, 140] as const, texture: 0, color: "#bacfff", opacity: 0.22 },
  { direction: [0.832, 0.36, 0.51] as const, size: [150, 92] as const, texture: 1, color: "#9bbcff", opacity: 0.28 },
  { direction: [0.055, 0.342, -0.938] as const, size: [190, 115] as const, texture: 2, color: "#ffcfb0", opacity: 0.32 },
  { direction: [0.29, 0.068, -0.956] as const, size: [105, 72] as const, texture: 3, color: "#e1c6ff", opacity: 0.34 },
];

/**
 * A sphere whose built-in UVs follow RA/Dec in the Gaia frame (+X RA 0, +Y RA 90°, +Z north
 * celestial pole). Three's sphere puts its pole on +Y and starts longitude on −X, so the
 * geometry is rotated: x_gaia = −x, y_gaia = z, z_gaia = y.
 */
function makeCelestialSphere(radius: number) {
  const geometry = new SphereGeometry(radius, 160, 96);
  geometry.applyMatrix4(
    new Matrix4().set(
      -1, 0, 0, 0,
       0, 0, 1, 0,
       0, 1, 0, 0,
       0, 0, 0, 1,
    ),
  );
  return geometry;
}

function srgbToLinear(channel: number) {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function srgbByteToLinear(channel: number) {
  return srgbToLinear(channel);
}

function makeStarGeometry(skyRadius: number, stars = catalog.stars) {
  const positions = new Float32Array(stars.length * 3);
  const colors = new Float32Array(stars.length * 3);
  const sizes = new Float32Array(stars.length);

  stars.forEach(([x, y, z, magnitude, rgb], index) => {
    positions.set([x * skyRadius, y * skyRadius, z * skyRadius], index * 3);

    const brightness = magnitudeToBrightness(magnitude);
    sizes[index] = magnitudeToSize(magnitude);
    const red = (rgb >> 16) & 0xff;
    const green = (rgb >> 8) & 0xff;
    const blue = rgb & 0xff;
    colors.set(
      [
        srgbToLinear(red) * brightness,
        srgbToLinear(green) * brightness,
        srgbToLinear(blue) * brightness,
      ],
      index * 3,
    );
  });

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  geometry.setAttribute("size", new Float32BufferAttribute(sizes, 1));
  return geometry;
}

function makeGaiaBestGeometry(buffer: ArrayBuffer, skyRadius: number) {
  const view = new DataView(buffer);
  if (view.byteLength < 12 || String.fromCharCode(...new Uint8Array(buffer, 0, 4)) !== "LPST") {
    throw new Error("Invalid Gaia LPST catalog header");
  }
  const version = view.getUint32(4, true);
  const recordCount = view.getUint32(8, true);
  const recordBytes = 28;
  if (version !== 1 || 12 + recordCount * recordBytes > view.byteLength) {
    throw new Error("Unsupported or truncated Gaia LPST catalog");
  }

  let visibleCount = 0;
  for (let i = 0; i < recordCount; i += 1) {
    if (view.getFloat32(12 + i * recordBytes + 12, true) <= MAX_GAIA_MAGNITUDE) visibleCount += 1;
  }
  const positions = new Float32Array(visibleCount * 3);
  const colors = new Float32Array(visibleCount * 3);
  const sizes = new Float32Array(visibleCount);
  let outputIndex = 0;
  for (let i = 0; i < recordCount; i += 1) {
    const offset = 12 + i * recordBytes;
    const magnitude = view.getFloat32(offset + 12, true);
    if (magnitude > MAX_GAIA_MAGNITUDE) continue;
    const x = view.getFloat32(offset, true);
    const y = view.getFloat32(offset + 4, true);
    const z = view.getFloat32(offset + 8, true);
    const distance = Math.hypot(x, y, z) || 1;
    positions.set(
      [(x / distance) * skyRadius, (y / distance) * skyRadius, (z / distance) * skyRadius],
      outputIndex * 3,
    );

    const brightness = magnitudeToBrightness(magnitude);
    sizes[outputIndex] = magnitudeToSize(magnitude);
    colors.set(
      [
        srgbByteToLinear(view.getUint8(offset + 16)) * brightness,
        srgbByteToLinear(view.getUint8(offset + 17)) * brightness,
        srgbByteToLinear(view.getUint8(offset + 18)) * brightness,
      ],
      outputIndex * 3,
    );
    outputIndex += 1;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  geometry.setAttribute("size", new Float32BufferAttribute(sizes, 1));
  return geometry;
}

/** Sharp, mip-mapped, maximally anisotropic sampling of the panorama. */
function prepareSkyTexture(texture: Texture, maxAnisotropy: number) {
  if (texture.userData.skyPrepared) return;
  texture.userData.skyPrepared = true;
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = Math.max(1, maxAnisotropy);
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
}

export interface GalaxySkyboxProps {
  /** Outer celestial sphere radius in scene units (default: 15,000 for surface, 550,000 for space). */
  radius?: number;
  /** Keep skybox centered on active camera so stars stay at infinity with zero parallax. */
  followCamera?: boolean;
  /** Rotate sky with lunar sidereal period (27.3 days) as viewed from surface. */
  lunarRotation?: boolean;
  /** Exposure factor for Milky Way panorama (default: 0.62). */
  exposure?: number;
}

/**
 * Reusable aerospace-grade deep space Galaxy Skybox extracted from the Surface view:
 * 1. Equirectangular Milky Way panorama (J2000 aligned, BackSide, non-intrusive 0.62 exposure)
 * 2. High-contrast deep space galaxy sprites & nebulae billboards
 * 3. Gaia DR3 + Hipparcos stars with realistic magnitude & spectral colors
 */
export function GalaxySkybox({
  radius = 15000,
  followCamera = true,
  lunarRotation = false,
  exposure = MILKY_WAY_EXPOSURE,
}: GalaxySkyboxProps) {
  const sky = useRef<Group>(null);
  const [geometry, setGeometry] = useState(() => makeStarGeometry(radius));

  const galaxyTextures = useTexture(GALAXY_SPRITES);
  galaxyTextures.forEach((texture) => {
    texture.colorSpace = SRGBColorSpace;
  });

  const gl = useThree((state) => state.gl);
  const dpr = useThree((state) => state.viewport.dpr);
  const milkyWay = useTexture(gl.capabilities.maxTextureSize >= 8192 ? MILKY_WAY_PANORAMA_8K : MILKY_WAY_PANORAMA);
  prepareSkyTexture(milkyWay, gl.capabilities.getMaxAnisotropy());

  const celestialSphere = useMemo(() => makeCelestialSphere(radius * 0.985), [radius]);
  useEffect(() => () => celestialSphere.dispose(), [celestialSphere]);

  const exposureColor = useMemo(() => new Color(exposure, exposure, exposure), [exposure]);

  useEffect(() => {
    let cancelled = false;
    fetch("/gaia/gaia-dr3-best-v1.bin")
      .then((response) => {
        if (!response.ok) throw new Error(`Gaia DR3 data failed: ${response.status}`);
        return response.arrayBuffer();
      })
      .then((buffer) => {
        const bestCatalog = makeGaiaBestGeometry(buffer, radius);
        if (cancelled) bestCatalog.dispose();
        else setGeometry(bestCatalog);
      })
      .catch((error) => console.error(error));
    return () => {
      cancelled = true;
    };
  }, [radius]);

  useEffect(() => () => geometry.dispose(), [geometry]);

  useFrame(({ camera }) => {
    if (!sky.current) return;
    if (followCamera) {
      sky.current.position.copy(camera.position);
    }
    if (lunarRotation) {
      const lunarSiderealDayMs = 27.321661 * 86_400_000;
      sky.current.rotation.y = ((Date.now() / lunarSiderealDayMs) * Math.PI * 2) % (Math.PI * 2);
    }
  });

  const starMaterial = useMemo(() => makeStarMaterial(0.94), []);
  starMaterial.uniforms.uPixelRatio.value = dpr;
  useEffect(() => () => starMaterial.dispose(), [starMaterial]);

  const markerScale = radius / 15000;

  return (
    <group ref={sky}>
      {/* 1. Celestial sphere with the Milky Way panorama, seen from inside */}
      <mesh geometry={celestialSphere} frustumCulled={false} renderOrder={-3}>
        <meshBasicMaterial
          map={milkyWay}
          color={exposureColor}
          side={BackSide}
          depthWrite={false}
          toneMapped={false}
          fog={false}
        />
      </mesh>

      {/* 2. Deep space galaxy markers & nebulae billboards */}
      {GALAXY_MARKERS.map((galaxy, index) => {
        const direction = new Vector3(...galaxy.direction).normalize();
        const facing = new Quaternion().setFromUnitVectors(
          new Vector3(0, 0, 1),
          direction.clone().negate(),
        );
        return (
          <mesh
            key={index}
            position={direction.clone().multiplyScalar(radius * 0.96)}
            quaternion={facing}
            renderOrder={-1}
          >
            <planeGeometry args={[galaxy.size[0] * markerScale, galaxy.size[1] * markerScale]} />
            <meshBasicMaterial
              map={galaxyTextures[galaxy.texture]}
              color={galaxy.color}
              transparent
              opacity={galaxy.opacity}
              blending={AdditiveBlending}
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
        );
      })}

      {/* 3. Gaia DR3 + Hipparcos stars */}
      <points geometry={geometry} material={starMaterial} frustumCulled={false} />
    </group>
  );
}
