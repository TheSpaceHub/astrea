"use client";
/**
 * First-person lunar surface scene. Metres; +Y up, +X east, -Z north.
 *
 * Terrain comes in as height tiles (`SiteTerrain`) that the web app builds from the repo's
 * own DEMs: the LROC NAC DTM at Apollo 17, the Site 04 DTM at Esqueleton Point, and the
 * global LOLA raster everywhere else. Sun and Earth sit where the ephemeris samples say.
 */
import { memo, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useFrame } from "@react-three/fiber";
import { Html, Line, useTexture } from "@react-three/drei";
import {
  BackSide, BufferGeometry, ClampToEdgeWrapping, Color, DataTexture, Float32BufferAttribute, Group,
  InstancedMesh, LinearFilter, LinearMipmapLinearFilter, MeshBasicMaterial, MeshStandardMaterial,
  NoColorSpace, NormalBlending, Object3D, PlaneGeometry, RGBAFormat, RepeatWrapping, SRGBColorSpace,
  ShaderMaterial, SphereGeometry, UnsignedByteType, Vector2, type Texture,
} from "three";
import { azElToEnu, enuToScene, type EphemerisSample, type Vec3 } from "@lunar/contracts";
import { createSunSprite, SUN_CORE_FRACTION } from "./sunAppearance";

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
  /** Orthophoto covering exactly the near tile, north up. Otherwise midColorUrl / global LROC map is used. */
  nearColorUrl?: string | null;
  /** Orthophoto covering the mid tile (north up). Used for both near (central crop) and mid when set. */
  midColorUrl?: string | null;
  /** Instanced boulders on the near tile (only used where the source package had them). */
  rocks?: boolean;
  /** Precomputed horizon elevation map (16 azimuth sectors, quantized [-5..+45 deg] to uint8). */
  horizonMap?: { data: Uint8Array; size: number; extentM: number; sectors: number } | null;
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
  /** Earth contact route: path (lat/lon) from the site to the target, and the first-leg heading. */
  commsRoute?: { path: { latDeg: number; lonDeg: number }[]; headingDeg: number } | null;
}

