"use client";
/**
 * First-person lunar surface scene. Metres; +Y up, +X east, -Z north.
 *
 * Terrain comes in as height tiles (`SiteTerrain`) that the web app builds from the repo's
 * own DEMs: the LROC NAC DTM at Apollo 17, the Site 04 DTM at Esqueleton Point, and the
 * global LOLA raster everywhere else. Sun and Earth sit where the ephemeris samples say.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useFrame } from "@react-three/fiber";
import { Html, Line, useTexture } from "@react-three/drei";
import {
  AdditiveBlending, BackSide, BufferGeometry, Color, Float32BufferAttribute, Group, IcosahedronGeometry,
  InstancedMesh, MeshStandardMaterial, NormalBlending, Object3D, PlaneGeometry, RepeatWrapping, SRGBColorSpace,
  ShaderMaterial, type Texture,
} from "three";
import { azElToEnu, enuToScene, type EphemerisSample, type Vec3 } from "@lunar/contracts";
import { GalaxySkybox } from "./GalaxySkybox";

/** Heights in metres relative to the site centre. Row 0 = north edge, column 0 = west edge. */
export interface TerrainTile {
  heights: Float32Array;
  width: number;
  height: number;
  extentM: number;
}

export interface SiteTerrain {
  /** Foreground tile centred on the site. */
  near: TerrainTile;
  /** Optional rings around it (a hole is cut where the inner tile already covers the ground). */
  mid?: TerrainTile | null;
  far?: TerrainTile | null;
  /** Orthophoto covering exactly the near tile, north up. Otherwise the global LROC map is used. */
  nearColorUrl?: string | null;
  /** Instanced boulders on the near tile (only used where the source package had them). */
  rocks?: boolean;
  /** Human-readable source, shown in the UI. */
  label?: string;
}

export interface SurfaceWorldProps {
  sample: EphemerisSample | null;
  /** All samples of the window, used to draw the Sun's and Earth's paths across the sky. */
  samples?: EphemerisSample[] | null;
  siteId?: string;
  siteLatDeg?: number;
  siteLonDeg?: number;
  terrain?: SiteTerrain | null;
  /** Triangulated survey mesh drawn over the ground. */
  surveyMesh?: boolean;
  /** Horizon ring, body paths, projection lines and labels. */
  skyGuides?: boolean;
  /** Legacy Apollo 17 inputs, still accepted. */
  apollo17Elevations?: Float32Array | null;
  apollo17OuterElevations?: Float32Array | null;
  terrainUrl?: string | null;
}

/** Sky bodies sit just inside the Starfield sphere (15 km) and outside most visible terrain. */
const SKY_M = 14000;
const GUIDE_M = SKY_M * 0.97;
const MOON_RADIUS_M = 1_737_400;
const GLOBAL_COLOR = "/textures/apollo17/lroc-color-global-4k.jpg";
const DEG = Math.PI / 180;

function skyPoint(azDeg: number, elDeg: number, radius = SKY_M): Vec3 {
  const [east, north, up] = azElToEnu(azDeg, elDeg);
  return enuToScene([east * radius, north * radius, up * radius]);
}

const wrap180 = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

/** Local east/north offset (m) on the tangent plane -> selenographic lat and lon relative to the site. */
function offsetLatLon(latDeg: number, lonDeg: number, east: number, north: number): [number, number] {
  const la = latDeg * DEG, lo = lonDeg * DEG;
  const cl = Math.cos(la), sl = Math.sin(la), co = Math.cos(lo), so = Math.sin(lo);
  const x = MOON_RADIUS_M * cl * co - east * so - north * sl * co;
  const y = MOON_RADIUS_M * cl * so + east * co - north * sl * so;
  const z = MOON_RADIUS_M * sl + north * cl;
  const lat = Math.atan2(z, Math.hypot(x, y)) / DEG;
  const lonRel = wrap180(Math.atan2(y, x) / DEG - lonDeg);
  return [lat, lonRel];
}

