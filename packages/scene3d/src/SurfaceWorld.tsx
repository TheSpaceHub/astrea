"use client";
/** Apollo 17 first-person surface scene. Metres; +Y up, +X east, -Z north. */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { useTexture } from "@react-three/drei";
import {
  BackSide, Color, Float32BufferAttribute, Group, IcosahedronGeometry, InstancedMesh,
  MeshStandardMaterial, Object3D, PlaneGeometry, SRGBColorSpace,
} from "three";
import { azElToEnu, enuToScene, type EphemerisSample, type Vec3 } from "@lunar/contracts";

export interface SurfaceWorldProps {
  sample: EphemerisSample | null;
  siteId?: string;
  siteLatDeg?: number;
  siteLonDeg?: number;
  apollo17Elevations?: Float32Array | null;
  apollo17OuterElevations?: Float32Array | null;
  terrainUrl?: string | null;
}

const SKY_M = 5000;
const MOON_RADIUS_M = 1_737_400;
const SITE_EXTENT_M = 4000;
const SITE_WIDTH = 802;
const SITE_HEIGHT = 801;
const OUTER_SIZE = 501;
const OUTER_EXTENT_M = 50000;

function skyPoint(azDeg: number, elDeg: number): Vec3 {
  const [east, north, up] = azElToEnu(azDeg, elDeg);
  return enuToScene([east * SKY_M, north * SKY_M, up * SKY_M]);
}

