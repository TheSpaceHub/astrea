"use client";
/** First-person lunar surface scene. Scene units are metres; +Y is up and -Z is north. */
import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { useTexture } from "@react-three/drei";
import {
  BackSide, Float32BufferAttribute, Group, MeshStandardMaterial, NoColorSpace, PlaneGeometry, SRGBColorSpace, Vector2,
} from "three";
import { azElToEnu, enuToScene, type EphemerisSample, type Vec3 } from "@lunar/contracts";

export interface SurfaceWorldProps {
  /** Sun and Earth directions for the instant being shown. */
  sample: EphemerisSample | null;
  /** Center the terrain texture on the selected lunar landing site. */
  siteLatDeg?: number;
  siteLonDeg?: number;
  siteId?: string;
  /** Optional 801x801 float32 crop of the Site 04 surface DEM. */
  site04Elevations?: Float32Array | null;
  /** Optional 241x241 50 m/pixel Site 04 DEM for the outer horizon. */
  site04OuterElevations?: Float32Array | null;
  /** Base URL of W4 terrain tiles. */
  terrainUrl?: string | null;
}

const SKY_M = 5000;
const MOON_RADIUS_M = 1_737_400;
const GROUND_SIZE_M = 12_000;
const GROUND_SEGMENTS = 256;
const SITE04_GRID_SIZE = 801;
const SITE04_EXTENT_M = 4000;
const SITE04_OUTER_GRID_SIZE = 241;
const SITE04_OUTER_EXTENT_M = 12000;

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

