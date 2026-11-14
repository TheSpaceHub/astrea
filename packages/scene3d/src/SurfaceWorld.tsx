"use client";
/** First-person lunar surface scene. Scene units are metres; +Y is up and -Z is north. */
import { useMemo } from "react";
import { useTexture } from "@react-three/drei";
import {
  BackSide, CanvasTexture, Float32BufferAttribute, NoColorSpace, PlaneGeometry,
  RepeatWrapping, SRGBColorSpace, Vector2,
} from "three";
import { azElToEnu, enuToScene, type EphemerisSample, type Vec3 } from "@lunar/contracts";

export interface SurfaceWorldProps {
  /** Sun and Earth directions for the instant being shown. */
  sample: EphemerisSample | null;
  /** Center the terrain texture on the selected lunar landing site. */
  siteLatDeg?: number;
  siteLonDeg?: number;
  /** Base URL of W4 terrain tiles. */
  terrainUrl?: string | null;
}

const SKY_M = 5000;
const MOON_RADIUS_M = 1_737_400;
const GROUND_SIZE_M = 12_000;
const GROUND_SEGMENTS = 256;

function skyPoint(azDeg: number, elDeg: number): Vec3 {
  const [e, n, u] = azElToEnu(azDeg, elDeg);
  return enuToScene([e * SKY_M, n * SKY_M, u * SKY_M]);
}

function destination(lat1: number, lon1: number, eastM: number, northM: number) {
  const distance = Math.hypot(eastM, northM);
  if (distance < 1e-6) return [lat1, lon1] as const;
  const angularDistance = distance / MOON_RADIUS_M;
  const bearing = Math.atan2(eastM, northM);
  const phi1 = (lat1 * Math.PI) / 180;
  const lambda1 = (lon1 * Math.PI) / 180;
  const phi2 = Math.asin(
    Math.sin(phi1) * Math.cos(angularDistance) +
      Math.cos(phi1) * Math.sin(angularDistance) * Math.cos(bearing),
  );
  const lambda2 =
    lambda1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(phi1),
      Math.cos(angularDistance) - Math.sin(phi1) * Math.sin(phi2),
    );
  return [(phi2 * 180) / Math.PI, (lambda2 * 180) / Math.PI] as const;
}

function moonTerrainHeight(east: number, north: number) {
  const radius = Math.hypot(east, north);
  const curvature = -(radius * radius) / (2 * MOON_RADIUS_M);
  const broadRelief =
    5.2 * Math.sin(east * 0.0017 + 0.4) * Math.cos(north * 0.0013 - 0.7) +
    2.1 * Math.sin((east + north) * 0.0061) +
    1.1 * Math.cos((east - north) * 0.017);
  const craters = [
    [-160, 220, 38, 5],
    [280, -90, 62, 8],
    [-720, -430, 170, 20],
    [1040, 680, 260, 26],
  ].reduce((height, [cx, cz, craterRadius, depth]) => {
    const d = Math.hypot(east - cx, north - cz);
    const bowl = -depth * Math.exp(-((d / craterRadius) ** 2) * 2.4);
    const rim = depth * 0.24 * Math.exp(-(((d - craterRadius * 0.88) / (craterRadius * 0.14)) ** 2));
    return height + bowl + rim;
  }, 0);
  return curvature + broadRelief + craters;
}