/** Sky bodies sit inside the Starfield sphere (75 km) and outside all visible terrain (40–50 km). */
const SKY_M = 65000;
const GUIDE_M = SKY_M * 0.97;
const MOON_RADIUS_M = 1_737_400;
const GLOBAL_COLOR = "/moon/moon_color_8k.jpg";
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
function tileGeometry(tile: TerrainTile, latDeg: number, lonDeg: number, holeM: number, localUv: boolean, uvExtentM?: number) {
  const { width: w, height: h, extentM, heights } = tile;
  const geometry = new PlaneGeometry(extentM, extentM, w - 1, h - 1);
  const positions = geometry.attributes.position;
  const uv = new Float32Array(positions.count * 2);
  const span = uvExtentM ?? extentM;
  for (let i = 0; i < positions.count; i += 1) {
    const row = Math.floor(i / w);
    const column = i % w;
    const east = positions.getX(i);
    const north = positions.getY(i);
    const drop = (east * east + north * north) / (2 * MOON_RADIUS_M);
    positions.setZ(i, (heights[row * w + column] ?? 0) - drop);
    if (localUv) {
      uv[i * 2] = 0.5 + east / span;
      uv[i * 2 + 1] = 0.5 + north / span;
    } else {
      // Equirectangular LROC map: 180 W at u = 0, 90 N at v = 1. Longitude stays continuous
      // around the site (RepeatWrapping), so polar tiles do not tear at the antimeridian.
      const [lat, lonRel] = offsetLatLon(latDeg, lonDeg, east, north);
      uv[i * 2] = (lonDeg + lonRel + 180) / 360;
      uv[i * 2 + 1] = (lat + 90) / 180;
    }
  }
  if (holeM > 0) {
    const step = extentM / (w - 1);
    // Leave a 1-cell overlap with the inner tile so LOD boundaries never tear or show gaps.
    const half = Math.max(0, holeM / 2 - step * 1.25);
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
  // Screen-space distance to the line: gradient length, not fwidth, so lines stay ~1 px wide
  // even when the ground is seen at a grazing angle.
  vec3 gx = dFdx(c), gy = dFdy(c);
  vec3 g = max(sqrt(gx * gx + gy * gy), vec3(1e-5));
  vec3 px = f / g;
  vec3 l = 1.0 - smoothstep(0.15, 0.85, px);
  vec3 dense = 1.0 - smoothstep(0.08, 0.3, g);
  l *= dense;
  return max(max(l.x, l.y), l.z * 0.85);
}
`;

/* ---------- PBR lunar regolith textures (512x512 tileable albedo, normal, roughness) ---------- */

interface RegolithPbr {
  detailAlbedo: DataTexture;
  normalMap: DataTexture;
  roughnessMap: DataTexture;
}

let cachedPbr: RegolithPbr | null = null;

function tileHash(ix: number, iy: number, period: number, seed: number): number {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let h = (Math.imul(wx, 374761393) + Math.imul(wy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function tileNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = tileHash(ix, iy, period, seed);
  const b = tileHash(ix + 1, iy, period, seed);
  const c = tileHash(ix, iy + 1, period, seed);
  const d = tileHash(ix + 1, iy + 1, period, seed);
  return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy;
}

function getRegolithPbr(): RegolithPbr {
  if (cachedPbr) return cachedPbr;
  const N = 512;
  const height = new Float32Array(N * N);

  // 6-octave periodic fBm + fine mineral grit
  for (let y = 0; y < N; y += 1) {
    const v = y / N;
    for (let x = 0; x < N; x += 1) {
      const u = x / N;
      let sum = 0;
      let amp = 0.45;
      let period = 8;
      for (let oct = 0; oct < 7; oct += 1) {
        sum += amp * tileNoise(u, v, period, 101 + oct * 37);
        period *= 2;
        amp *= 0.56;
      }
      // Subtle clod/pebble micro-texture without single-pixel white-noise spikes
      const grit = tileNoise(u, v, 192, 991) * 0.06 + tileHash(x, y, N, 991) * 0.02;
      height[y * N + x] = sum + grit;
    }
  }

  // Stamp 260 tileable micro-impact pits (1.5..24 px) into the heightmap
  let seed = 424242;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (let c = 0; c < 260; c += 1) {
    const cx = rand() * N;
    const cy = rand() * N;
    const r = 1.5 + rand() ** 2.4 * 22;
    const depth = 0.05 + rand() * 0.12;
    const reach = Math.ceil(r * 1.7);
    for (let dy = -reach; dy <= reach; dy += 1) {
      const py = ((Math.floor(cy) + dy) % N + N) % N;
      for (let dx = -reach; dx <= reach; dx += 1) {
        const px = ((Math.floor(cx) + dx) % N + N) % N;
        const dist = Math.hypot(dx, dy) / r;
        if (dist > 1.7) continue;
        const delta = dist < 1
          ? -depth * (1 - dist * dist) + depth * 0.22 * dist ** 6
          : depth * 0.22 * Math.exp(-(((dist - 1) / 0.34) ** 2));
        height[py * N + px] += delta;
      }
    }
  }

  const albedoData = new Uint8Array(N * N * 4);
  const normalData = new Uint8Array(N * N * 4);
  const roughData = new Uint8Array(N * N * 4);
  const strength = 7.5;

  for (let y = 0; y < N; y += 1) {
    const ym = (y - 1 + N) % N;
    const yp = (y + 1) % N;
    for (let x = 0; x < N; x += 1) {
      const xm = (x - 1 + N) % N;
      const xp = (x + 1) % N;
      const h = height[y * N + x];
      const hx = height[y * N + xp] - height[y * N + xm];
      const hy = height[yp * N + x] - height[ym * N + x];

      // Tangent-space normal
      let nx = -hx * strength;
      let ny = -hy * strength;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen; ny *= invLen; nz *= invLen;

      const idx = (y * N + x) * 4;
      normalData[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      normalData[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalData[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      normalData[idx + 3] = 255;

      // Subtle mineral albedo variation around neutral ash-grey
      const aVal = Math.max(135, Math.min(250, Math.round(188 + (h - 0.55) * 95)));
      albedoData[idx] = aVal;
      albedoData[idx + 1] = aVal;
      albedoData[idx + 2] = Math.min(255, aVal + 2);
      albedoData[idx + 3] = 255;

      // Roughness 0.85..0.98
      const rVal = Math.max(216, Math.min(252, Math.round(238 - (h - 0.55) * 35)));
      roughData[idx] = rVal;
      roughData[idx + 1] = rVal;
      roughData[idx + 2] = rVal;
      roughData[idx + 3] = 255;
    }
  }

  const makeTex = (data: Uint8Array, srgb: boolean) => {
    const tex = new DataTexture(data, N, N, RGBAFormat, UnsignedByteType);
    tex.wrapS = RepeatWrapping;
    tex.wrapT = RepeatWrapping;
    tex.minFilter = LinearMipmapLinearFilter;
    tex.magFilter = LinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = 8;
    tex.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  cachedPbr = {
    detailAlbedo: makeTex(albedoData, true),
    normalMap: makeTex(normalData, false),
    roughnessMap: makeTex(roughData, false),
  };
  return cachedPbr;
}

interface HorizonShaderState {
  tex: DataTexture | null;
  sunAz: { value: number };
  sunEl: { value: number };
  extentM: number;
}

let dummyHorizonTex: DataTexture | null = null;
function getDummyHorizonTex(): DataTexture {
  if (dummyHorizonTex) return dummyHorizonTex;
  const tex = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  tex.needsUpdate = true;
  dummyHorizonTex = tex;
  return tex;
}

function createHorizonTexture(horizonMap: NonNullable<SiteTerrain["horizonMap"]>): DataTexture {
  const { data, size, sectors } = horizonMap;
  const slices = 4;
  const rgba = new Uint8Array(size * size * slices * 4);
  for (let s = 0; s < slices; s += 1) {
    const sliceOffset = s * size * size * 4;
    for (let i = 0; i < size * size; i += 1) {
      const srcBase = i * sectors + s * 4;
      const dstBase = sliceOffset + i * 4;
      rgba[dstBase] = data[srcBase];
      rgba[dstBase + 1] = data[srcBase + 1];
      rgba[dstBase + 2] = data[srcBase + 2];
      rgba[dstBase + 3] = data[srcBase + 3];
    }
  }
  const tex = new DataTexture(rgba, size, size * slices, RGBAFormat, UnsignedByteType);
  tex.flipY = false;
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const HORIZON_GLSL = /* glsl */ `
uniform sampler2D uHorizonTex;
uniform float uHasHorizon;
uniform float uHorizonExtentM;
uniform float uSunAzDeg;
uniform float uSunElDeg;

float sampleHorizonSector(vec2 uv, float idx) {
  float slice = floor(idx / 4.0);
  float chan = idx - slice * 4.0;
  float v = (slice + clamp(uv.y, 0.5 / 128.0, 127.5 / 128.0)) * 0.25;
  vec4 c = texture2D(uHorizonTex, vec2(clamp(uv.x, 0.5 / 128.0, 127.5 / 128.0), v));
  float val = chan < 0.5 ? c.r : (chan < 1.5 ? c.g : (chan < 2.5 ? c.b : c.a));
  return -5.0 + val * 50.0;
}
`;

function regolithMaterial(map: Texture | null, survey: { value: number }, horizon: HorizonShaderState) {
  const pbr = getRegolithPbr();
  const material = new MeshStandardMaterial({
    map: map ?? pbr.detailAlbedo,
    roughness: 0.96,
    metalness: 0,
    color: map ? new Color(0.95, 0.95, 0.96) : new Color(0.55, 0.55, 0.56),
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSurveyOpacity = survey;
    shader.uniforms.uDetailAlbedo = { value: pbr.detailAlbedo };
    shader.uniforms.uDetailNormal = { value: pbr.normalMap };
    shader.uniforms.uHorizonTex = { value: horizon.tex ?? getDummyHorizonTex() };
    shader.uniforms.uHasHorizon = { value: horizon.tex ? 1 : 0 };
    shader.uniforms.uHorizonExtentM = { value: horizon.extentM };
    shader.uniforms.uSunAzDeg = horizon.sunAz;
    shader.uniforms.uSunElDeg = horizon.sunEl;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vSurveyWorld;")
      .replace(
        "#include <project_vertex>",
        "#include <project_vertex>\nvSurveyWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform sampler2D uDetailAlbedo;
        uniform sampler2D uDetailNormal;
        ${SURVEY_GLSL}
        ${HORIZON_GLSL}`,
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        {
          // Crisp Apollo-scale regolith clods + medium micro-craters (zero per-pixel loops).
          vec2 uv1 = vSurveyWorld.xz * 0.55;
          vec2 uv2 = mat2(0.8, -0.6, 0.6, 0.8) * (vSurveyWorld.xz * 0.085);
          float d1 = texture2D(uDetailAlbedo, uv1).r;
          float d2 = texture2D(uDetailAlbedo, uv2).r;
          float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          diffuseColor.rgb = vec3(lum * 1.05) * (0.42 + 0.82 * (d1 * 0.6 + d2 * 0.4));
        }`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        {
          vec2 uv1 = vSurveyWorld.xz * 0.55;
          vec2 uv2 = mat2(0.8, -0.6, 0.6, 0.8) * (vSurveyWorld.xz * 0.085);
          vec3 n1 = texture2D(uDetailNormal, uv1).xyz * 2.0 - 1.0;
          vec3 n2 = texture2D(uDetailNormal, uv2).xyz * 2.0 - 1.0;
          vec2 nXY = n1.xy * 0.62 + n2.xy * 0.48;
          vec3 worldGrad = (viewMatrix * vec4(nXY.x, 0.0, nXY.y, 0.0)).xyz;
          float grazing = smoothstep(0.0, 10.0, uSunElDeg);
          normal = normalize(normal + worldGrad * mix(0.42, 1.05, grazing));
        }`,
      )
      .replace(
        "#include <opaque_fragment>",
        `#include <opaque_fragment>
        if (uHasHorizon > 0.5) {
          vec2 hUv = 0.5 + vSurveyWorld.xz / uHorizonExtentM;
          if (hUv.x > 0.0 && hUv.x < 1.0 && hUv.y > 0.0 && hUv.y < 1.0) {
            float edge = min(min(hUv.x, 1.0 - hUv.x), min(hUv.y, 1.0 - hUv.y));
            float fade = smoothstep(0.0, 0.06, edge);
            float azNorm = mod(uSunAzDeg + 360.0, 360.0) / 22.5;
            float s0 = floor(azNorm);
            float s1 = mod(s0 + 1.0, 16.0);
            float hEl = mix(sampleHorizonSector(hUv, s0), sampleHorizonSector(hUv, s1), azNorm - s0);
            float hShadow = mix(1.0, smoothstep(hEl - 0.35, hEl + 0.35, uSunElDeg), fade);
            gl_FragColor.rgb *= mix(0.12, 1.0, hShadow);
          }
        }
        if (uSurveyOpacity > 0.0) {
          float d = distance(vSurveyWorld, cameraPosition);
          float fine = surveyLines(vSurveyWorld.xz, 10.0) * (1.0 - smoothstep(160.0, 520.0, d));
          float mid = surveyLines(vSurveyWorld.xz, 50.0) * (1.0 - smoothstep(1800.0, 4200.0, d));
          float coarse = surveyLines(vSurveyWorld.xz, 250.0) * (1.0 - smoothstep(9000.0, 16000.0, d));
          float lit = smoothstep(0.0, 0.25, dot(gl_FragColor.rgb, vec3(0.333)));
          float a = max(max(fine, mid * 0.85), coarse * 0.7) * 0.18 * mix(0.35, 1.0, lit) * uSurveyOpacity;
          gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.8, 0.83, 0.88), a);
        }`,
      );
  };
  material.customProgramCacheKey = () =>
    `${map ? "lunar-pbr-v12-map" : "lunar-pbr-v12-nomap"}-${horizon.tex ? "h1" : "h0"}`;
  return material;
}