/** One height tile -> curved mesh in the XY plane (rotated onto the ground by the caller). */
function tileGeometry(tile: TerrainTile, latDeg: number, lonDeg: number, holeM: number, localUv: boolean) {
  const { width: w, height: h, extentM, heights } = tile;
  const geometry = new PlaneGeometry(extentM, extentM, w - 1, h - 1);
  const positions = geometry.attributes.position;
  const uv = new Float32Array(positions.count * 2);
  for (let i = 0; i < positions.count; i += 1) {
    const row = Math.floor(i / w);
    const column = i % w;
    const east = positions.getX(i);
    const north = positions.getY(i);
    const drop = (east * east + north * north) / (2 * MOON_RADIUS_M);
    positions.setZ(i, (heights[row * w + column] ?? 0) - drop);
    if (localUv) {
      uv[i * 2] = column / (w - 1);
      uv[i * 2 + 1] = 1 - row / (h - 1);
    } else {
      // Equirectangular LROC map: 180 W at u = 0, 90 N at v = 1. Longitude stays continuous
      // around the site (RepeatWrapping), so polar tiles do not tear at the antimeridian.
      const [lat, lonRel] = offsetLatLon(latDeg, lonDeg, east, north);
      uv[i * 2] = (lonDeg + lonRel + 180) / 360;
      uv[i * 2 + 1] = (lat + 90) / 180;
    }
  }
  if (holeM > 0) {
    const half = holeM / 2;
    const step = extentM / (w - 1);
    const indices: number[] = [];
    for (let row = 0; row < h - 1; row += 1) {
      const top = extentM / 2 - row * step;
      const bottom = top - step;
      for (let column = 0; column < w - 1; column += 1) {
        const left = -extentM / 2 + column * step;
        const right = left + step;
        if (left >= -half && right <= half && bottom >= -half && top <= half) continue;
        const a = row * w + column;
        const b = (row + 1) * w + column;
        indices.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    geometry.setIndex(indices);
  }
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  positions.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

/* ---------- survey mesh: a triangulated grid draped on the ground in the fragment shader ---------- */

const SURVEY_GLSL = /* glsl */ `
varying vec3 vSurveyWorld;
uniform float uSurveyOpacity;
float surveyLines(vec2 p, float cell) {
  vec2 q = p / cell;
  vec3 c = vec3(q.x, q.y, q.x - q.y);
  vec3 f = abs(fract(c - 0.5) - 0.5);
  vec3 w = max(fwidth(c), vec3(1e-4));
  vec3 l = 1.0 - smoothstep(w * 0.2, w * 1.0, f);
  vec3 dense = 1.0 - smoothstep(0.12, 0.38, w);
  l *= dense;
  return max(max(l.x, l.y), l.z * 0.85);
}
`;

function withSurveyMesh(material: MeshStandardMaterial, opacity: { value: number }) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSurveyOpacity = opacity;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vSurveyWorld;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvSurveyWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${SURVEY_GLSL}`)
      .replace(
        "#include <opaque_fragment>",
        `#include <opaque_fragment>
        if (uSurveyOpacity > 0.0) {
          float d = distance(vSurveyWorld, cameraPosition);
          float fine = surveyLines(vSurveyWorld.xz, 10.0) * (1.0 - smoothstep(120.0, 420.0, d));
          float mid = surveyLines(vSurveyWorld.xz, 50.0) * (1.0 - smoothstep(1800.0, 4200.0, d));
          float coarse = surveyLines(vSurveyWorld.xz, 250.0) * (1.0 - smoothstep(9000.0, 16000.0, d));
          float a = max(max(fine * 0.13, mid * 0.11), coarse * 0.085) * uSurveyOpacity;
          gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.72, 0.75, 0.8), a);
        }`,
      );
  };
  material.customProgramCacheKey = () => "lunar-survey-mesh";
  return material;
}

function prepareGlobal(texture: Texture) {
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
}

function GroundTile({ tile, latDeg, lonDeg, holeM, map, localUv, survey, castShadow }: {
  tile: TerrainTile; latDeg: number; lonDeg: number; holeM: number; map: Texture; localUv: boolean;
  survey: { value: number }; castShadow: boolean;
}) {
  const geometry = useMemo(() => tileGeometry(tile, latDeg, lonDeg, holeM, localUv), [tile, latDeg, lonDeg, holeM, localUv]);
  const material = useMemo(
    () => withSurveyMesh(new MeshStandardMaterial({ map, roughness: 1, metalness: 0, color: new Color(0.86, 0.86, 0.86) }), survey),
    [map, survey],
  );
  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);
  return (
    <mesh geometry={geometry} material={material} rotation={[-Math.PI / 2, 0, 0]} receiveShadow castShadow={castShadow} />
  );
}

function LunarGround({ terrain, latDeg, lonDeg, surveyMesh }: { terrain: SiteTerrain; latDeg: number; lonDeg: number; surveyMesh: boolean }) {
  const globalMap = useTexture(GLOBAL_COLOR);
  prepareGlobal(globalMap);
  const survey = useMemo(() => ({ value: 1 }), []);
  survey.value = surveyMesh ? 1 : 0;
  const { near, mid, far } = terrain;
  return (
    <>
      {terrain.nearColorUrl ? (
        <LocalColorTile tile={near} url={terrain.nearColorUrl} latDeg={latDeg} lonDeg={lonDeg} survey={survey} />
      ) : (
        <GroundTile tile={near} latDeg={latDeg} lonDeg={lonDeg} holeM={0} map={globalMap} localUv={false} survey={survey} castShadow />
      )}
      {mid && <GroundTile tile={mid} latDeg={latDeg} lonDeg={lonDeg} holeM={near.extentM} map={globalMap} localUv={false} survey={survey} castShadow />}
      {far && <GroundTile tile={far} latDeg={latDeg} lonDeg={lonDeg} holeM={(mid ?? near).extentM} map={globalMap} localUv={false} survey={survey} castShadow={false} />}
      {terrain.rocks && <LunarRocks tile={near} />}
    </>
  );
}

function LocalColorTile({ tile, url, latDeg, lonDeg, survey }: { tile: TerrainTile; url: string; latDeg: number; lonDeg: number; survey: { value: number } }) {
  const map = useTexture(url);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  return <GroundTile tile={tile} latDeg={latDeg} lonDeg={lonDeg} holeM={0} map={map} localUv survey={survey} castShadow />;
}

function LunarRocks({ tile }: { tile: TerrainTile }) {
  const rocks = useRef<InstancedMesh>(null);
  const geometry = useMemo(() => new IcosahedronGeometry(1, 1), []);
  const material = useMemo(() => new MeshStandardMaterial({ color: "#b9b4aa", roughness: 1, flatShading: true }), []);
  useEffect(() => {
    const mesh = rocks.current;
    if (!mesh) return;
    const { width: w, height: h, extentM, heights } = tile;
    const object = new Object3D();
    let seed = 170017;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < mesh.count; i += 1) {
      const angle = random() * Math.PI * 2;
      const distance = 24 + Math.sqrt(random()) * 1500;
      const east = Math.cos(angle) * distance;
      const north = Math.sin(angle) * distance;
      const column = Math.max(0, Math.min(w - 1, Math.round((east + extentM / 2) / (extentM / (w - 1)))));
      const row = Math.max(0, Math.min(h - 1, Math.round((extentM / 2 - north) / (extentM / (h - 1)))));
      const radius = 0.24 + random() ** 2.2 * 3.2;
      const vertical = radius * (0.55 + random() * 0.65);
      const drop = (east * east + north * north) / (2 * MOON_RADIUS_M);
      object.position.set(east, heights[row * w + column] - drop + vertical * 0.4, -north);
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
  }, [tile]);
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

/* ---------- sky guides: horizon, paths, projection lines, labels ---------- */

const LABEL_STYLE: CSSProperties = {
  fontFamily: "'Helvetica Neue', Helvetica, Arial, sans-serif",
  fontVariantNumeric: "tabular-nums",
  fontSize: 11,
  letterSpacing: "0.08em",
  lineHeight: 1.25,
  whiteSpace: "nowrap",
  padding: "3px 7px",
  background: "rgba(14,15,18,0.62)",
  border: "1px solid rgba(255,255,255,0.18)",
  pointerEvents: "none",
  userSelect: "none",
  transform: "translate(14px, -50%)",
};

const fmtSigned = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}°`;

function unwrapAz(prev: number, next: number) {
  let d = next - prev;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return prev + d;
}

/** Densified polyline of a body's az/el over the samples nearest the current time. */
function bodyPath(samples: EphemerisSample[], index: number, key: "sun" | "earth", halfSpanMs: number): Vec3[] {
  if (samples.length < 2) return [];
  const t0 = Date.parse(samples[index].utc);
  const pts: Vec3[] = [];
  let prev: { az: number; el: number } | null = null;
  for (const s of samples) {
    const dt = Date.parse(s.utc) - t0;
    if (Math.abs(dt) > halfSpanMs) { prev = null; continue; }
    const cur: { az: number; el: number } = { az: prev ? unwrapAz(prev.az, s[key].azDeg) : s[key].azDeg, el: s[key].elDeg };
    if (prev) {
      for (let k = 1; k <= 4; k += 1) {
        const f = k / 4;
        pts.push(skyPoint(prev.az + (cur.az - prev.az) * f, prev.el + (cur.el - prev.el) * f, GUIDE_M));
      }
    } else {
      pts.push(skyPoint(cur.az, cur.el, GUIDE_M));
    }
    prev = cur;
  }
  return pts;
}

function ProjectionLine({ azDeg, elDeg, color }: { azDeg: number; elDeg: number; color: string }) {
  const points = useMemo(() => {
    const out: Vec3[] = [];
    const steps = 24;
    for (let k = 0; k <= steps; k += 1) out.push(skyPoint(azDeg, elDeg * (1 - k / steps), GUIDE_M));
    return out;
  }, [azDeg, elDeg]);
  if (Math.abs(elDeg) < 0.05) return null;
  return (
    <Line points={points} color={color} lineWidth={1.2} dashed dashSize={SKY_M * 0.012} gapSize={SKY_M * 0.008}
      transparent opacity={0.75} depthWrite={false} />
  );
}

function BodyLabel({ name, azDeg, elDeg, color, visible }: { name: string; azDeg: number; elDeg: number; color: string; visible: boolean }) {
  const position = skyPoint(azDeg, Math.max(elDeg, 0.6), GUIDE_M);
  return (
    <Html position={position} zIndexRange={[20, 0]} style={{ pointerEvents: "none" }}>
      <div style={{ ...LABEL_STYLE, color, opacity: visible ? 1 : 0.62 }}>
        <div style={{ fontWeight: 700 }}>{name} {fmtSigned(elDeg)}</div>
        <div style={{ opacity: 0.75, fontSize: 10 }}>AZ {azDeg.toFixed(1)}°{visible ? "" : " · BELOW HORIZON"}</div>
      </div>
    </Html>
  );
}

function SkyGuides({ sample, samples }: { sample: EphemerisSample; samples: EphemerisSample[] }) {
  const index = Math.max(0, samples.findIndex((s) => s.utc === sample.utc));
  const halfSpan = 15 * 86_400_000;
  const horizon = useMemo(() => Array.from({ length: 181 }, (_, k) => skyPoint(k * 2, 0, GUIDE_M)), []);
  const sunPath = useMemo(() => bodyPath(samples, index, "sun", halfSpan), [samples, index, halfSpan]);
  const earthPath = useMemo(() => bodyPath(samples, index, "earth", halfSpan), [samples, index, halfSpan]);
  const cardinals: [string, number][] = [["N", 0], ["E", 90], ["S", 180], ["W", 270]];
  return (
    <group renderOrder={2}>
      <Line points={horizon} color="#d8dde6" lineWidth={1} transparent opacity={0.4} depthWrite={false} />
      {sunPath.length > 1 && <Line points={sunPath} color="#ffcf7a" lineWidth={1} transparent opacity={0.45} depthWrite={false} />}
      {earthPath.length > 1 && <Line points={earthPath} color="#8fc0ff" lineWidth={1} transparent opacity={0.5} depthWrite={false} />}
      <ProjectionLine azDeg={sample.sun.azDeg} elDeg={sample.sun.elDeg} color="#ffcf7a" />
      <ProjectionLine azDeg={sample.earth.azDeg} elDeg={sample.earth.elDeg} color="#8fc0ff" />
      {cardinals.map(([label, az]) => (
        <Html key={label} position={skyPoint(az, 0.35, GUIDE_M)} center zIndexRange={[10, 0]} style={{ pointerEvents: "none" }}>
          <div style={{ ...LABEL_STYLE, transform: "none", color: "#e4e7ee", padding: "1px 5px", fontWeight: 700 }}>{label}</div>
        </Html>
      ))}
      <BodyLabel name="SUN" azDeg={sample.sun.azDeg} elDeg={sample.sun.elDeg} color="#ffd88f" visible={sample.sun.visible} />
      <BodyLabel name="EARTH" azDeg={sample.earth.azDeg} elDeg={sample.earth.elDeg} color="#a9d0ff" visible={sample.earth.visible} />
    </group>
  );
}

/* ---------- touchdown dust: ballistic regolith in 1/6 g, no air drag ---------- */

const DUST_VERTEX = /* glsl */ `
attribute vec3 velocity;
attribute vec2 seed;
uniform float uTime;
uniform float uDuration;
uniform float uScale;
varying float vAlpha;
varying float vShade;
void main() {
  float t = uTime;
  vec3 p = position + velocity * t + vec3(0.0, -0.81, 0.0) * t * t;
  p.y = max(p.y, 0.04);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float life = clamp(t / uDuration, 0.0, 1.0);
  float size = mix(0.35, 1.6, seed.x) * (1.0 + t * (0.6 + seed.y));
  gl_PointSize = size * uScale / max(0.2, -mv.z);
  vAlpha = (1.0 - smoothstep(0.35 + seed.y * 0.3, 1.0, life)) * mix(0.10, 0.34, seed.y);
  vShade = mix(0.82, 1.04, seed.x);
  gl_Position = projectionMatrix * mv;
}`;

const DUST_FRAGMENT = /* glsl */ `
varying float vAlpha;
varying float vShade;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r = dot(c, c) * 4.0;
  float a = exp(-r * 2.6) * vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vec3(0.56, 0.54, 0.51) * vShade, a);
}`;

/** Grey regolith cloud kicked up at touchdown; fills the view and clears in `durationS`. */
export function TouchdownDust({ durationS = 3.2, count = 2600, onDone }: { durationS?: number; count?: number; onDone?: () => void }) {
  const [done, setDone] = useState(false);
  const start = useRef<number | null>(null);
  const geometry = useMemo(() => {
    let s = 9001;
    const random = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const position = new Float32Array(count * 3);
    const velocity = new Float32Array(count * 3);
    const seed = new Float32Array(count * 2);
    for (let i = 0; i < count; i += 1) {
      const a = random() * Math.PI * 2;
      const near = i < count * 0.35;
      const r = near ? 0.6 + random() * 3 : 2 + random() ** 0.7 * 14;
      position.set([Math.cos(a) * r, near ? 0.3 + random() * 2.4 : 0.1 + random() * 1.2, Math.sin(a) * r], i * 3);
      const speed = near ? 0.8 + random() * 4 : 3 + random() * 16;
      velocity.set([Math.cos(a) * speed, 0.2 + random() * (near ? 1.4 : 3.2), Math.sin(a) * speed], i * 3);
      seed.set([random(), random()], i * 2);
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(position, 3));
    g.setAttribute("velocity", new Float32BufferAttribute(velocity, 3));
    g.setAttribute("seed", new Float32BufferAttribute(seed, 2));
    return g;
  }, [count]);
  const material = useMemo(() => new ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uDuration: { value: durationS }, uScale: { value: 700 } },
    vertexShader: DUST_VERTEX,
    fragmentShader: DUST_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
  }), [durationS]);
  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);
  useFrame(({ clock, size, camera }) => {
    if (done) return;
    if (start.current === null) start.current = clock.elapsedTime;
    const t = clock.elapsedTime - start.current;
    material.uniforms.uTime.value = t;
    const fov = "fov" in camera ? (camera as { fov: number }).fov : 82;
    material.uniforms.uScale.value = size.height / (2 * Math.tan((fov * DEG) / 2));
    if (t > durationS + 0.2) { setDone(true); onDone?.(); }
  });
  if (done) return null;
  return <points geometry={geometry} material={material} frustumCulled={false} renderOrder={10} />;
}