function createLocalTerrainGeometry(siteLatDeg: number, siteLonDeg: number) {
  const geometry = new PlaneGeometry(GROUND_SIZE_M, GROUND_SIZE_M, GROUND_SEGMENTS, GROUND_SEGMENTS);
  const positions = geometry.attributes.position;
  const uv = new Float32Array(positions.count * 2);
  const uv2 = new Float32Array(positions.count * 2);
  const centerHeight = moonTerrainHeight(0, 0);
  for (let i = 0; i < positions.count; i += 1) {
    const east = positions.getX(i);
    const north = positions.getY(i);
    const height = moonTerrainHeight(east, north) - centerHeight;
    // PlaneGeometry's local Z becomes world up after the rotation below.
    positions.setZ(i, height);
    const [lat, lon] = destination(siteLatDeg, siteLonDeg, east, north);
    const u = ((lon + 180) / 360 + 1) % 1;
    const v = Math.max(0, Math.min(1, (lat + 90) / 180));
    uv[i * 2] = u;
    uv[i * 2 + 1] = v;
    uv2[i * 2] = east / 96;
    uv2[i * 2 + 1] = north / 96;
  }
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.setAttribute("uv2", new Float32BufferAttribute(uv2, 2));
  positions.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

function createRegolithNormalTexture() {
  if (typeof document === "undefined") return null;
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const heights = new Float32Array(size * size);
  let seed = 0x51a7;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  const craters = Array.from({ length: 48 }, () => [random() * size, random() * size, 1.5 + random() * 8]);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let h = (random() - 0.5) * 0.42 + Math.sin(x * 0.12 + Math.sin(y * 0.04)) * 0.08;
      for (const [cx, cy, r] of craters) {
        const dx = Math.min(Math.abs(x - cx), size - Math.abs(x - cx));
        const dy = Math.min(Math.abs(y - cy), size - Math.abs(y - cy));
        const d = Math.hypot(dx, dy);
        h -= 0.38 * Math.exp(-((d / r) ** 2) * 2);
        h += 0.16 * Math.exp(-(((d - r * 0.9) / Math.max(0.7, r * 0.16)) ** 2));
      }
      heights[y * size + x] = h;
    }
  }
  const image = context.createImageData(size, size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = y * size + x;
      const left = heights[y * size + ((x + size - 1) % size)];
      const right = heights[y * size + ((x + 1) % size)];
      const up = heights[((y + size - 1) % size) * size + x];
      const down = heights[((y + 1) % size) * size + x];
      const nx = (left - right) * 1.35;
      const ny = (up - down) * 1.35;
      const nz = 1;
      const length = Math.hypot(nx, ny, nz);
      const index = at * 4;
      image.data[index] = ((nx / length) * 0.5 + 0.5) * 255;
      image.data[index + 1] = ((ny / length) * 0.5 + 0.5) * 255;
      image.data[index + 2] = ((nz / length) * 0.5 + 0.5) * 255;
      image.data[index + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  const texture = new CanvasTexture(canvas);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.colorSpace = NoColorSpace;
  return texture;
}

function LunarGround({ siteLatDeg, siteLonDeg }: { siteLatDeg: number; siteLonDeg: number }) {
  const [moonColor, moonElevation] = useTexture([
    "/textures/moon-color-4k.webp",
    "/textures/moon-elevation-16.png",
  ]);
  const geometry = useMemo(() => createLocalTerrainGeometry(siteLatDeg, siteLonDeg), [siteLatDeg, siteLonDeg]);
  const regolith = useMemo(createRegolithNormalTexture, []);
  moonColor.colorSpace = SRGBColorSpace;
  moonElevation.colorSpace = NoColorSpace;
  if (regolith) {
    regolith.channel = 1;
    regolith.repeat.set(1, 1);
  }

  return (
    <mesh geometry={geometry} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
      <meshStandardMaterial
        map={moonColor}
        bumpMap={moonElevation}
        bumpScale={4}
        normalMap={regolith ?? undefined}
        normalScale={new Vector2(0.52, 0.52)}
        roughness={1}
        metalness={0}
      />
    </mesh>
  );
}

function EarthAtHorizon({ position }: { position: Vec3 }) {
  // Equirectangular NASA Blue Marble composite with observed cloud cover.
  const earthTexture = useTexture("/textures/earth-clouds-nasa.jpg");
  earthTexture.colorSpace = SRGBColorSpace;
  const radius = SKY_M * 0.0166;
  return (
    <group position={position}>
      <mesh>
        <sphereGeometry args={[radius, 64, 48]} />
        <meshStandardMaterial map={earthTexture} roughness={1} metalness={0} />
      </mesh>
      <mesh scale={1.045}>
        <sphereGeometry args={[radius, 64, 48]} />
        <shaderMaterial
          transparent
          side={BackSide}
          depthWrite={false}
          vertexShader={`
            varying vec3 vNormal;
            varying vec3 vView;
            void main() {
              vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
              vNormal = normalize(normalMatrix * normal);
              vView = normalize(-mvPosition.xyz);
              gl_Position = projectionMatrix * mvPosition;
            }
          `}
          fragmentShader={`
            varying vec3 vNormal;
            varying vec3 vView;
            void main() {
              float rim = pow(1.0 - max(dot(normalize(vNormal), normalize(vView)), 0.0), 3.2);
              gl_FragColor = vec4(0.18, 0.52, 1.0, rim * 0.48);
            }
          `}
        />
      </mesh>
    </group>
  );
}

export function SurfaceWorld({ sample, siteLatDeg = 0, siteLonDeg = 0 }: SurfaceWorldProps) {
  const sun = sample ? skyPoint(sample.sun.azDeg, sample.sun.elDeg) : [SKY_M * 0.6, SKY_M * 0.45, -SKY_M * 0.66] as Vec3;
  const earth = sample ? skyPoint(sample.earth.azDeg, sample.earth.elDeg) : [-SKY_M * 0.2, SKY_M * 0.45, -SKY_M * 0.87] as Vec3;
  const sunRadius = SKY_M * 0.00465;

  return (
    <>
      <color attach="background" args={["#010207"]} />
      <ambientLight intensity={0.42} />
      <hemisphereLight args={["#a5b7d9", "#4b4031", 0.32]} />
      <directionalLight position={sun} intensity={3.8} color="#fff4d8" />
      <LunarGround siteLatDeg={siteLatDeg} siteLonDeg={siteLonDeg} />
      <mesh position={sun}>
        <sphereGeometry args={[sunRadius, 48, 32]} />
        <meshBasicMaterial color="#fff8e6" toneMapped={false} />
      </mesh>
      <mesh position={sun} scale={3.4}>
        <sphereGeometry args={[sunRadius, 32, 24]} />
        <meshBasicMaterial color="#ffc96a" transparent opacity={0.045} side={1} depthWrite={false} />
      </mesh>
      <EarthAtHorizon position={earth} />
    </>
  );
}