function prepareGlobal(texture: Texture) {
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
}

function GroundTile({ tile, latDeg, lonDeg, holeM, map, localUv, uvExtentM, survey, horizon }: {
  tile: TerrainTile; latDeg: number; lonDeg: number; holeM: number; map: Texture | null; localUv: boolean;
  uvExtentM?: number; survey: { value: number }; horizon: HorizonShaderState;
}) {
  const geometry = useMemo(() => tileGeometry(tile, latDeg, lonDeg, holeM, localUv, uvExtentM), [tile, latDeg, lonDeg, holeM, localUv, uvExtentM]);
  const material = useMemo(() => regolithMaterial(map, survey, horizon), [map, survey, horizon]);
  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);
  return (
    <mesh geometry={geometry} material={material} rotation={[-Math.PI / 2, 0, 0]} receiveShadow castShadow={false} />
  );
}

function useHorizonState(terrain: SiteTerrain, sunAzDeg: number, sunElDeg: number): HorizonShaderState {
  const sunAz = useMemo(() => ({ value: sunAzDeg }), []);
  const sunEl = useMemo(() => ({ value: sunElDeg }), []);
  sunAz.value = sunAzDeg;
  sunEl.value = sunElDeg;
  const tex = useMemo(() => (terrain.horizonMap ? createHorizonTexture(terrain.horizonMap) : null), [terrain.horizonMap]);
  useEffect(() => () => { tex?.dispose(); }, [tex]);
  return useMemo(
    () => ({ tex, sunAz, sunEl, extentM: terrain.horizonMap?.extentM ?? 4000 }),
    [tex, sunAz, sunEl, terrain.horizonMap?.extentM],
  );
}

