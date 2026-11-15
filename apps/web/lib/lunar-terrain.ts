/**
 * Height tiles for the first-person view, built only from DEMs shipped in this repo:
 *
 *  - apollo-17         LROC NAC DTM, 5 m/px, 4 km    + 100 m/px ring to 50 km   (textures/apollo17/)
 *  - esqueleton-point  Site 04 DTM,  5 m/px, 4 km    + 50 m/px ring to 12 km    (textures/moon-site04/)
 *  - every site        LOLA global raster, 16 px/deg (textures/moon-elevation-16.png)
 *
 * moon-elevation-16.png is the high byte of the CGI Moon Kit's ldem_16_uint.tif (half-metre
 * steps, +20 000 offset), so height = 128 m * value - 10 000 m. That calibration reproduces the
 * centre elevations recorded in apollo17-assets.json (-2626 m) and site04-dem.json (1735 m) to
 * within one 128 m step. The raster is ~1.9 km per pixel at the equator: real relief for the
 * horizon, but it cannot show rocks or small craters near the camera.
 */
import type { Site } from "@lunar/contracts";
import type { SiteTerrain, TerrainTile } from "@lunar/scene3d";

const MOON_RADIUS_M = 1_737_400;
const DEG = Math.PI / 180;

const LOLA = {
  url: "/textures/moon-elevation-16.png",
  pixelsPerDegree: 16,
  width: 5760,
  height: 2880,
  metresPerValue: 128,
  offsetM: -10000,
};

const wrap180 = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

/** Local east/north offset (m) on the tangent plane at a site -> selenographic lat/lon. */
export function offsetLatLon(latDeg: number, lonDeg: number, east: number, north: number): [number, number] {
  const la = latDeg * DEG, lo = lonDeg * DEG;
  const cl = Math.cos(la), sl = Math.sin(la), co = Math.cos(lo), so = Math.sin(lo);
  const x = MOON_RADIUS_M * cl * co - east * so - north * sl * co;
  const y = MOON_RADIUS_M * cl * so + east * co - north * sl * so;
  const z = MOON_RADIUS_M * sl + north * cl;
  return [Math.atan2(z, Math.hypot(x, y)) / DEG, wrap180(Math.atan2(y, x) / DEG)];
}

/** A band of rows of the global LOLA raster, lightly smoothed to soften its 128 m steps. */
interface GlobalBand { row0: number; rows: number; data: Float32Array }

let lolaBlobPromise: Promise<Blob> | null = null;
function fetchLolaBlob(): Promise<Blob> {
  if (!lolaBlobPromise) {
    lolaBlobPromise = fetch(LOLA.url).then((res) => {
      if (!res.ok) {
        lolaBlobPromise = null;
        throw new Error(`Global LOLA raster failed to load (${res.status})`);
      }
      return res.blob();
    });
  }
  return lolaBlobPromise;
}

async function loadGlobalBand(latDeg: number, radiusM: number): Promise<GlobalBand> {
  const marginDeg = (radiusM * 1.5) / MOON_RADIUS_M / DEG + 0.5;
  const north = Math.min(90, latDeg + marginDeg);
  const south = Math.max(-90, latDeg - marginDeg);
  const row0 = Math.max(0, Math.floor((90 - north) * LOLA.pixelsPerDegree) - 2);
  const row1 = Math.min(LOLA.height, Math.ceil((90 - south) * LOLA.pixelsPerDegree) + 2);
  const rows = row1 - row0;

  const bitmap = await createImageBitmap(await fetchLolaBlob(), 0, row0, LOLA.width, rows, {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  const canvas = document.createElement("canvas");
  canvas.width = LOLA.width;
  canvas.height = rows;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2D canvas unavailable");
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const rgba = ctx.getImageData(0, 0, LOLA.width, rows).data;

  const raw = new Float32Array(LOLA.width * rows);
  for (let i = 0; i < raw.length; i += 1) raw[i] = rgba[i * 4] * LOLA.metresPerValue + LOLA.offsetM;
  // 5-tap Gaussian [1 4 6 4 1]/16 separable smoothing: removes 128 m quantisation staircases cleanly.
  const tmp = new Float32Array(raw.length);
  const w = LOLA.width;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < w; c += 1) {
      const l2 = raw[r * w + ((c - 2 + w) % w)], l1 = raw[r * w + ((c - 1 + w) % w)];
      const m = raw[r * w + c];
      const r1 = raw[r * w + ((c + 1) % w)], r2 = raw[r * w + ((c + 2) % w)];
      tmp[r * w + c] = (l2 + 4 * l1 + 6 * m + 4 * r1 + r2) / 16;
    }
  }
  const data = new Float32Array(raw.length);
  for (let r = 0; r < rows; r += 1) {
    const u2 = Math.max(0, r - 2), u1 = Math.max(0, r - 1);
    const d1 = Math.min(rows - 1, r + 1), d2 = Math.min(rows - 1, r + 2);
    for (let c = 0; c < w; c += 1) {
      data[r * w + c] = (tmp[u2 * w + c] + 4 * tmp[u1 * w + c] + 6 * tmp[r * w + c] + 4 * tmp[d1 * w + c] + tmp[d2 * w + c]) / 16;
    }
  }
  return { row0, rows, data };
}

