/**
 * Shared procedural Sun for Moon-centric and Space scenes.
 * Photosphere (limb darkening + granulation) in the inner core; outer glare/corona.
 * Callers place the sprite at a draw distance but scale it so the angular size matches
 * the true Sun at the real ephemeris distance.
 */
import * as THREE from "three";
import { SUN_RADIUS_KM } from "./moon-centric/model";

/** Radius of the photosphere / half-size of the sprite (must match the texture). */
export const SUN_CORE_FRACTION = 0.08;

let cachedMap: THREE.CanvasTexture | null = null;

function hash2(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function smoothNoise(x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  return (
    hash2(x0, y0) * (1 - u) * (1 - v) +
    hash2(x0 + 1, y0) * u * (1 - v) +
    hash2(x0, y0 + 1) * (1 - u) * v +
    hash2(x0 + 1, y0 + 1) * u * v
  );
}

function fbm(x: number, y: number): number {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    sum += amp * smoothNoise(x * freq, y * freq);
    amp *= 0.5;
    freq *= 2.1;
  }
  return sum;
}

/** Build (and cache) a high-res Sun sprite map. */
export function createSunTexture(size = 1024): THREE.CanvasTexture {
  if (typeof document === "undefined") {
    return new THREE.Texture() as THREE.CanvasTexture;
  }
  if (cachedMap && (cachedMap.image as HTMLCanvasElement | undefined)?.width === size) {
    return cachedMap;
  }

  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d")!;
  const cx = size / 2;
  const cy = size / 2;
  const R = size / 2;
  const coreR = R * SUN_CORE_FRACTION;

  g.clearRect(0, 0, size, size);

  // Outer corona / glare
  const corona = g.createRadialGradient(cx, cy, coreR * 0.85, cx, cy, R);
  corona.addColorStop(0, "rgba(255, 236, 200, 0.55)");
  corona.addColorStop(0.08, "rgba(255, 210, 140, 0.22)");
  corona.addColorStop(0.18, "rgba(255, 170, 90, 0.10)");
  corona.addColorStop(0.4, "rgba(255, 140, 60, 0.035)");
  corona.addColorStop(0.7, "rgba(255, 120, 40, 0.012)");
  corona.addColorStop(1, "rgba(0, 0, 0, 0)");
  g.fillStyle = corona;
  g.fillRect(0, 0, size, size);

  // Photosphere disc
  const img = g.createImageData(size, size);
  const coreR2 = coreR * coreR;
  const edgeFeather = coreR * 0.08;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 > (coreR + edgeFeather) * (coreR + edgeFeather)) continue;
      const d = Math.sqrt(d2);
      const mu = Math.sqrt(Math.max(0, 1 - d2 / coreR2));
      const limb = 0.35 + 0.65 * (0.4 + 0.6 * mu);
      const nx = (x / size) * 48;
      const ny = (y / size) * 48;
      const grain = 0.88 + 0.22 * fbm(nx, ny) + 0.08 * fbm(nx * 2.7, ny * 2.7);
      const bright = limb * grain;
      const r = Math.min(255, Math.round(255 * bright));
      const gv = Math.min(255, Math.round(255 * (0.96 + 0.04 * mu) * bright));
      const b = Math.min(255, Math.round(255 * (0.88 + 0.12 * mu) * bright * 0.92));
      const edge = d <= coreR ? 1 : 1 - (d - coreR) / edgeFeather;
      const i = (y * size + x) * 4;
      img.data[i] = r;
      img.data[i + 1] = gv;
      img.data[i + 2] = b;
      img.data[i + 3] = Math.round(Math.max(0, Math.min(1, edge)) * 255);
    }
  }

  const photosphere = document.createElement("canvas");
  photosphere.width = photosphere.height = size;
  const pg = photosphere.getContext("2d")!;
  pg.putImageData(img, 0, 0);

  const coreGlow = pg.createRadialGradient(cx, cy, 0, cx, cy, coreR * 0.55);
  coreGlow.addColorStop(0, "rgba(255, 255, 255, 0.55)");
  coreGlow.addColorStop(0.4, "rgba(255, 250, 235, 0.2)");
  coreGlow.addColorStop(1, "rgba(255, 240, 200, 0)");
  pg.globalCompositeOperation = "lighter";
  pg.fillStyle = coreGlow;
  pg.beginPath();
  pg.arc(cx, cy, coreR, 0, Math.PI * 2);
  pg.fill();
  pg.globalCompositeOperation = "source-over";

  g.drawImage(photosphere, 0, 0);
  g.globalCompositeOperation = "lighter";
  g.beginPath();
  g.arc(cx, cy, coreR * 1.02, 0, Math.PI * 2);
  g.strokeStyle = "rgba(255, 200, 120, 0.35)";
  g.lineWidth = Math.max(1, size * 0.0015);
  g.stroke();
  g.globalCompositeOperation = "source-over";

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedMap = tex;
  return tex;
}

export function createSunSpriteMaterial(): THREE.SpriteMaterial {
  return new THREE.SpriteMaterial({
    map: createSunTexture(),
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    transparent: true,
    toneMapped: false,
  });
}

export function createSunSprite(): THREE.Sprite {
  const sun = new THREE.Sprite(createSunSpriteMaterial());
  sun.name = "sun";
  sun.raycast = () => {};
  return sun;
}

/**
 * Full sprite width so the photosphere (inner SUN_CORE_FRACTION) subtends the true
 * angular diameter of the Sun at `trueDistScene` when the sprite sits at `drawDistScene`.
 * Scene units must match (e.g. 1 unit = 1000 km).
 */
export function sunSpriteScaleForAngularSize(
  trueDistScene: number,
  drawDistScene: number,
  kmPerUnit = 1000,
  coreFraction = SUN_CORE_FRACTION,
): number {
  const sunR = SUN_RADIUS_KM / kmPerUnit;
  const dist = Math.max(trueDistScene, sunR * 1.01);
  const ang = Math.asin(Math.min(0.999999, sunR / dist));
  return (2 * drawDistScene * Math.tan(ang)) / coreFraction;
}