function LunarGroundFallback({ terrain, latDeg, lonDeg, surveyMesh, sunAzDeg, sunElDeg }: {
  terrain: SiteTerrain; latDeg: number; lonDeg: number; surveyMesh: boolean; sunAzDeg: number; sunElDeg: number;
}) {
  const survey = useMemo(() => ({ value: 0 }), []);
  survey.value = surveyMesh ? 1 : 0;
  const horizon = useHorizonState(terrain, sunAzDeg, sunElDeg);
  const { near, mid, far } = terrain;
  return (
    <>
      <GroundTile tile={near} latDeg={latDeg} lonDeg={lonDeg} holeM={0} map={null} localUv={false} survey={survey} horizon={horizon} />
      {mid && <GroundTile tile={mid} latDeg={latDeg} lonDeg={lonDeg} holeM={near.extentM} map={null} localUv={false} survey={survey} horizon={horizon} />}
      {far && <GroundTile tile={far} latDeg={latDeg} lonDeg={lonDeg} holeM={(mid ?? near).extentM} map={null} localUv={false} survey={survey} horizon={horizon} />}
    </>
  );
}

function LunarGround({ terrain, latDeg, lonDeg, surveyMesh, sunAzDeg, sunElDeg }: {
  terrain: SiteTerrain; latDeg: number; lonDeg: number; surveyMesh: boolean; sunAzDeg: number; sunElDeg: number;
}) {
  const globalMap = useTexture(GLOBAL_COLOR);
  prepareGlobal(globalMap);
  const survey = useMemo(() => ({ value: 0 }), []);
  survey.value = surveyMesh ? 1 : 0;
  const horizon = useHorizonState(terrain, sunAzDeg, sunElDeg);
  const { near, mid, far } = terrain;
  const nearUrl = terrain.nearColorUrl ?? terrain.midColorUrl;
  const nearUvExtent = !terrain.nearColorUrl && terrain.midColorUrl && mid ? mid.extentM : undefined;
  return (
    <>
      {nearUrl ? (
        <Suspense fallback={<GroundTile tile={near} latDeg={latDeg} lonDeg={lonDeg} holeM={0} map={globalMap} localUv={false} survey={survey} horizon={horizon} />}>
          <LocalColorTile tile={near} url={nearUrl} holeM={0} uvExtentM={nearUvExtent} latDeg={latDeg} lonDeg={lonDeg} survey={survey} horizon={horizon} />
        </Suspense>
      ) : (
        <GroundTile tile={near} latDeg={latDeg} lonDeg={lonDeg} holeM={0} map={globalMap} localUv={false} survey={survey} horizon={horizon} />
      )}
      {mid && (
        terrain.midColorUrl ? (
          <Suspense fallback={<GroundTile tile={mid} latDeg={latDeg} lonDeg={lonDeg} holeM={near.extentM} map={globalMap} localUv={false} survey={survey} horizon={horizon} />}>
            <LocalColorTile tile={mid} url={terrain.midColorUrl} holeM={near.extentM} latDeg={latDeg} lonDeg={lonDeg} survey={survey} horizon={horizon} />
          </Suspense>
        ) : (
          <GroundTile tile={mid} latDeg={latDeg} lonDeg={lonDeg} holeM={near.extentM} map={globalMap} localUv={false} survey={survey} horizon={horizon} />
        )
      )}
      {far && <GroundTile tile={far} latDeg={latDeg} lonDeg={lonDeg} holeM={(mid ?? near).extentM} map={globalMap} localUv={false} survey={survey} horizon={horizon} />}
      {terrain.rocks !== false && <LunarRocks tile={near} latDeg={latDeg} lonDeg={lonDeg} />}
    </>
  );
}