/** Non-overshooting cubic B-spline interpolation (eliminates ringing at steep 128 m LOLA steps). */
function cubicBspline(p0: number, p1: number, p2: number, p3: number, t: number) {
  const t2 = t * t, t3 = t2 * t, mt = 1 - t;
  const w0 = (mt * mt * mt) / 6;
  const w1 = (3 * t3 - 6 * t2 + 4) / 6;
  const w2 = (-3 * t3 + 3 * t2 + 3 * t + 1) / 6;
  const w3 = t3 / 6;
  return w0 * p0 + w1 * p1 + w2 * p2 + w3 * p3;
}

function heightAt(band: GlobalBand, latDeg: number, lonDeg: number): number {
  const x = (lonDeg + 180) * LOLA.pixelsPerDegree - 0.5;
  const y = (90 - latDeg) * LOLA.pixelsPerDegree - 0.5 - band.row0;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const w = LOLA.width;
  const at = (r: number, c: number) => band.data[Math.max(0, Math.min(band.rows - 1, r)) * w + (((c % w) + w) % w)];
  const row = (r: number) => cubicBspline(at(r, x0 - 1), at(r, x0), at(r, x0 + 1), at(r, x0 + 2), fx);
  return cubicBspline(row(y0 - 1), row(y0), row(y0 + 1), row(y0 + 2), fy);
}

/* ---------- data-constrained procedural relief (below the DEM's resolution) ---------- */

interface Crater {
  east: number; north: number; r: number; depth: number; rim: number;
  flatness: number; p1: number; p2: number; a1: number; a2: number;
}

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
  return ((a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy) * 2 - 1;
}

/**
 * Zero-mean band-limited fBm + ridged multifractal, modulated by the real local LOLA slope so
 * flat maria stay gently undulating while crater walls and polar ridges gain crisp craggy detail.
 */
function addSlopeConstrainedDetail(
  tile: TerrainTile,
  siteId: string,
  minLambdaM: number,
  maxLambdaM: number,
  baseAmpM: number,
  slopeGain: number,
  featherEdge: boolean,
): TerrainTile {
  const { width: w, height: hgt, extentM, heights } = tile;
  const step = extentM / (w - 1);
  const half = extentM / 2;
  const seed = hashSeed(`${siteId}:fbm`) || 7;

  // Estimate local real slope magnitude from the base DEM before adding sub-pixel detail.
  const slopes = new Float32Array(w * hgt);
  for (let row = 0; row < hgt; row += 1) {
    const r0 = Math.max(0, row - 1), r1 = Math.min(hgt - 1, row + 1);
    const dy = (r1 - r0) * step || step;
    for (let col = 0; col < w; col += 1) {
      const c0 = Math.max(0, col - 1), c1 = Math.min(w - 1, col + 1);
      const dx = (c1 - c0) * step || step;
      const gx = (heights[row * w + c1] - heights[row * w + c0]) / dx;
      const gy = (heights[r1 * w + col] - heights[r0 * w + col]) / dy;
      slopes[row * w + col] = Math.hypot(gx, gy);
    }
  }

  for (let row = 0; row < hgt; row += 1) {
    const north = half - row * step;
    for (let col = 0; col < w; col += 1) {
      const east = -half + col * step;
      let edgeTaper = 1;
      if (featherEdge) {
        const edgeFrac = Math.max(Math.abs(east), Math.abs(north)) / half;
        if (edgeFrac > 0.85) {
          const t = Math.min(1, (edgeFrac - 0.85) / 0.15);
          edgeTaper = 1 - t * t * (3 - 2 * t);
        }
      }
      if (edgeTaper <= 0) continue;

      const slope = Math.min(0.35, slopes[row * w + col]);
      const amp = baseAmpM + slope * slopeGain;
      let sum = 0, norm = 0, wOct = 1, lam = maxLambdaM;
      for (let oct = 0; oct < 4 && lam >= minLambdaM; oct += 1) {
        const n = valueNoise2D(east / lam + oct * 31.7, north / lam - oct * 19.3, seed + oct * 131);
        sum += wOct * n;
        norm += wOct;
        wOct *= 0.48;
        lam *= 0.5;
      }
      // Keep the immediate touchdown pad (within 12 m) at exact 0 m, ramping smoothly to 38 m.
      const dist = Math.hypot(east, north);
      const padFade = dist < 12 ? 0 : dist < 38 ? (dist - 12) / 26 : 1;
      heights[row * w + col] += (sum / (norm || 1)) * amp * edgeTaper * padFade;
    }
  }
  return tile;
}

