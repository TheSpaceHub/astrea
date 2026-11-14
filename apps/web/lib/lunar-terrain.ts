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

async function loadGlobalBand(latDeg: number, radiusM: number): Promise<GlobalBand> {
  const marginDeg = (radiusM * 1.5) / MOON_RADIUS_M / DEG + 0.5;
  const north = Math.min(90, latDeg + marginDeg);
  const south = Math.max(-90, latDeg - marginDeg);
  const row0 = Math.max(0, Math.floor((90 - north) * LOLA.pixelsPerDegree) - 2);
  const row1 = Math.min(LOLA.height, Math.ceil((90 - south) * LOLA.pixelsPerDegree) + 2);
  const rows = row1 - row0;

  const res = await fetch(LOLA.url);
  if (!res.ok) throw new Error(`Global LOLA raster failed to load (${res.status})`);
  const bitmap = await createImageBitmap(await res.blob(), 0, row0, LOLA.width, rows, {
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
  // [1 2 1] separable smoothing: removes the quantisation staircase, keeps the relief.
  const tmp = new Float32Array(raw.length);
  const w = LOLA.width;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < w; c += 1) {
      const l = raw[r * w + ((c - 1 + w) % w)], m = raw[r * w + c], rr = raw[r * w + ((c + 1) % w)];
      tmp[r * w + c] = (l + 2 * m + rr) / 4;
    }
  }
  const data = new Float32Array(raw.length);
  for (let r = 0; r < rows; r += 1) {
    const up = Math.max(0, r - 1), dn = Math.min(rows - 1, r + 1);
    for (let c = 0; c < w; c += 1) data[r * w + c] = (tmp[up * w + c] + 2 * tmp[r * w + c] + tmp[dn * w + c]) / 4;
  }
  return { row0, rows, data };
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number) {
  return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
}

function heightAt(band: GlobalBand, latDeg: number, lonDeg: number): number {
  const x = (lonDeg + 180) * LOLA.pixelsPerDegree - 0.5;
  const y = (90 - latDeg) * LOLA.pixelsPerDegree - 0.5 - band.row0;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const w = LOLA.width;
  const at = (r: number, c: number) => band.data[Math.max(0, Math.min(band.rows - 1, r)) * w + (((c % w) + w) % w)];
  const row = (r: number) => catmullRom(at(r, x0 - 1), at(r, x0), at(r, x0 + 1), at(r, x0 + 2), fx);
  return catmullRom(row(y0 - 1), row(y0), row(y0 + 1), row(y0 + 2), fy);
}

/* ---------- procedural crater field (visual detail below the DEM's resolution) ---------- */

interface Crater { east: number; north: number; r: number; depth: number; rim: number }

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/**
 * Deterministic per site (seeded by its id), so every site gets its own field. Sizes follow the
 * lunar production function, N(>D) ~ D^-2; fresh bowls are ~0.2 D deep with a raised rim. The
 * lander pad (60 m around the centre) is kept clear. Only used where the DEM is coarser than the
 * craters it adds (the LOLA sites), never on the 5 m DTMs.
 */
function craterField(siteId: string, extentM: number, count: number, rMin: number, rMax: number, keepClearM = 60): Crater[] {
  let seed = hashSeed(siteId) || 1;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const out: Crater[] = [];
  while (out.length < count) {
    const u = random();
    const r = rMin / Math.sqrt(1 - u * (1 - (rMin / rMax) ** 2));
    const east = (random() - 0.5) * extentM;
    const north = (random() - 0.5) * extentM;
    if (Math.hypot(east, north) < keepClearM + r * 2.4) continue;
    const fresh = random();
    out.push({ east, north, r, depth: r * (0.12 + 0.28 * fresh), rim: r * (0.02 + 0.06 * fresh) });
  }
  return out;
}

function addCraters(tile: TerrainTile, craters: Crater[]): TerrainTile {
  const { width: w, height: hgt, extentM, heights } = tile;
  const step = extentM / (w - 1);
  for (const c of craters) {
    const reach = c.r * 2.4;
    const c0 = Math.max(0, Math.floor((c.east - reach + extentM / 2) / step));
    const c1 = Math.min(w - 1, Math.ceil((c.east + reach + extentM / 2) / step));
    const r0 = Math.max(0, Math.floor((extentM / 2 - (c.north + reach)) / step));
    const r1 = Math.min(hgt - 1, Math.ceil((extentM / 2 - (c.north - reach)) / step));
    for (let row = r0; row <= r1; row += 1) {
      const dy = extentM / 2 - row * step - c.north;
      for (let col = c0; col <= c1; col += 1) {
        const dx = -extentM / 2 + col * step - c.east;
        const x = Math.sqrt(dx * dx + dy * dy) / c.r;
        if (x > 2.4) continue;
        heights[row * w + col] += x < 1
          ? -c.depth * (1 - x * x) + c.rim * x ** 6
          : c.rim * Math.exp(-(((x - 1) / 0.35) ** 2)) * (1 - (x - 1) / 1.4);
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
      label: "Site 04 DTM 5 m · 50 m ring to 12 km · LOLA beyond",
    };
  }

  return {
    // 10 m vertices; relief from LOLA, craters below its 1.9 km pixel added procedurally.
    near: addCraters(globalTile(band, site, 4000, 401), craterField(site.id, 4000, 700, 14, 260)),
    mid: addCraters(globalTile(band, site, FAR_EXTENT_M, 241), craterField(`${site.id}:mid`, FAR_EXTENT_M, 220, 380, 2600, 2900)),
    label: "LOLA global DEM 16 px/deg (~1.9 km/px) · procedural craters < 2 km",
  };
}