function LocalColorTile({ tile, url, holeM, uvExtentM, latDeg, lonDeg, survey, horizon }: {
  tile: TerrainTile; url: string; holeM: number; uvExtentM?: number; latDeg: number; lonDeg: number;
  survey: { value: number }; horizon: HorizonShaderState;
}) {
  const map = useTexture(url);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  return <GroundTile tile={tile} latDeg={latDeg} lonDeg={lonDeg} holeM={holeM} map={map} localUv uvExtentM={uvExtentM} survey={survey} horizon={horizon} />;
}

/** Smooth-shaded sculpted lunar basalt boulder geometry (indexed SphereGeometry so normals are never flat-faceted). */
function makeBoulderGeometry() {
  const geom = new SphereGeometry(1, 12, 8);
  const pos = geom.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n1 = Math.sin(x * 3.1 + y * 2.1) * Math.cos(z * 3.7 - x * 1.7);
    const n2 = Math.cos(y * 5.3 - z * 2.9) * Math.sin(x * 5.7 + z * 2.3);
    const n3 = Math.sin(x * 9.1 - y * 7.3 + z * 8.3);
    const k = 1 + 0.28 * n1 + 0.14 * n2 + 0.05 * n3;
    pos.setXYZ(i, x * k, y * k * 0.78, z * k);
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  return geom;
}