/**
 * Deterministic per site (seeded by its id), so every site gets its own field. Sizes follow the
 * lunar production function, N(>D) ~ D^-2; fresh bowls have raised rims + ejecta skirts and
 * subtle rim asymmetry so they read as natural impact craters rather than geometric circles.
 */
function craterField(siteId: string, extentM: number, count: number, rMin: number, rMax: number, keepClearM = 45): Crater[] {
  let seed = hashSeed(siteId) || 1;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const out: Crater[] = [];
  while (out.length < count) {
    const u = random();
    const r = rMin / Math.sqrt(1 - u * (1 - (rMin / rMax) ** 2));
    const east = (random() - 0.5) * extentM;
    const north = (random() - 0.5) * extentM;
    if (Math.hypot(east, north) < keepClearM + r * 2.5) continue;
    const fresh = random();
    out.push({
      east,
      north,
      r,
      depth: r * (0.08 + 0.14 * fresh),
      rim: r * (0.015 + 0.035 * fresh),
      flatness: r > 55 ? 0.12 + 0.25 * (1 - fresh) : 0,
      p1: random() * Math.PI * 2,
      p2: random() * Math.PI * 2,
      a1: 0.02 + random() * 0.04,
      a2: 0.015 + random() * 0.025,
    });
  }
  return out;
}

function addCraters(tile: TerrainTile, craters: Crater[], featherEdge = false): TerrainTile {
  const { width: w, height: hgt, extentM, heights } = tile;
  const step = extentM / (w - 1);
  const half = extentM / 2;
  for (const c of craters) {
    const reach = c.r * 2.6;
    const c0 = Math.max(0, Math.floor((c.east - reach + half) / step));
    const c1 = Math.min(w - 1, Math.ceil((c.east + reach + half) / step));
    const r0 = Math.max(0, Math.floor((half - (c.north + reach)) / step));
    const r1 = Math.min(hgt - 1, Math.ceil((half - (c.north - reach)) / step));
    for (let row = r0; row <= r1; row += 1) {
      const north = half - row * step;
      const dy = north - c.north;
      for (let col = c0; col <= c1; col += 1) {
        const east = -half + col * step;
        const dx = east - c.east;
        const dist = Math.hypot(dx, dy);
        const theta = Math.atan2(dy, dx);
        const rEff = c.r * (1 + c.a1 * Math.cos(3 * theta + c.p1) + c.a2 * Math.sin(5 * theta + c.p2));
        const x = dist / rEff;
        if (x > 2.6) continue;
        let edgeTaper = 1;
        if (featherEdge) {
          const edgeFrac = Math.max(Math.abs(east), Math.abs(north)) / half;
          if (edgeFrac > 0.85) {
            const t = Math.min(1, (edgeFrac - 0.85) / 0.15);
            edgeTaper = 1 - t * t * (3 - 2 * t);
          }
        }
        if (edgeTaper <= 0) continue;
        const delta = x < 1
          ? -c.depth * Math.min(1 - c.flatness, 1 - x * x) + c.rim * x ** 6
          : c.rim * Math.exp(-(((x - 1) / 0.38) ** 2)) * (1 - (x - 1) / 1.6);
        heights[row * w + col] += delta * edgeTaper;
      }
    }
  }
  return tile;
}