function createSite04TerrainGeometry(elevations: Float32Array, siteLatDeg: number, siteLonDeg: number) {
  const geometry = new PlaneGeometry(SITE04_EXTENT_M, SITE04_EXTENT_M, SITE04_GRID_SIZE - 1, SITE04_GRID_SIZE - 1);
  const positions = geometry.attributes.position;
  const uv = new Float32Array(positions.count * 2);
  const lonRotation = (siteLonDeg * Math.PI) / 180;
  const curvatureFactor = 1 / (2 * MOON_RADIUS_M);
  const cosLon = Math.cos(lonRotation);
  const sinLon = Math.sin(lonRotation);
  for (let i = 0; i < positions.count; i += 1) {
    const projectedX = positions.getX(i);
    const projectedY = positions.getY(i);
    const east = projectedX * cosLon - projectedY * sinLon;
    const north = projectedX * sinLon + projectedY * cosLon;
    const row = Math.floor(i / SITE04_GRID_SIZE);
    const column = i % SITE04_GRID_SIZE;
    const terrainHeight = elevations[row * SITE04_GRID_SIZE + column];
    positions.setX(i, east);
    positions.setY(i, north);
    positions.setZ(i, terrainHeight - (east * east + north * north) * curvatureFactor);
    const [lat, lon] = destination(siteLatDeg, siteLonDeg, east, north);
    const u = ((lon + 180) / 360 + 1) % 1;
    const v = Math.max(0, Math.min(1, (lat + 90) / 180));
    uv[i * 2] = u;
    uv[i * 2 + 1] = v;
  }
  // The source DEM is south-polar stereographic; the transform above rotates
  // its projected axes back into local east/north at the patch center.
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  positions.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

function createSite04OuterGeometry(elevations: Float32Array, siteLatDeg: number, siteLonDeg: number) {
  const segments = SITE04_OUTER_GRID_SIZE - 1;
  const geometry = new PlaneGeometry(SITE04_OUTER_EXTENT_M, SITE04_OUTER_EXTENT_M, segments, segments);
  const positions = geometry.attributes.position;
  const uv = new Float32Array(positions.count * 2);
  const lonRotation = (siteLonDeg * Math.PI) / 180;
  const curvatureFactor = 1 / (2 * MOON_RADIUS_M);
  const cosLon = Math.cos(lonRotation);
  const sinLon = Math.sin(lonRotation);

  for (let i = 0; i < positions.count; i += 1) {
    const projectedX = positions.getX(i);
    const projectedY = positions.getY(i);
    const east = projectedX * cosLon - projectedY * sinLon;
    const north = projectedX * sinLon + projectedY * cosLon;
    const row = Math.floor(i / SITE04_OUTER_GRID_SIZE);
    const column = i % SITE04_OUTER_GRID_SIZE;
    const terrainHeight = elevations[row * SITE04_OUTER_GRID_SIZE + column];
    positions.setX(i, east);
    positions.setY(i, north);
    positions.setZ(i, terrainHeight - (east * east + north * north) * curvatureFactor);
    const [lat, lon] = destination(siteLatDeg, siteLonDeg, east, north);
    uv[i * 2] = ((lon + 180) / 360 + 1) % 1;
    uv[i * 2 + 1] = Math.max(0, Math.min(1, (lat + 90) / 180));
  }

  // Leave a square opening for the 5 m/pixel near-field mesh. Its edges align
  // with this grid, so both surfaces meet without a visible overlap.
  const indices: number[] = [];
  const rowLength = SITE04_OUTER_GRID_SIZE;
  for (let row = 0; row < segments; row += 1) {
    const y0 = SITE04_OUTER_EXTENT_M / 2 - row * (SITE04_OUTER_EXTENT_M / segments);
    const y1 = y0 - SITE04_OUTER_EXTENT_M / segments;
    for (let column = 0; column < segments; column += 1) {
      const x0 = -SITE04_OUTER_EXTENT_M / 2 + column * (SITE04_OUTER_EXTENT_M / segments);
      const x1 = x0 + SITE04_OUTER_EXTENT_M / segments;
      if (x0 >= -SITE04_EXTENT_M / 2 && x1 <= SITE04_EXTENT_M / 2 && y1 >= -SITE04_EXTENT_M / 2 && y0 <= SITE04_EXTENT_M / 2) continue;
      const a = row * rowLength + column;
      const b = (row + 1) * rowLength + column;
      const c = b + 1;
      const d = a + 1;
      indices.push(a, b, d, b, c, d);
    }
  }
  geometry.setIndex(indices);
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  positions.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

function LunarGround({ siteLatDeg, siteLonDeg, siteId, site04Elevations, site04OuterElevations }: {
  siteLatDeg: number;
  siteLonDeg: number;
  siteId: string;
  site04Elevations: Float32Array | null;
  site04OuterElevations: Float32Array | null;
}) {
  const [moonColor, moonHeight, moonNormal] = useTexture([
    "/textures/moon-site04/albedo-8k.jpg",
    "/textures/moon-site04/height-8k.jpg",
    "/textures/moon-site04/normal-4k.jpg",
  ]);
  const geometry = useMemo(() => {
    if (siteId === "esqueleton-point" && site04Elevations?.length === SITE04_GRID_SIZE ** 2) {
      return createSite04TerrainGeometry(site04Elevations, siteLatDeg, siteLonDeg);
    }
    return createLocalTerrainGeometry(siteLatDeg, siteLonDeg);
  }, [site04Elevations, siteId, siteLatDeg, siteLonDeg]);
  const outerGeometry = useMemo(() => {
    if (siteId !== "esqueleton-point" || site04OuterElevations?.length !== SITE04_OUTER_GRID_SIZE ** 2) return null;
    return createSite04OuterGeometry(site04OuterElevations, siteLatDeg, siteLonDeg);
  }, [site04OuterElevations, siteId, siteLatDeg, siteLonDeg]);
  moonColor.colorSpace = SRGBColorSpace;
  moonHeight.colorSpace = NoColorSpace;
  moonNormal.colorSpace = NoColorSpace;

  const material = useMemo(() => {
    const result = new MeshStandardMaterial({
      map: moonColor,
      bumpMap: moonHeight,
      bumpScale: 2.5,
      normalMap: moonNormal,
      normalScale: new Vector2(0.32, 0.32),
      roughness: 1,
      metalness: 0,
    });
    result.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vLunarPosition;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLunarPosition = position;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>
          varying vec3 vLunarPosition;
          float lunarHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float lunarNoise(vec2 p) {
            vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(lunarHash(i), lunarHash(i + vec2(1.0, 0.0)), f.x), mix(lunarHash(i + vec2(0.0, 1.0)), lunarHash(i + vec2(1.0, 1.0)), f.x), f.y);
          }
        `)
        .replace("#include <map_fragment>", `#include <map_fragment>
          float regolith = lunarNoise(vLunarPosition.xy * 0.055) * 0.52
            + lunarNoise(vLunarPosition.xy * 0.23) * 0.28
            + lunarNoise(vLunarPosition.xy * 1.1) * 0.20;
          float fineGrain = lunarNoise(vLunarPosition.xy * 4.6);
          float lunarDetail = 0.74 + regolith * 0.38 + (fineGrain - 0.5) * 0.13;
          diffuseColor.rgb *= vec3(lunarDetail * 1.015, lunarDetail, lunarDetail * 0.975);
        `);
    };
    result.customProgramCacheKey = () => "site04-regolith-detail-v1";
    return result;
  }, [moonColor, moonHeight, moonNormal]);

  return (
    <>
      {outerGeometry && <mesh geometry={outerGeometry} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <meshStandardMaterial map={moonColor} bumpMap={moonHeight} bumpScale={1.4} roughness={1} metalness={0} />
      </mesh>}
      <mesh geometry={geometry} rotation={[-Math.PI / 2, 0, 0]} receiveShadow material={material} />
    </>
  );
}

function EarthAtHorizon({ position }: { position: Vec3 }) {
  // Equirectangular NASA Blue Marble composite with observed cloud cover.
  const earthTexture = useTexture("/textures/earth-clouds-nasa.jpg");
  earthTexture.colorSpace = SRGBColorSpace;
  const radius = SKY_M * 0.0166;
  const earthGroup = useRef<Group>(null);
  useFrame(() => {
    if (!earthGroup.current) return;
    const epochDays = (Date.now() - Date.UTC(2000, 0, 1, 12)) / 86_400_000;
    earthGroup.current.rotation.y = (epochDays * Math.PI * 2) % (Math.PI * 2);
  });
  return (
    <group ref={earthGroup} position={position}>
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

export function SurfaceWorld({ sample, siteLatDeg = 0, siteLonDeg = 0, siteId = "", site04Elevations = null, site04OuterElevations = null }: SurfaceWorldProps) {
  const sun = sample ? skyPoint(sample.sun.azDeg, sample.sun.elDeg) : [SKY_M * 0.6, SKY_M * 0.45, -SKY_M * 0.66] as Vec3;
  const earth = sample ? skyPoint(sample.earth.azDeg, sample.earth.elDeg) : [-SKY_M * 0.2, SKY_M * 0.45, -SKY_M * 0.87] as Vec3;
  const sunRadius = SKY_M * 0.00465;

  return (
    <>
      <color attach="background" args={["#010207"]} />
      <ambientLight intensity={0.42} />
      <hemisphereLight args={["#a5b7d9", "#4b4031", 0.32]} />
      <directionalLight position={sun} intensity={3.8} color="#fff4d8" />
      <LunarGround siteLatDeg={siteLatDeg} siteLonDeg={siteLonDeg} siteId={siteId} site04Elevations={site04Elevations} site04OuterElevations={site04OuterElevations} />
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