function LunarRocks({ tile, latDeg, lonDeg }: { tile: TerrainTile; latDeg: number; lonDeg: number }) {
  const instanced = useMemo(() => {
    const geometry = makeBoulderGeometry();
    const pbr = getRegolithPbr();
    const material = new MeshStandardMaterial({
      map: pbr.detailAlbedo,
      normalMap: pbr.normalMap,
      normalScale: new Vector2(1.4, 1.4),
      roughnessMap: pbr.roughnessMap,
      roughness: 0.96,
      metalness: 0,
      color: "#7e8084",
    });
    const count = 1400;
    const mesh = new InstancedMesh(geometry, material, count);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const { width: w, height: h, extentM, heights } = tile;
    const step = extentM / (w - 1);
    const object = new Object3D();
    let seed = (Math.floor(Math.abs(latDeg * 1000 + lonDeg * 37)) + 170017) >>> 0;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < count; i += 1) {
      const isCobble = i < count * 0.78;
      const angle = random() * Math.PI * 2;
      const distance = isCobble ? 4.5 + Math.sqrt(random()) * 55 : 18 + Math.sqrt(random()) * 900;
      const east = Math.cos(angle) * distance;
      const north = Math.sin(angle) * distance;
      const colF = Math.max(0, Math.min(w - 1.001, (east + extentM / 2) / step));
      const rowF = Math.max(0, Math.min(h - 1.001, (extentM / 2 - north) / step));
      const c0 = Math.floor(colF), r0 = Math.floor(rowF);
      const fc = colF - c0, fr = rowF - r0;
      const h00 = heights[r0 * w + c0] ?? 0, h10 = heights[r0 * w + c0 + 1] ?? 0;
      const h01 = heights[(r0 + 1) * w + c0] ?? 0, h11 = heights[(r0 + 1) * w + c0 + 1] ?? 0;
      const groundH = (h00 * (1 - fc) + h10 * fc) * (1 - fr) + (h01 * (1 - fc) + h11 * fc) * fr;
      const radius = isCobble ? 0.04 + random() ** 2.6 * 0.2 : 0.22 + random() ** 2.8 * 0.85;
      const vertical = radius * (0.42 + random() * 0.38);
      const drop = (east * east + north * north) / (2 * MOON_RADIUS_M);
      object.position.set(east, groundH - drop - vertical * 0.08, -north);
      object.rotation.set((random() - 0.5) * 0.56, random() * Math.PI * 2, (random() - 0.5) * 0.56);
      object.scale.set(radius * (0.75 + random() * 0.55), vertical, radius * (0.7 + random() * 0.65));
      object.updateMatrix();
      mesh.setMatrixAt(i, object.matrix);
      const shade = 0.72 + random() * 0.28;
      mesh.setColorAt(i, new Color(shade, shade, shade * 1.01));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    return mesh;
  }, [tile, latDeg, lonDeg]);

  useEffect(() => () => {
    instanced.geometry.dispose();
    (instanced.material as MeshStandardMaterial).dispose();
    instanced.dispose();
  }, [instanced]);

  return <primitive object={instanced} />;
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

const CARDINALS: [string, number][] = [["N", 0], ["E", 90], ["S", 180], ["W", 270]];

const CardinalLabels = memo(function CardinalLabels() {
  return (
    <>
      {CARDINALS.map(([label, az]) => (
        <Html key={label} position={skyPoint(az, 0.35, GUIDE_M)} center zIndexRange={[10, 0]} style={{ pointerEvents: "none" }}>
          <div style={{ ...LABEL_STYLE, transform: "none", color: "#e4e7ee", padding: "1px 5px", fontWeight: 700 }}>{label}</div>
        </Html>
      ))}
    </>
  );
});

const SkyGuides = memo(function SkyGuides({ sample, samples }: { sample: EphemerisSample; samples: EphemerisSample[] }) {
  const halfSpan = 15 * 86_400_000;
  // Recompute body paths only when `samples` changes (or if a multi-month array is scrubbed across windows).
  const totalSpanMs = samples.length > 1
    ? Math.abs(Date.parse(samples[samples.length - 1].utc) - Date.parse(samples[0].utc))
    : 0;
  const pathAnchorIndex = totalSpanMs <= halfSpan * 2
    ? Math.floor(samples.length / 2)
    : Math.max(0, samples.findIndex((s) => s.utc === sample.utc));
  const horizon = useMemo(() => Array.from({ length: 181 }, (_, k) => skyPoint(k * 2, 0, GUIDE_M)), []);
  const sunPath = useMemo(() => bodyPath(samples, pathAnchorIndex, "sun", halfSpan), [samples, pathAnchorIndex, halfSpan]);
  const earthPath = useMemo(() => bodyPath(samples, pathAnchorIndex, "earth", halfSpan), [samples, pathAnchorIndex, halfSpan]);
  return (
    <group renderOrder={2}>
      <Line points={horizon} color="#d8dde6" lineWidth={1} transparent opacity={0.4} depthWrite={false} />
      {sunPath.length > 1 && <Line points={sunPath} color="#ffcf7a" lineWidth={1} transparent opacity={0.45} depthWrite={false} />}
      {earthPath.length > 1 && <Line points={earthPath} color="#8fc0ff" lineWidth={1} transparent opacity={0.5} depthWrite={false} />}
      <ProjectionLine azDeg={sample.sun.azDeg} elDeg={sample.sun.elDeg} color="#ffcf7a" />
      <ProjectionLine azDeg={sample.earth.azDeg} elDeg={sample.earth.elDeg} color="#8fc0ff" />
      <CardinalLabels />
      <BodyLabel name="SUN" azDeg={sample.sun.azDeg} elDeg={sample.sun.elDeg} color="#ffd88f" visible={sample.sun.visible} />
      <BodyLabel name="EARTH" azDeg={sample.earth.azDeg} elDeg={sample.earth.elDeg} color="#a9d0ff" visible={sample.earth.visible} />
    </group>
  );
});

/* ---------- touchdown dust: ballistic regolith in 1/6 g, no air drag ---------- */

const DUST_VERTEX = /* glsl */ `
attribute vec3 velocity;
attribute vec2 seed;
uniform float uTime;
uniform float uDuration;
uniform float uScale;
uniform float uEye;
varying float vAlpha;
varying float vShade;
void main() {
  float t = uTime;
  vec3 p = position + velocity * t + vec3(0.0, -0.81, 0.0) * t * t;
  p.y = max(p.y, 0.04);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float life = clamp(t / uDuration, 0.0, 1.0);
  float ground = position.y < 1.4 ? 1.0 + uEye * 0.12 : 1.0;
  float size = mix(0.35, 1.6, seed.x) * ground * (1.0 + t * (0.6 + seed.y));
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
export function TouchdownDust({ durationS = 3.2, count = 2600, eyeHeightM = 1.7, onDone }: { durationS?: number; count?: number; eyeHeightM?: number; onDone?: () => void }) {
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
      // "near" puffs surround the observer's eye; the rest is the ground sheet blown radially outward.
      const r = near ? 0.6 + random() * (3 + eyeHeightM * 0.35) : 2 + random() ** 0.7 * (14 + eyeHeightM);
      const y = near ? Math.max(0.3, eyeHeightM - 2.5) + random() * 4 : 0.1 + random() * 1.2;
      position.set([Math.cos(a) * r, y, Math.sin(a) * r], i * 3);
      const speed = near ? 0.8 + random() * 4 : 3 + random() * 16;
      velocity.set([Math.cos(a) * speed, 0.2 + random() * (near ? 1.4 : 3.2), Math.sin(a) * speed], i * 3);
      seed.set([random(), random()], i * 2);
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(position, 3));
    g.setAttribute("velocity", new Float32BufferAttribute(velocity, 3));
    g.setAttribute("seed", new Float32BufferAttribute(seed, 2));
    return g;
  }, [count, eyeHeightM]);
  const material = useMemo(() => new ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uDuration: { value: durationS }, uScale: { value: 700 }, uEye: { value: eyeHeightM } },
    vertexShader: DUST_VERTEX,
    fragmentShader: DUST_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
  }), [durationS, eyeHeightM]);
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

/**
 * Invisible shadow-only Apollo EVA silhouette at the observer's feet:
 * nothing renders when looking straight down, while casting a realistic
 * astronaut shadow (helmet, PLSS backpack, torso, arms, and legs) onto the regolith.
 */
function AstronautShadow({ sunAzDeg }: { sunAzDeg: number }) {
  const mat = useMemo(() => new MeshBasicMaterial({ colorWrite: false, depthWrite: false }), []);
  useEffect(() => () => { mat.dispose(); }, [mat]);
  // Angle slightly off the Sun vector so the PLSS backpack and both legs read clearly in the shadow.
  const yaw = -((sunAzDeg + 150) * DEG);
  return (
    <group position={[0, 0, 0]} rotation={[0, yaw, 0]}>
      {/* Left & right boots + legs (pressurized A7L suit thickness) */}
      <mesh position={[-0.15, 0.44, 0]} material={mat} castShadow>
        <capsuleGeometry args={[0.105, 0.68, 4, 8]} />
      </mesh>
      <mesh position={[0.15, 0.44, 0]} material={mat} castShadow>
        <capsuleGeometry args={[0.105, 0.68, 4, 8]} />
      </mesh>
      {/* Torso */}
      <mesh position={[0, 1.12, 0]} material={mat} castShadow>
        <boxGeometry args={[0.42, 0.58, 0.28]} />
      </mesh>
      {/* Apollo PLSS backpack */}
      <mesh position={[0, 1.18, 0.2]} material={mat} castShadow>
        <boxGeometry args={[0.38, 0.66, 0.2]} />
      </mesh>
      {/* Left & right arms */}
      <mesh position={[-0.27, 1.1, -0.02]} rotation={[0, 0, 0.16]} material={mat} castShadow>
        <capsuleGeometry args={[0.08, 0.42, 4, 8]} />
      </mesh>
      <mesh position={[0.27, 1.1, -0.02]} rotation={[0, 0, -0.16]} material={mat} castShadow>
        <capsuleGeometry args={[0.08, 0.42, 4, 8]} />
      </mesh>
      {/* Helmet */}
      <mesh position={[0, 1.58, -0.02]} material={mat} castShadow>
        <sphereGeometry args={[0.17, 12, 10]} />
      </mesh>
    </group>
  );
}

export function SurfaceWorld({
  sample, samples = null, siteLatDeg = 20.191, siteLonDeg = 30.772, terrain = null,
  surveyMesh = true, skyGuides = true, apollo17Elevations = null, apollo17OuterElevations = null,
  commsRoute = null,
}: SurfaceWorldProps) {
  const ground = useMemo(
    () => terrain ?? legacyApollo(apollo17Elevations, apollo17OuterElevations),
    [terrain, apollo17Elevations, apollo17OuterElevations],
  );
  const sunAzDeg = sample?.sun.azDeg ?? 120;
  const sunElDeg = sample?.sun.elDeg ?? 25;
  const sun = sample ? skyPoint(sample.sun.azDeg, sample.sun.elDeg) : skyPoint(120, 25);
  const earth = sample ? skyPoint(sample.earth.azDeg, sample.earth.elDeg) : skyPoint(200, 30);
  const sunLight = sample ? skyPoint(sample.sun.azDeg, sample.sun.elDeg, 6000) : skyPoint(120, 25, 6000);
  const earthLight = sample ? skyPoint(sample.earth.azDeg, sample.earth.elDeg, 6000) : skyPoint(200, 30, 6000);
  // Upper solar limb (0.27°) still lights the peaks; fade smoothly across the last 4° before sunset.
  const sunUp = sample ? sample.sun.elDeg > -0.27 : true;
  const sunFadeT = Math.max(0, Math.min(1, (sunElDeg + 0.27) / 4.27));
  const sunFade = sunFadeT * sunFadeT * (3 - 2 * sunFadeT);
  const earthUp = sample ? sample.earth.elDeg > 0 : true;
  const sunRadius = SKY_M * 0.00465;
  const sunSprite = useMemo(() => createSunSprite(), []);
  useEffect(() => () => sunSprite.material.dispose(), [sunSprite]);
  return (
    <>
      <color attach="background" args={["#000000"]} />
      {/* No atmosphere: deep black shadows and crisp sunlit contrast like Apollo photography. */}
      <ambientLight intensity={0.003} />
      <hemisphereLight args={["#9fb6dc", "#141517", sunUp ? 0.012 + 0.015 * (1 - sunFade) : earthUp ? 0.07 : 0.008]} />
      <directionalLight position={sunLight} intensity={sunUp ? 4.4 * sunFade : 0} color="#fafafa" castShadow={sunUp}
        shadow-mapSize-width={1024} shadow-mapSize-height={1024}
        shadow-camera-left={-18} shadow-camera-right={18}
        shadow-camera-top={18} shadow-camera-bottom={-18}
        shadow-camera-near={10} shadow-camera-far={14000}
        shadow-bias={-0.00015} shadow-normalBias={0.01} />
      <directionalLight position={earthLight} intensity={earthUp ? (sunUp ? 0.07 : 0.22) : 0} color="#a9c4ff" />
      {ground && (
        <Suspense fallback={<LunarGroundFallback terrain={ground} latDeg={siteLatDeg} lonDeg={siteLonDeg} surveyMesh={surveyMesh} sunAzDeg={sunAzDeg} sunElDeg={sunElDeg} />}>
          <LunarGround terrain={ground} latDeg={siteLatDeg} lonDeg={siteLonDeg} surveyMesh={surveyMesh} sunAzDeg={sunAzDeg} sunElDeg={sunElDeg} />
        </Suspense>
      )}
      {sunUp && <AstronautShadow sunAzDeg={sunAzDeg} />}
      <primitive object={sunSprite} position={sun} scale={(2 * sunRadius) / SUN_CORE_FRACTION} />
      <Suspense fallback={null}>
        <Earth position={earth} />
      </Suspense>
      {skyGuides && sample && samples && samples.length > 0 && <SkyGuides sample={sample} samples={samples} />}
      {commsRoute && commsRoute.path.length > 1 && (
        <CommsRouteGuide route={commsRoute} terrain={ground} latDeg={siteLatDeg} lonDeg={siteLonDeg} />
      )}
    </>
  );
}

/** Selenographic point -> east/north metres on the site's tangent plane. */
function latLonToEnu(siteLat: number, siteLon: number, lat: number, lon: number): [number, number] {
  const sl = Math.sin(siteLat * DEG), cl = Math.cos(siteLat * DEG);
  const so = Math.sin(siteLon * DEG), co = Math.cos(siteLon * DEG);
  const pl = Math.cos(lat * DEG);
  const dx = MOON_RADIUS_M * (pl * Math.cos(lon * DEG) - cl * co);
  const dy = MOON_RADIUS_M * (pl * Math.sin(lon * DEG) - cl * so);
  const dz = MOON_RADIUS_M * (Math.sin(lat * DEG) - sl);
  return [-so * dx + co * dy, -sl * co * dx - sl * so * dy + cl * dz];
}

/** Ground height (m, scene up) under east/north from the terrain tiles, curvature included. */
function groundHeight(terrain: SiteTerrain | null, east: number, north: number): number {
  const drop = (east * east + north * north) / (2 * MOON_RADIUS_M);
  if (!terrain) return -drop;
  for (const tile of [terrain.near, terrain.mid, terrain.far]) {
    if (!tile) continue;
    const half = tile.extentM / 2;
    if (Math.abs(east) > half || Math.abs(north) > half) continue;
    const fc = ((east + half) / tile.extentM) * (tile.width - 1);
    const fr = ((half - north) / tile.extentM) * (tile.height - 1);
    const c0 = Math.max(0, Math.min(tile.width - 2, Math.floor(fc)));
    const r0 = Math.max(0, Math.min(tile.height - 2, Math.floor(fr)));
    const u = fc - c0, v = fr - r0;
    const h = tile.heights;
    const w = tile.width;
    const z =
      (h[r0 * w + c0] * (1 - u) + h[r0 * w + c0 + 1] * u) * (1 - v) +
      (h[(r0 + 1) * w + c0] * (1 - u) + h[(r0 + 1) * w + c0 + 1] * u) * v;
    return z - drop;
  }
  return -drop;
}

/** The walk to Earth contact: a gold path draped on the ground (faint where hills hide it), an arrow at
 *  the observer's feet along the first leg, and a beacon over the target. */
function CommsRouteGuide({ route, terrain, latDeg, lonDeg }: {
  route: { path: { latDeg: number; lonDeg: number }[]; headingDeg: number };
  terrain: SiteTerrain | null; latDeg: number; lonDeg: number;
}) {
  const { points, target } = useMemo(() => {
    const enu = route.path.map((p) => latLonToEnu(latDeg, lonDeg, p.latDeg, p.lonDeg));
    const pts: Vec3[] = [];
    for (let i = 0; i < enu.length - 1; i += 1) {
      const [e0, n0] = enu[i];
      const [e1, n1] = enu[i + 1];
      const len = Math.hypot(e1 - e0, n1 - n0);
      const steps = Math.max(1, Math.ceil(len / 15)); // follow the ground every ~15 m
      for (let k = 0; k < steps; k += 1) {
        const t = k / steps;
        const e = e0 + (e1 - e0) * t;
        const n = n0 + (n1 - n0) * t;
        pts.push(enuToScene([e, n, groundHeight(terrain, e, n) + 0.35]));
      }
    }
    const [te, tn] = enu[enu.length - 1];
    const tz = groundHeight(terrain, te, tn);
    pts.push(enuToScene([te, tn, tz + 0.35]));
    return { points: pts, target: { e: te, n: tn, z: tz } };
  }, [route, terrain, latDeg, lonDeg]);
  const h = route.headingDeg * DEG;
  const ae = Math.sin(h) * 7;
  const an = Math.cos(h) * 7;
  const arrowPos = enuToScene([ae, an, groundHeight(terrain, ae, an) + 0.25]);
  const beaconTop = enuToScene([target.e, target.n, target.z + 400]);
  const beaconBase = enuToScene([target.e, target.n, target.z]);
  return (
    <>
      <Line points={points} color="#fbbf24" lineWidth={3} transparent opacity={0.95} toneMapped={false} />
      <Line points={points} color="#fbbf24" lineWidth={1.5} transparent opacity={0.28} depthTest={false} toneMapped={false} />
      <Line points={[beaconBase, beaconTop]} color="#fbbf24" lineWidth={2} transparent opacity={0.8} toneMapped={false} />
      <group position={arrowPos} rotation={[0, -h, 0]}>
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <coneGeometry args={[0.55, 1.6, 3]} />
          <meshBasicMaterial color="#fbbf24" toneMapped={false} />
        </mesh>
      </group>
    </>
  );
}