/* ---------- legacy props -> SiteTerrain ---------- */

function legacyApollo(near: Float32Array | null | undefined, outer: Float32Array | null | undefined): SiteTerrain | null {
  if (!near || near.length !== 802 * 801) return null;
  const centre = near[400 * 802 + 401];
  const rel = new Float32Array(near.length);
  for (let i = 0; i < near.length; i += 1) rel[i] = near[i] - centre;
  return {
    near: { heights: rel, width: 802, height: 801, extentM: 4000 },
    mid: outer && outer.length === 501 * 501 ? { heights: outer, width: 501, height: 501, extentM: 50000 } : null,
    nearColorUrl: "/textures/apollo17/apollo17-ortho-4km.jpg",
    rocks: true,
  };
}

export function SurfaceWorld({
  sample, samples = null, siteLatDeg = 20.191, siteLonDeg = 30.772, terrain = null,
  surveyMesh = true, skyGuides = true, apollo17Elevations = null, apollo17OuterElevations = null,
}: SurfaceWorldProps) {
  const ground = useMemo(
    () => terrain ?? legacyApollo(apollo17Elevations, apollo17OuterElevations),
    [terrain, apollo17Elevations, apollo17OuterElevations],
  );
  const sun = sample ? skyPoint(sample.sun.azDeg, sample.sun.elDeg) : skyPoint(120, 25);
  const earth = sample ? skyPoint(sample.earth.azDeg, sample.earth.elDeg) : skyPoint(200, 30);
  const sunLight = sample ? skyPoint(sample.sun.azDeg, sample.sun.elDeg, 6000) : skyPoint(120, 25, 6000);
  const earthLight = sample ? skyPoint(sample.earth.azDeg, sample.earth.elDeg, 6000) : skyPoint(200, 30, 6000);
  // Upper solar limb (0.27°) still lights the peaks; below that the ground only gets earthshine.
  const sunUp = sample ? sample.sun.elDeg > -0.27 : true;
  const earthUp = sample ? sample.earth.elDeg > 0 : true;
  const sunRadius = SKY_M * 0.00465;
  return (
    <>
      <color attach="background" args={["#02030a"]} />
      {/* No atmosphere: almost no fill light, so shadows stay black and edges stay hard. */}
      <ambientLight intensity={0.012} />
      <hemisphereLight args={["#9fb6dc", "#000000", earthUp ? 0.05 : 0.012]} />
      <directionalLight position={sunLight} intensity={sunUp ? 3.1 : 0} color="#fff3df" castShadow={sunUp}
        shadow-mapSize-width={4096} shadow-mapSize-height={4096}
        shadow-camera-left={-2200} shadow-camera-right={2200}
        shadow-camera-top={2200} shadow-camera-bottom={-2200}
        shadow-camera-near={10} shadow-camera-far={14000}
        shadow-bias={-0.00015} shadow-normalBias={0.8} />
      <directionalLight position={earthLight} intensity={earthUp ? 0.07 : 0} color="#a9c4ff" />
      {ground && <LunarGround terrain={ground} latDeg={siteLatDeg} lonDeg={siteLonDeg} surveyMesh={surveyMesh} />}
      <mesh position={sun}>
        <sphereGeometry args={[sunRadius, 48, 32]} />
        <meshBasicMaterial color="#fff9ed" toneMapped={false} />
      </mesh>
      <mesh position={sun} scale={3.6}>
        <sphereGeometry args={[sunRadius, 32, 24]} />
        <meshBasicMaterial color="#ffc46b" transparent opacity={0.06} depthWrite={false} blending={AdditiveBlending} />
      </mesh>
      <Earth position={earth} />
      {skyGuides && sample && samples && samples.length > 0 && <SkyGuides sample={sample} samples={samples} />}
    </>
  );
}