function globalTile(band: GlobalBand, site: Site, extentM: number, size: number): TerrainTile {
  const centre = heightAt(band, site.latDeg, site.lonDeg);
  const heights = new Float32Array(size * size);
  const step = extentM / (size - 1);
  for (let row = 0; row < size; row += 1) {
    const north = extentM / 2 - row * step;
    for (let col = 0; col < size; col += 1) {
      const east = -extentM / 2 + col * step;
      const [lat, lon] = offsetLatLon(site.latDeg, site.lonDeg, east, north);
      heights[row * size + col] = heightAt(band, lat, lon) - centre;
    }
  }
  return { heights, width: size, height: size, extentM };
}

async function f32(url: string, expected: number): Promise<Float32Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} failed to load (${res.status})`);
  const data = new Float32Array(await res.arrayBuffer());
  if (data.length !== expected) throw new Error(`${url}: expected ${expected} samples, got ${data.length}`);
  return data;
}

/**
 * Site 04 tiles are south-polar-stereographic grids (site04-dem.json): column -> +X, row 0 -> +Y,
 * X = rho sin(lon), Y = rho cos(lon), both tiles centred on the same point and already relative
 * to it. Checked against the LOLA raster: correlation 0.995 with this orientation. The local
 * view needs east/north axes, so the grids are resampled through that rotation; outside the 5 m
 * tile the 50 m ring answers, and beyond it the global raster.
 */
const SITE04 = { centerLonDeg: -156.4723802015886, near: { size: 801, stepM: 5 }, outer: { size: 241, stepM: 50 } };

function bilinear(grid: Float32Array, size: number, col: number, row: number): number | null {
  if (col < 0 || row < 0 || col > size - 1 || row > size - 1) return null;
  const c0 = Math.min(size - 2, Math.floor(col)), r0 = Math.min(size - 2, Math.floor(row));
  const fc = col - c0, fr = row - r0;
  const a = grid[r0 * size + c0], b = grid[r0 * size + c0 + 1];
  const c = grid[(r0 + 1) * size + c0], d = grid[(r0 + 1) * size + c0 + 1];
  return (a * (1 - fc) + b * fc) * (1 - fr) + (c * (1 - fc) + d * fc) * fr;
}

function site04Sampler(near: Float32Array, outer: Float32Array, band: GlobalBand, site: Site) {
  const lam = SITE04.centerLonDeg * DEG;
  const sl = Math.sin(lam), cl = Math.cos(lam);
  const globalCentre = heightAt(band, site.latDeg, site.lonDeg);
  return (east: number, north: number) => {
    const dx = east * cl + north * sl;
    const dy = -east * sl + north * cl;
    const n = SITE04.near, o = SITE04.outer;
    const h = bilinear(near, n.size, (n.size - 1) / 2 + dx / n.stepM, (n.size - 1) / 2 - dy / n.stepM)
      ?? bilinear(outer, o.size, (o.size - 1) / 2 + dx / o.stepM, (o.size - 1) / 2 - dy / o.stepM);
    if (h !== null) return h;
    const [lat, lon] = offsetLatLon(site.latDeg, site.lonDeg, east, north);
    return heightAt(band, lat, lon) - globalCentre;
  };
}

function localTile(height: (east: number, north: number) => number, extentM: number, size: number): TerrainTile {
  const heights = new Float32Array(size * size);
  const step = extentM / (size - 1);
  for (let row = 0; row < size; row += 1) {
    const north = extentM / 2 - row * step;
    for (let col = 0; col < size; col += 1) heights[row * size + col] = height(-extentM / 2 + col * step, north);
  }
  return { heights, width: size, height: size, extentM };
}

/** Visible terrain reaches the camera's far plane (20 km), so the outermost ring spans 40 km. */
const FAR_EXTENT_M = 40000;

interface SiteDemMeta {
  sourceDem: string;
  nativeResolutionM: number;
  near: { width: number; height: number; extentM: number };
  mid: { width: number; height: number; extentM: number };
  horizon?: { file: string; size: number; extentM: number; sectors: number };
  wacColor: string;
}

async function u8(url: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

async function tryLoadPreparedSite(site: Site): Promise<SiteTerrain | null> {
  const base = `/textures/sites/${site.id}`;
  const metaRes = await fetch(`${base}/meta.json`);
  if (!metaRes.ok) return null;
  const meta = (await metaRes.json()) as SiteDemMeta;
  const [nearHeights, midHeights, horizonData] = await Promise.all([
    f32(`${base}/near.f32`, meta.near.width * meta.near.height),
    f32(`${base}/mid.f32`, meta.mid.width * meta.mid.height),
    meta.horizon ? u8(`${base}/${meta.horizon.file}`) : Promise.resolve(null),
  ]);
  const near: TerrainTile = { heights: nearHeights, ...meta.near };
  const mid: TerrainTile = { heights: midHeights, ...meta.mid };
  // Pure real data for 5 m/px LOLA polar sites; only sub-pixel micro-craters (< native res) for 20–60 m/px sites.
  if (meta.nativeResolutionM > 5) {
    addSlopeConstrainedDetail(near, site.id, 22, 140, 0.18, 1.4, true);
    addCraters(near, craterField(site.id, 3500, 420, 16, Math.max(36, meta.nativeResolutionM * 0.9), 42), true);
  }
  const demTag = meta.sourceDem.replace(/_FLOAT\.LBL$|\.LBL$/i, "");
  const horizonMap = meta.horizon && horizonData && horizonData.length === meta.horizon.size * meta.horizon.size * meta.horizon.sectors
    ? { data: horizonData, size: meta.horizon.size, extentM: meta.horizon.extentM, sectors: meta.horizon.sectors }
    : null;
  return {
    near,
    mid,
    midColorUrl: `${base}/${meta.wacColor}`,
    rocks: true,
    horizonMap,
    label: `${demTag} (${meta.nativeResolutionM} m/px) · WAC 100 m`,
  };
}

export async function loadSiteTerrain(site: Site): Promise<SiteTerrain> {
  if (site.id === "apollo-17") {
    const [near, outer] = await Promise.all([
      f32("/textures/apollo17/apollo17-dem-4km.f32", 802 * 801),
      f32("/textures/apollo17/apollo17-dem-outer-50km.f32", 501 * 501),
    ]);
    const centre = near[400 * 802 + 401];
    for (let i = 0; i < near.length; i += 1) near[i] -= centre; // stored as absolute elevation
    return {
      near: { heights: near, width: 802, height: 801, extentM: 4000 },
      mid: { heights: outer, width: 501, height: 501, extentM: 50000 },
      nearColorUrl: "/textures/apollo17/apollo17-ortho-4km.jpg",
      rocks: true,
      label: "LROC NAC DTM 5 m · 100 m ring to 50 km",
    };
  }

  if (site.id !== "esqueleton-point" && site.id !== "custom") { // free points have no prepared tile
    const prepared = await tryLoadPreparedSite(site);
    if (prepared) return prepared;
  }

  const band = await loadGlobalBand(site.latDeg, FAR_EXTENT_M);

  if (site.id === "esqueleton-point") {
    const [near, outer] = await Promise.all([
      f32("/textures/moon-site04/site04-dem.f32", 801 * 801),
      f32("/textures/moon-site04/site04-dem-outer.f32", 241 * 241),
    ]);
    const height = site04Sampler(near, outer, band, site);
    return {
      near: localTile(height, 4000, 801),
      mid: localTile(height, 12000, 241),
      far: globalTile(band, site, FAR_EXTENT_M, 201),
      rocks: true,
      label: "Site 04 DTM 5 m · 50 m ring to 12 km · LOLA beyond",
    };
  }

  const near = addCraters(
    addSlopeConstrainedDetail(globalTile(band, site, 4000, 513), site.id, 32, 480, 0.28, 3.5, true),
    craterField(site.id, 3500, 420, 18, 220, 42),
    true,
  );
  const mid = addCraters(
    addSlopeConstrainedDetail(globalTile(band, site, FAR_EXTENT_M, 281), `${site.id}:mid`, 260, 1600, 1.1, 6, false),
    craterField(`${site.id}:mid`, FAR_EXTENT_M, 180, 340, 2400, 2700),
    false,
  );
  return {
    near,
    mid,
    rocks: true,
    label: "LOLA global DEM (~1.9 km/px) · slope-guided micro-relief",
  };
}