function surfaceGeometry(elevations: Float32Array | null, latDeg: number, lonDeg: number) {
  const isApollo = elevations?.length === SITE_WIDTH * SITE_HEIGHT;
  const width = isApollo ? SITE_EXTENT_M : 12000;
  const segmentsX = isApollo ? SITE_WIDTH - 1 : 240;
  const segmentsY = isApollo ? SITE_HEIGHT - 1 : 240;
  const geometry = new PlaneGeometry(width, isApollo ? SITE_EXTENT_M : width, segmentsX, segmentsY);
  const positions = geometry.attributes.position;
  const uv = new Float32Array(positions.count * 2);
  const centerHeight = isApollo ? elevations[Math.floor(SITE_HEIGHT / 2) * SITE_WIDTH + Math.floor(SITE_WIDTH / 2)] : 0;

  for (let i = 0; i < positions.count; i += 1) {
    const east = positions.getX(i);
    const north = positions.getY(i);
    let elevation = 0;
    if (isApollo) {
      const column = Math.max(0, Math.min(SITE_WIDTH - 1, Math.round((east + SITE_EXTENT_M / 2) / (SITE_EXTENT_M / (SITE_WIDTH - 1)))));
      const row = Math.max(0, Math.min(SITE_HEIGHT - 1, Math.round((SITE_EXTENT_M / 2 - north) / (SITE_EXTENT_M / (SITE_HEIGHT - 1)))));
      elevation = elevations[row * SITE_WIDTH + column] - centerHeight;
    } else {
      const distance = Math.hypot(east, north);
      elevation = -((distance * distance) / (2 * MOON_RADIUS_M))
        + 38 * Math.sin(east * 0.0014) * Math.cos(north * 0.0011)
        + 9 * Math.sin((east + north) * 0.004);
    }
    positions.setZ(i, elevation - ((east * east + north * north) / (2 * MOON_RADIUS_M)));

    const lat = latDeg + (north / MOON_RADIUS_M) * (180 / Math.PI);
    const lon = lonDeg + (east / (MOON_RADIUS_M * Math.max(0.1, Math.cos(latDeg * Math.PI / 180)))) * (180 / Math.PI);
    // Equirectangular LROC map: 180 W at column 0 and 90 N at row 0.
    if (isApollo) {
      uv[i * 2] = (east + SITE_EXTENT_M / 2) / SITE_EXTENT_M;
      uv[i * 2 + 1] = (north + SITE_EXTENT_M / 2) / SITE_EXTENT_M;
    } else {
      uv[i * 2] = ((lon + 180) / 360 + 1) % 1;
      uv[i * 2 + 1] = Math.max(0, Math.min(1, (lat + 90) / 180));
    }
  }
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  positions.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

function outerTerrainGeometry(elevations: Float32Array, siteLatDeg: number, siteLonDeg: number) {
  const segments = OUTER_SIZE - 1;
  const geometry = new PlaneGeometry(OUTER_EXTENT_M, OUTER_EXTENT_M, segments, segments);
  const positions = geometry.attributes.position;
  const uv = new Float32Array(positions.count * 2);
  const rowLength = OUTER_SIZE;
  for (let i = 0; i < positions.count; i += 1) {
    const east = positions.getX(i);
    const north = positions.getY(i);
    const row = Math.floor(i / OUTER_SIZE);
    const column = i % OUTER_SIZE;
    const height = elevations[row * OUTER_SIZE + column];
    positions.setZ(i, height - ((east * east + north * north) / (2 * MOON_RADIUS_M)));
    const lat = siteLatDeg + (north / MOON_RADIUS_M) * (180 / Math.PI);
    const lon = siteLonDeg + (east / (MOON_RADIUS_M * Math.cos(siteLatDeg * Math.PI / 180))) * (180 / Math.PI);
    uv[i * 2] = ((lon + 180) / 360 + 1) % 1;
    uv[i * 2 + 1] = Math.max(0, Math.min(1, (lat + 90) / 180));
  }
  const indices: number[] = [];
  for (let row = 0; row < segments; row += 1) {
    const north = OUTER_EXTENT_M / 2 - row * (OUTER_EXTENT_M / segments);
    const south = north - OUTER_EXTENT_M / segments;
    for (let column = 0; column < segments; column += 1) {
      const west = -OUTER_EXTENT_M / 2 + column * (OUTER_EXTENT_M / segments);
      const east = west + OUTER_EXTENT_M / segments;
      if (west >= -SITE_EXTENT_M / 2 && east <= SITE_EXTENT_M / 2 && south >= -SITE_EXTENT_M / 2 && north <= SITE_EXTENT_M / 2) continue;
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

function LunarGround({ siteLatDeg, siteLonDeg, elevations, outerElevations }: {
  siteLatDeg: number; siteLonDeg: number; elevations: Float32Array | null; outerElevations: Float32Array | null;
}) {
  const [globalTexture, localTexture] = useTexture([
    "/textures/apollo17/lroc-color-global-4k.jpg",
    "/textures/apollo17/apollo17-ortho-4km.jpg",
  ]);
  const geometry = useMemo(() => surfaceGeometry(elevations, siteLatDeg, siteLonDeg), [elevations, siteLatDeg, siteLonDeg]);
  const outerGeometry = useMemo(() => outerElevations?.length === OUTER_SIZE ** 2
    ? outerTerrainGeometry(outerElevations, siteLatDeg, siteLonDeg)
    : null, [outerElevations, siteLatDeg, siteLonDeg]);
  const isApollo = elevations?.length === SITE_WIDTH * SITE_HEIGHT;
  globalTexture.colorSpace = SRGBColorSpace;
  localTexture.colorSpace = SRGBColorSpace;
  const material = useMemo(() => new MeshStandardMaterial({
    map: isApollo ? localTexture : globalTexture, roughness: 1, metalness: 0,
  }), [globalTexture, isApollo, localTexture]);
  return (
    <>
      {outerGeometry && <mesh geometry={outerGeometry} rotation={[-Math.PI / 2, 0, 0]} receiveShadow castShadow>
        <meshStandardMaterial map={globalTexture} roughness={1} metalness={0} />
      </mesh>}
      <mesh geometry={geometry} rotation={[-Math.PI / 2, 0, 0]} receiveShadow castShadow>
        <primitive object={material} attach="material" />
      </mesh>
      <LunarRocks elevations={elevations} />
    </>
  );
}

function LunarRocks({ elevations }: { elevations: Float32Array | null }) {
  const rocks = useRef<InstancedMesh>(null);
  const geometry = useMemo(() => new IcosahedronGeometry(1, 1), []);
  const material = useMemo(() => new MeshStandardMaterial({ color: "#b9b4aa", roughness: 1, flatShading: true }), []);
  useEffect(() => {
    const mesh = rocks.current;
    if (!mesh || elevations?.length !== SITE_WIDTH * SITE_HEIGHT) return;
    const object = new Object3D();
    let seed = 170017;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < mesh.count; i += 1) {
      const angle = random() * Math.PI * 2;
      const distance = 24 + Math.sqrt(random()) * 1500;
      const east = Math.cos(angle) * distance;
      const north = Math.sin(angle) * distance;
      const column = Math.max(0, Math.min(SITE_WIDTH - 1, Math.round((east + SITE_EXTENT_M / 2) / (SITE_EXTENT_M / (SITE_WIDTH - 1)))));
      const row = Math.max(0, Math.min(SITE_HEIGHT - 1, Math.round((SITE_EXTENT_M / 2 - north) / (SITE_EXTENT_M / (SITE_HEIGHT - 1)))));
      const radius = 0.24 + random() ** 2.2 * 3.2;
      const vertical = radius * (0.55 + random() * 0.65);
      object.position.set(east, elevations[row * SITE_WIDTH + column] + vertical, -north);
      object.rotation.set(random() * 2.8, random() * Math.PI * 2, random() * 2.8);
      object.scale.set(radius * (0.7 + random() * 0.6), vertical, radius * (0.65 + random() * 0.7));
      object.updateMatrix();
      mesh.setMatrixAt(i, object.matrix);
      const shade = 0.72 + random() * 0.25;
      mesh.setColorAt(i, new Color(shade, shade * 0.98, shade * 0.94));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [elevations]);
  if (!elevations || elevations.length !== SITE_WIDTH * SITE_HEIGHT) return null;
  return <instancedMesh ref={rocks} args={[geometry, material, 360]} castShadow receiveShadow />;
}

function Earth({ position }: { position: Vec3 }) {
  const earth = useTexture("/textures/earth-clouds-nasa.jpg");
  earth.colorSpace = SRGBColorSpace;
  const group = useRef<Group>(null);
  useFrame(() => {
    if (!group.current) return;
    group.current.rotation.y = ((Date.now() / 86_400_000) * Math.PI * 2) % (Math.PI * 2);
  });
  return (
    <group ref={group} position={position}>
      <mesh>
        <sphereGeometry args={[SKY_M * 0.0166, 96, 64]} />
        <meshStandardMaterial map={earth} roughness={1} />
      </mesh>
      <mesh scale={1.035}>
        <sphereGeometry args={[SKY_M * 0.0166, 64, 48]} />
        <shaderMaterial
          side={BackSide} transparent depthWrite={false}
          vertexShader="varying vec3 n; varying vec3 v; void main(){ vec4 p=modelViewMatrix*vec4(position,1.0); n=normalize(normalMatrix*normal); v=normalize(-p.xyz); gl_Position=projectionMatrix*p; }"
          fragmentShader="varying vec3 n; varying vec3 v; void main(){ float r=pow(1.0-max(dot(normalize(n),normalize(v)),0.0),3.0); gl_FragColor=vec4(0.18,0.5,1.0,r*0.52); }"
        />
      </mesh>
    </group>
  );
}

export function SurfaceWorld({ sample, siteId = "apollo-17", siteLatDeg = 20.191, siteLonDeg = 30.772, apollo17Elevations = null, apollo17OuterElevations = null }: SurfaceWorldProps) {
  const sun = sample ? skyPoint(sample.sun.azDeg, sample.sun.elDeg) : [SKY_M * 0.45, SKY_M * 0.4, -SKY_M * 0.8] as Vec3;
  const earth = sample ? skyPoint(sample.earth.azDeg, sample.earth.elDeg) : [-SKY_M * 0.3, SKY_M * 0.38, -SKY_M * 0.86] as Vec3;
  const sunRadius = SKY_M * 0.00465;
  return (
    <>
      <color attach="background" args={["#02030a"]} />
      <ambientLight intensity={0.2} />
      <hemisphereLight args={["#a7bce3", "#201a16", 0.2]} />
      <directionalLight position={sun} intensity={4.5} color="#fff3d6" castShadow
        shadow-mapSize-width={2048} shadow-mapSize-height={2048}
        shadow-camera-left={-2200} shadow-camera-right={2200}
        shadow-camera-top={2200} shadow-camera-bottom={-2200}
        shadow-camera-near={0.1} shadow-camera-far={12000} shadow-bias={-0.00008} />
      <LunarGround siteLatDeg={siteLatDeg} siteLonDeg={siteLonDeg} elevations={siteId === "apollo-17" ? apollo17Elevations : null} outerElevations={siteId === "apollo-17" ? apollo17OuterElevations : null} />
      <mesh position={sun}>
        <sphereGeometry args={[sunRadius, 48, 32]} />
        <meshBasicMaterial color="#fff9ed" toneMapped={false} />
      </mesh>
      <mesh position={sun} scale={3.6}>
        <sphereGeometry args={[sunRadius, 32, 24]} />
        <meshBasicMaterial color="#ffc46b" transparent opacity={0.05} depthWrite={false} />
      </mesh>
      <Earth position={earth} />
    </>
  );
}
