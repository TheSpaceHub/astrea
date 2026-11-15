/**
 * Point-to-point Earth launch pad -> exact lunar landing site trajectory solver (ECI_J2000).
 * Mirror of services/api/app/core/launch_windows.py + targeting.py + trajectory_solver.py
 * so the web app computes targeted 5-leg transfers offline and online alike.
 */
import bodiesFixture from "../fixtures/bodies.response.json";
import {
  AU_KM,
  EARTH_RADIUS_KM,
  MOON_RADIUS_KM,
  latLonToMoonFixed,
  type Vec3,
} from "./conventions";
import type {
  BodiesRequest,
  BodiesResponse,
  EphemerisRequest,
  EphemerisResponse,
  TrajectoryRequest,
  TrajectoryResponse,
} from "./schemas";

type TrajectoryEvent = TrajectoryResponse["events"][number];

const MU_E = 398_600.4418;
const MU_M = 4902.800066;
const SUN_RADIUS_KM = 695_700.0;
const F_EARTH = 1 / 298.257223563;
const OMEGA_EARTH = 7.2921159e-5;
const G0_KM_S2 = 9.80665e-3;
const J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0);
const MAX_EPH_SAMPLES = 5000;

export type QuatXYZW = [number, number, number, number];

/* ---------- spacecraft specs (mirrors packages/catalog/src/spacecraft.json) ---------- */

interface CraftSpec {
  dryMassKg: number;
  propellantMassKg: number;
  ispS: number;
}

const SPACECRAFT_SPECS: Record<string, CraftSpec> = {
  "starship-hls": { dryMassKg: 85000, propellantMassKg: 1200000, ispS: 380 },
  "apollo-lm-eagle": { dryMassKg: 4280, propellantMassKg: 10860, ispS: 311 },
  "blue-moon-mk2": { dryMassKg: 16000, propellantMassKg: 29000, ispS: 450 },
  "nova-c-odysseus": { dryMassKg: 675, propellantMassKg: 1230, ispS: 316 },
  "chandrayaan-vikram": { dryMassKg: 626, propellantMassKg: 1126, ispS: 305 },
  "lanyue-lander": { dryMassKg: 7000, propellantMassKg: 19000, ispS: 325 },
  "placeholder-lander": { dryMassKg: 2000, propellantMassKg: 6000, ispS: 320 },
  "placeholder-small-lander": { dryMassKg: 700, propellantMassKg: 1200, ispS: 310 },
};

/* ---------- vector & rotation helpers ---------- */

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function norm(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function unit(v: Vec3): Vec3 {
  const n = norm(v);
  if (n < 1e-15) return [1, 0, 0];
  return [v[0] / n, v[1] / n, v[2] / n];
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scale(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function rodrigues(v: Vec3, k: Vec3, angRad: number): Vec3 {
  const c = Math.cos(angRad);
  const s = Math.sin(angRad);
  const kxv = cross(k, v);
  const kdv = dot(k, v) * (1 - c);
  return [
    v[0] * c + kxv[0] * s + k[0] * kdv,
    v[1] * c + kxv[1] * s + k[1] * kdv,
    v[2] * c + kxv[2] * s + k[2] * kdv,
  ];
}

function normQuat(q: QuatXYZW): QuatXYZW {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

function conjQuat(q: QuatXYZW): QuatXYZW {
  return [-q[0], -q[1], -q[2], q[3]];
}

function quatFromBasis(cx: Vec3, cy: Vec3, cz: Vec3): QuatXYZW {
  const [m00, m10, m20] = cx;
  const [m01, m11, m21] = cy;
  const [m02, m12, m22] = cz;
  const tr = m00 + m11 + m22;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    return normQuat([(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s]);
  }
  if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    return normQuat([0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]);
  }
  if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    return normQuat([(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]);
  }
  const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
  return normQuat([(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]);
}

/** Rotate vector v by unit quaternion q = [x, y, z, w]. */
export function quatRotateVec(q: QuatXYZW, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const r00 = 1 - 2 * (y * y + z * z);
  const r01 = 2 * (x * y - z * w);
  const r02 = 2 * (x * z + y * w);
  const r10 = 2 * (x * y + z * w);
  const r11 = 1 - 2 * (x * x + z * z);
  const r12 = 2 * (y * z - x * w);
  const r20 = 2 * (x * z - y * w);
  const r21 = 2 * (y * z + x * w);
  const r22 = 1 - 2 * (x * x + y * y);
  return [
    r00 * v[0] + r01 * v[1] + r02 * v[2],
    r10 * v[0] + r11 * v[1] + r12 * v[2],
    r20 * v[0] + r21 * v[1] + r22 * v[2],
  ];
}

function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function formatUtcMs(tMs: number): string {
  const s = Math.round(tMs / 1000) * 1000;
  return new Date(s).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/* ---------- Natural cubic spline over DE440 fixture samples ---------- */

interface NaturalSpline1D {
  x: Float64Array;
  a: Float64Array;
  b: Float64Array;
  c: Float64Array;
  d: Float64Array;
}

function buildNaturalSpline(xs: Float64Array, ys: Float64Array): NaturalSpline1D {
  const n = xs.length;
  const a = new Float64Array(ys);
  const b = new Float64Array(n);
  const d = new Float64Array(n);
  const h = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) h[i] = xs[i + 1] - xs[i];

  const alpha = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) {
    alpha[i] = (3 / h[i]) * (a[i + 1] - a[i]) - (3 / h[i - 1]) * (a[i] - a[i - 1]);
  }

  const c = new Float64Array(n);
  const l = new Float64Array(n);
  const mu = new Float64Array(n);
  const z = new Float64Array(n);
  l[0] = 1;

  for (let i = 1; i < n - 1; i++) {
    l[i] = 2 * (xs[i + 1] - xs[i - 1]) - h[i - 1] * mu[i - 1];
    mu[i] = h[i] / l[i];
    z[i] = (alpha[i] - h[i - 1] * z[i - 1]) / l[i];
  }
  l[n - 1] = 1;

  for (let j = n - 2; j >= 0; j--) {
    c[j] = z[j] - mu[j] * c[j + 1];
    b[j] = (a[j + 1] - a[j]) / h[j] - (h[j] * (c[j + 1] + 2 * c[j])) / 3;
    d[j] = (c[j + 1] - c[j]) / (3 * h[j]);
  }

  return { x: xs, a, b, c, d };
}

function findSegment(xs: Float64Array, t: number): number {
  const n = xs.length;
  if (t <= xs[0]) return 0;
  if (t >= xs[n - 1]) return n - 2;
  let lo = 0;
  let hi = n - 2;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t < xs[mid]) hi = mid - 1;
    else if (t > xs[mid + 1]) lo = mid + 1;
    else return mid;
  }
  return Math.max(0, Math.min(n - 2, lo));
}

function evalSplineVal(sp: NaturalSpline1D, t: number): number {
  const i = findSegment(sp.x, t);
  const dt = t - sp.x[i];
  return sp.a[i] + sp.b[i] * dt + sp.c[i] * dt * dt + sp.d[i] * dt * dt * dt;
}

function evalSplineDeriv(sp: NaturalSpline1D, t: number): number {
  const i = findSegment(sp.x, t);
  const dt = t - sp.x[i];
  return sp.b[i] + 2 * sp.c[i] * dt + 3 * sp.d[i] * dt * dt;
}

interface MoonSplineTable {
  t0Ms: number;
  tMaxS: number;
  px: NaturalSpline1D;
  py: NaturalSpline1D;
  pz: NaturalSpline1D;
  sx: NaturalSpline1D;
  sy: NaturalSpline1D;
  sz: NaturalSpline1D;
  qx: NaturalSpline1D;
  qy: NaturalSpline1D;
  qz: NaturalSpline1D;
  qw: NaturalSpline1D;
}

let cachedTable: MoonSplineTable | null = null;

function getMoonTable(): MoonSplineTable {
  if (cachedTable) return cachedTable;
  const samples = bodiesFixture.samples;
  const n = samples.length;
  const t0Ms = Date.parse(samples[0].utc);
  const ts = new Float64Array(n);
  const pxs = new Float64Array(n);
  const pys = new Float64Array(n);
  const pzs = new Float64Array(n);
  const sxs = new Float64Array(n);
  const sys = new Float64Array(n);
  const szs = new Float64Array(n);
  const qxs = new Float64Array(n);
  const qys = new Float64Array(n);
  const qzs = new Float64Array(n);
  const qws = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    ts[i] = (Date.parse(samples[i].utc) - t0Ms) / 1000;
    pxs[i] = samples[i].moonPosKm[0];
    pys[i] = samples[i].moonPosKm[1];
    pzs[i] = samples[i].moonPosKm[2];
    sxs[i] = samples[i].sunPosKm[0];
    sys[i] = samples[i].sunPosKm[1];
    szs[i] = samples[i].sunPosKm[2];
    let qx = samples[i].moonQuat[0];
    let qy = samples[i].moonQuat[1];
    let qz = samples[i].moonQuat[2];
    let qw = samples[i].moonQuat[3];
    if (i > 0 && qx * qxs[i - 1] + qy * qys[i - 1] + qz * qzs[i - 1] + qw * qws[i - 1] < 0) {
      qx = -qx;
      qy = -qy;
      qz = -qz;
      qw = -qw;
    }
    qxs[i] = qx;
    qys[i] = qy;
    qzs[i] = qz;
    qws[i] = qw;
  }

  const px = buildNaturalSpline(ts, pxs);
  const py = buildNaturalSpline(ts, pys);
  const pz = buildNaturalSpline(ts, pzs);
  const sx = buildNaturalSpline(ts, sxs);
  const sy = buildNaturalSpline(ts, sys);
  const sz = buildNaturalSpline(ts, szs);
  const tMaxS = ts[n - 1];

  cachedTable = {
    t0Ms,
    tMaxS,
    px,
    py,
    pz,
    sx,
    sy,
    sz,
    qx: buildNaturalSpline(ts, qxs),
    qy: buildNaturalSpline(ts, qys),
    qz: buildNaturalSpline(ts, qzs),
    qw: buildNaturalSpline(ts, qws),
  };
  return cachedTable;
}

export interface MoonEphemerisState {
  moonPosKm: Vec3;
  moonVelKmS: Vec3;
  moonQuat: QuatXYZW;
}

export interface BodiesEphemerisState extends MoonEphemerisState {
  sunPosKm: Vec3;
}

function rotXEcl(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c];
}

function rotZEcl(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
}

function almanacPosEciAtMs(tMs: number): { moonPosKm: Vec3; sunPosKm: Vec3; moonQuat: QuatXYZW } {
  const DEG = Math.PI / 180;
  const tDays = (tMs - J2000_MS) / 86_400_000;
  const T_c = tDays / 36525;
  const eps = (23.4393 - 0.013 * T_c) * DEG;

  // Astronomical Almanac low-precision Sun (ecliptic -> ECI J2000)
  const g = (357.529 + 0.98560028 * tDays) * DEG;
  const sunLon = (((280.459 + 0.98564736 * tDays + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) % 360) + 360) % 360;
  const sunR = (1.00014 - 0.01671 * Math.cos(g) - 0.00014 * Math.cos(2 * g)) * AU_KM;
  const sunEcl: Vec3 = [sunR * Math.cos(sunLon * DEG), sunR * Math.sin(sunLon * DEG), 0];
  const sunPosKm = rotXEcl(sunEcl, eps);

  // Astronomical Almanac + periodic terms Moon (ecliptic -> ECI J2000)
  const Lm = 218.3164477 + 13.17639648 * tDays;
  const Mm = (134.9633964 + 13.06499295 * tDays) * DEG;
  const F = 93.272095 + 13.22935024 * tDays;
  const D = (297.8501921 + 12.19074912 * tDays) * DEG;
  const Fr = F * DEG;
  const lon =
    Lm +
    6.289 * Math.sin(Mm) +
    1.274 * Math.sin(2 * D - Mm) +
    0.658 * Math.sin(2 * D) +
    0.214 * Math.sin(2 * Mm) -
    0.186 * Math.sin(g) -
    0.114 * Math.sin(2 * Fr);
  const lat =
    5.128 * Math.sin(Fr) +
    0.281 * Math.sin(Mm + Fr) +
    0.278 * Math.sin(Mm - Fr) +
    0.173 * Math.sin(2 * D - Fr);
  const dist =
    385000.56 -
    20905.36 * Math.cos(Mm) -
    3699.11 * Math.cos(2 * D - Mm) -
    2955.97 * Math.cos(2 * D) -
    569.93 * Math.cos(2 * Mm);
  const cl = Math.cos(lat * DEG);
  const moonEcl: Vec3 = [
    dist * cl * Math.cos(lon * DEG),
    dist * cl * Math.sin(lon * DEG),
    dist * Math.sin(lat * DEG),
  ];
  const moonPosKm = rotXEcl(moonEcl, eps);

  // Cassini's laws orientation MOON_ME -> ECI J2000
  const node = (Lm - F) * DEG;
  const I = 1.543 * DEG;
  const ax = (v: Vec3) => rotXEcl(rotZEcl(rotXEcl(rotZEcl(v, Fr), I), node + Math.PI), eps);
  const moonQuat = quatFromBasis(ax([1, 0, 0]), ax([0, 1, 0]), ax([0, 0, 1]));

  return { moonPosKm, sunPosKm, moonQuat };
}

/**
 * Evaluate DE440 Moon & Sun ECI state (km, km/s, MOON_ME -> J2000 quaternion) at any UTC ms.
 * Uses exact cubic splines inside the DE440 fixture span and Astronomical Almanac + Cassini's laws outside.
 */
export function evalBodiesAtUtcMs(tMs: number): BodiesEphemerisState {
  const tbl = getMoonTable();
  const tS = (tMs - tbl.t0Ms) / 1000;
  if (tS >= 0 && tS <= tbl.tMaxS) {
    return {
      moonPosKm: [evalSplineVal(tbl.px, tS), evalSplineVal(tbl.py, tS), evalSplineVal(tbl.pz, tS)],
      moonVelKmS: [evalSplineDeriv(tbl.px, tS), evalSplineDeriv(tbl.py, tS), evalSplineDeriv(tbl.pz, tS)],
      sunPosKm: [evalSplineVal(tbl.sx, tS), evalSplineVal(tbl.sy, tS), evalSplineVal(tbl.sz, tS)],
      moonQuat: normQuat([
        evalSplineVal(tbl.qx, tS),
        evalSplineVal(tbl.qy, tS),
        evalSplineVal(tbl.qz, tS),
        evalSplineVal(tbl.qw, tS),
      ]),
    };
  }

  const cur = almanacPosEciAtMs(tMs);
  const prev = almanacPosEciAtMs(tMs - 10_000).moonPosKm;
  const next = almanacPosEciAtMs(tMs + 10_000).moonPosKm;
  return {
    moonPosKm: cur.moonPosKm,
    moonVelKmS: scale(sub(next, prev), 1 / 20),
    sunPosKm: cur.sunPosKm,
    moonQuat: cur.moonQuat,
  };
}

/**
 * Evaluate DE440 Moon ECI position (km), velocity (km/s), and MOON_ME -> J2000 quaternion
 * at any UTC timestamp in milliseconds.
 */
export function evalMoonAtUtcMs(tMs: number): MoonEphemerisState {
  const { moonPosKm, moonVelKmS, moonQuat } = evalBodiesAtUtcMs(tMs);
  return { moonPosKm, moonVelKmS, moonQuat };
}

/** Convenience ISO-UTC wrapper around `evalMoonAtUtcMs`. */
export function evalMoonAtUtc(utcIso: string): MoonEphemerisState {
  return evalMoonAtUtcMs(Date.parse(utcIso));
}

/** Offline/browser solver mirror of `services/api/app/core/bodies.py`. */
export function solveBodies(req: BodiesRequest): BodiesResponse {
  return {
    frame: "ECI_J2000",
    samples: req.utc.map((utc) => {
      const b = evalBodiesAtUtcMs(Date.parse(utc));
      return {
        utc,
        moonPosKm: [round(b.moonPosKm[0], 3), round(b.moonPosKm[1], 3), round(b.moonPosKm[2], 3)],
        sunPosKm: [round(b.sunPosKm[0], 1), round(b.sunPosKm[1], 1), round(b.sunPosKm[2], 1)],
        moonQuat: [
          round(b.moonQuat[0], 6),
          round(b.moonQuat[1], 6),
          round(b.moonQuat[2], 6),
          round(b.moonQuat[3], 6),
        ],
      };
    }),
  };
}

function semiDiameterDeg(radiusKm: number, rangeKm: number): number {
  if (rangeKm <= radiusKm) return 90.0;
  return (Math.asin(Math.min(1, radiusKm / rangeKm)) * 180) / Math.PI;
}

/** Offline/browser solver mirror of `services/api/app/core/ephemeris.py` for any catalog site and date range. */
export function solveEphemeris(req: EphemerisRequest): EphemerisResponse {
  const startMs = Date.parse(req.startUtc);
  const endMs = Date.parse(req.endUtc);
  const stepMs = Math.max(1, req.stepMinutes) * 60_000;
  const heightM = req.heightM ?? 0;
  const lat = (req.site.latDeg * Math.PI) / 180;
  const lon = (req.site.lonDeg * Math.PI) / 180;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);

  const up: Vec3 = [cosLat * cosLon, cosLat * sinLon, sinLat];
  const east: Vec3 = [-sinLon, cosLon, 0];
  const north: Vec3 = [-sinLat * cosLon, -sinLat * sinLon, cosLat];
  const siteFixed = latLonToMoonFixed(req.site.latDeg, req.site.lonDeg, heightM);

  const observeFrom = (vecFromMoonMe: Vec3, radiusKm: number) => {
    const rel = sub(vecFromMoonMe, siteFixed);
    const rangeKm = norm(rel);
    const u = unit(rel);
    const azDeg = (((Math.atan2(dot(u, east), dot(u, north)) * 180) / Math.PI) + 360) % 360;
    const elDeg = (Math.asin(Math.max(-1, Math.min(1, dot(u, up)))) * 180) / Math.PI;
    const visible = elDeg + semiDiameterDeg(radiusKm, rangeKm) > 0;
    return {
      azDeg: round(azDeg, 3),
      elDeg: round(elDeg, 3),
      rangeKm: round(rangeKm, 3),
      visible,
    };
  };

  const samples: EphemerisResponse["samples"] = [];
  for (let tMs = startMs; tMs <= endMs + 1 && samples.length < MAX_EPH_SAMPLES; tMs += stepMs) {
    const b = evalBodiesAtUtcMs(tMs);
    const qInv = conjQuat(b.moonQuat);
    const sunFromMoonMe = quatRotateVec(qInv, sub(b.sunPosKm, b.moonPosKm));
    const earthFromMoonMe = quatRotateVec(qInv, scale(b.moonPosKm, -1));
    samples.push({
      utc: formatUtcMs(tMs),
      sun: observeFrom(sunFromMoonMe, SUN_RADIUS_KM),
      earth: observeFrom(earthFromMoonMe, EARTH_RADIUS_KM),
    });
  }

  let nextSunsetUtc: string | null = null;
  let nextEarthsetUtc: string | null = null;
  let sunUpCount = 0;
  let earthUpCount = 0;
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].sun.visible) sunUpCount++;
    if (samples[i].earth.visible) earthUpCount++;
    if (i > 0) {
      if (!nextSunsetUtc && samples[i - 1].sun.visible && !samples[i].sun.visible) {
        nextSunsetUtc = samples[i].utc;
      }
      if (!nextEarthsetUtc && samples[i - 1].earth.visible && !samples[i].earth.visible) {
        nextEarthsetUtc = samples[i].utc;
      }
    }
  }
  const denom = Math.max(1, samples.length);

  return {
    site: req.site,
    samples,
    horizon: null,
    summary: {
      sunlitFraction: round(sunUpCount / denom, 4),
      earthVisibleFraction: round(earthUpCount / denom, 4),
      nextSunsetUtc,
      nextEarthsetUtc,
    },
  };
}

function moonSiteRelKm(latDeg: number, lonDeg: number, heightM: number, tMs: number): Vec3 {
  const fixed = latLonToMoonFixed(latDeg, lonDeg, heightM);
  const { moonQuat } = evalMoonAtUtcMs(tMs);
  return quatRotateVec(moonQuat, fixed);
}

/* ---------- Earth pad geometry & launch windows (matches launch_windows.py) ---------- */

/** Greenwich Mean Sidereal Time (radians) from UT1/UTC epoch. */
export function gmstRad(tMs: number): number {
  const d = (tMs - J2000_MS) / 86_400_000;
  const deg = (((280.46061837 + 360.98564736629 * d) % 360) + 360) % 360;
  return (deg * Math.PI) / 180;
}

/** Unit vector from Earth's centre to a geodetic site in ECI_J2000. */
export function siteEciUnit(latDeg: number, lonDeg: number, tMs: number): Vec3 {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const e2 = F_EARTH * (2 - F_EARTH);
  const n = EARTH_RADIUS_KM / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  const x = n * Math.cos(lat) * Math.cos(lon);
  const y = n * Math.cos(lat) * Math.sin(lon);
  const z = n * (1 - e2) * Math.sin(lat);
  const g = gmstRad(tMs);
  const cg = Math.cos(g);
  const sg = Math.sin(g);
  return unit([x * cg - y * sg, x * sg + y * cg, z]);
}

/** Geodetic site position on Earth's surface (km, ECI_J2000) at ISO UTC time. */
export function earthSiteEciKm(latDeg: number, lonDeg: number, utcIso: string): Vec3 {
  return scale(siteEciUnit(latDeg, lonDeg, Date.parse(utcIso)), EARTH_RADIUS_KM);
}

interface LaunchOptions {
  lunarOrbitStayH: number;
  transferDays: number;
  transferToleranceH: number;
  azimuthMinDeg: number;
  azimuthMaxDeg: number;
  parkingAltitudeKm: number;
  ascentMin: number;
  ascentDownrangeDeg: number;
  coastMinH: number;
  coastMaxH: number;
  scanStepMinutes: number;
}

const DEFAULT_LW_OPTS: LaunchOptions = {
  lunarOrbitStayH: 24.0,
  transferDays: 3.0,
  transferToleranceH: 6.0,
  azimuthMinDeg: 35.0,
  azimuthMaxDeg: 120.0,
  parkingAltitudeKm: 185.0,
  ascentMin: 12.0,
  ascentDownrangeDeg: 15.0,
  coastMinH: 1.5,
  coastMaxH: 4.5,
  scanStepMinutes: 1.0,
};

interface LaunchState {
  siteU: Vec3;
  normal: Vec3;
  azimuthDeg: number;
  inclinationDeg: number;
  coastS: number;
  tliMs: number;
  tliU: Vec3;
}

export interface LaunchWindow {
  openUtc: string;
  closeUtc: string;
  bestUtc: string;
  azimuthDeg: number;
  inclinationDeg: number;
  tliUtc: string;
  parkingCoastH: number;
  transferH: number;
}

export interface LaunchOpportunity {
  landingUtc: string;
  arrivalUtc: string;
  nominalTliUtc: string;
  moonRaDeg: number;
  moonDecDeg: number;
  moonRangeKm: number;
  tliDeltaVKmS: number;
  lunarOrbitInclinationMinDeg: number;
  freeReturnPossible: boolean;
  windows: LaunchWindow[];
}

function planeThrough(siteU: Vec3, moonU: Vec3): { normal: Vec3; azDeg: number; incDeg: number } | null {
  let n = cross(siteU, moonU);
  if (dot(n, n) < 1e-12) return null;
  n = unit(n);
  if (n[2] < 0) n = scale(n, -1);
  const vel = cross(n, siteU);
  const east = unit(cross([0, 0, 1], siteU));
  const north = cross(siteU, east);
  const azDeg = ((Math.atan2(dot(vel, east), dot(vel, north)) * 180) / Math.PI + 360) % 360;
  const incDeg = (Math.acos(Math.max(-1, Math.min(1, n[2]))) * 180) / Math.PI;
  return { normal: n, azDeg, incDeg };
}

function computeTliDeltaVKmS(parkingAltitudeKm: number, apogeeKm: number): number {
  const r0 = EARTH_RADIUS_KM + parkingAltitudeKm;
  const vCirc = Math.sqrt(MU_E / r0);
  const vPeri = Math.sqrt(MU_E * (2 / r0 - 2 / (r0 + apogeeKm)));
  return vPeri - vCirc;
}

function computeLaunchState(
  launchLatDeg: number,
  launchLonDeg: number,
  moonU: Vec3,
  tMs: number,
  o: LaunchOptions,
  ignoreAzLimit = false,
): LaunchState | null {
  const siteU = siteEciUnit(launchLatDeg, launchLonDeg, tMs);
  const p = planeThrough(siteU, moonU);
  if (!p) return null;
  if (!ignoreAzLimit && (p.azDeg < o.azimuthMinDeg || p.azDeg > o.azimuthMaxDeg)) return null;

  const tliDir = scale(moonU, -1);
  const rPark = EARTH_RADIUS_KM + o.parkingAltitudeKm;
  const omega = Math.sqrt(MU_E / (rPark * rPark * rPark));
  const insertion = rodrigues(siteU, p.normal, (o.ascentDownrangeDeg * Math.PI) / 180);
  const theta =
    ((Math.atan2(dot(p.normal, cross(insertion, tliDir)), dot(insertion, tliDir)) % (2 * Math.PI)) +
      2 * Math.PI) %
    (2 * Math.PI);
  let coastS = theta / omega;
  const lapS = (2 * Math.PI) / omega;
  while (coastS < o.coastMinH * 3600) coastS += lapS;
  if (coastS > o.coastMaxH * 3600) {
    if (!ignoreAzLimit) return null;
    while (coastS > o.coastMaxH * 3600 + lapS) coastS -= lapS;
  }
  const tliMs = tMs + o.ascentMin * 60_000 + coastS * 1000;
  return {
    siteU,
    normal: p.normal,
    azimuthDeg: p.azDeg,
    inclinationDeg: p.incDeg,
    coastS,
    tliMs,
    tliU: rodrigues(insertion, p.normal, omega * coastS),
  };
}

function selectLaunchMinute(
  launchLatDeg: number,
  launchLonDeg: number,
  departureMs: number,
  o: LaunchOptions,
): { launchMs: number; arrivalGuessMs: number; st: LaunchState; tliDvGuessKmS: number } {
  const landingGuessMs = departureMs + (3 + o.transferDays * 24 + o.lunarOrbitStayH) * 3600_000;
  const arrivalGuessMs = landingGuessMs - o.lunarOrbitStayH * 3600_000;
  const nominalTliMs = arrivalGuessMs - o.transferDays * 86_400_000;
  const moonArrival = evalMoonAtUtcMs(arrivalGuessMs).moonPosKm;
  const moonR = norm(moonArrival);
  const mu = unit(moonArrival);

  const tolMs = o.transferToleranceH * 3600_000;
  const ascentMs = o.ascentMin * 60_000;
  const t0Ms = nominalTliMs - tolMs - ascentMs - o.coastMaxH * 3600_000;
  const t1Ms = nominalTliMs + tolMs - ascentMs - o.coastMinH * 3600_000;
  const stepMs = o.scanStepMinutes * 60_000;

  const valid: { tMs: number; st: LaunchState }[] = [];
  for (let tMs = t0Ms; tMs <= t1Ms + 1; tMs += stepMs) {
    const st = computeLaunchState(launchLatDeg, launchLonDeg, mu, tMs, o, false);
    if (st && Math.abs(st.tliMs - nominalTliMs) <= tolMs) {
      valid.push({ tMs, st });
    }
  }

  let chosen: { tMs: number; st: LaunchState } | null = null;
  if (valid.length > 0) {
    // Group contiguous minutes and take azimuth closest to 90 deg, matching windows_for_landing.
    const groups: { tMs: number; st: LaunchState }[][] = [];
    for (const item of valid) {
      const lastGroup = groups[groups.length - 1];
      if (!lastGroup || item.tMs - lastGroup[lastGroup.length - 1].tMs > stepMs * 1.5) {
        groups.push([item]);
      } else {
        lastGroup.push(item);
      }
    }
    const windowBests = groups.map((g) =>
      g.reduce((best, cur) => (Math.abs(cur.st.azimuthDeg - 90) < Math.abs(best.st.azimuthDeg - 90) ? cur : best)),
    );
    chosen = windowBests.reduce((best, cur) =>
      Math.abs(cur.tMs - departureMs) < Math.abs(best.tMs - departureMs) ? cur : best,
    );
  } else {
    // Widen scan across a full sidereal day if a pad/date falls outside nominal 12h window.
    let bestCost = Infinity;
    for (let dtMs = -12 * 3600_000; dtMs <= 12 * 3600_000; dtMs += 300_000) {
      const tMs = departureMs + dtMs;
      const st = computeLaunchState(launchLatDeg, launchLonDeg, mu, tMs, o, true);
      if (st) {
        const cost = Math.abs(st.azimuthDeg - 90) + Math.abs(dtMs) / 7_200_000;
        if (cost < bestCost) {
          bestCost = cost;
          chosen = { tMs, st };
        }
      }
    }
  }

  const finalLaunch = chosen ?? {
    tMs: departureMs,
    st: computeLaunchState(launchLatDeg, launchLonDeg, mu, departureMs, o, true)!,
  };
  const r0 = EARTH_RADIUS_KM + o.parkingAltitudeKm;
  const vCirc = Math.sqrt(MU_E / r0);
  const vPeri = Math.sqrt(MU_E * (2 / r0 - 2 / (r0 + moonR)));
  return {
    launchMs: finalLaunch.tMs,
    arrivalGuessMs,
    st: finalLaunch.st,
    tliDvGuessKmS: vPeri - vCirc,
  };
}

/**
 * Find Earth launch windows for a chosen lunar landing site and landing UTC time
 * (mirrors `services/api/app/core/launch_windows.py::windows_for_landing`).
 */
export function findLaunchWindows(
  launch: { latDeg: number; lonDeg: number },
  landing: { latDeg: number; lonDeg: number },
  landingUtc: string,
): LaunchOpportunity {
  const o = DEFAULT_LW_OPTS;
  const landingMs = Date.parse(landingUtc);
  const arrivalMs = landingMs - o.lunarOrbitStayH * 3_600_000;
  const nominalTliMs = arrivalMs - o.transferDays * 86_400_000;

  const moonArrival = evalMoonAtUtcMs(arrivalMs).moonPosKm;
  const moonRangeKm = norm(moonArrival);
  const mu = unit(moonArrival);

  const tolMs = o.transferToleranceH * 3_600_000;
  const ascentMs = o.ascentMin * 60_000;
  const t0Ms = nominalTliMs - tolMs - ascentMs - o.coastMaxH * 3_600_000;
  const t1Ms = nominalTliMs + tolMs - ascentMs - o.coastMinH * 3_600_000;
  const stepMs = o.scanStepMinutes * 60_000;

  const valid: { tMs: number; st: LaunchState }[] = [];
  for (let tMs = t0Ms; tMs <= t1Ms + 1; tMs += stepMs) {
    const st = computeLaunchState(launch.latDeg, launch.lonDeg, mu, tMs, o, false);
    if (st && Math.abs(st.tliMs - nominalTliMs) <= tolMs) {
      valid.push({ tMs, st });
    }
  }

  const windows: LaunchWindow[] = [];
  let group: { tMs: number; st: LaunchState }[] = [];
  const flushGroup = () => {
    if (group.length === 0) return;
    const best = group.reduce((b, cur) =>
      Math.abs(cur.st.azimuthDeg - 90) < Math.abs(b.st.azimuthDeg - 90) ? cur : b,
    );
    windows.push({
      openUtc: formatUtcMs(group[0].tMs),
      closeUtc: formatUtcMs(group[group.length - 1].tMs),
      bestUtc: formatUtcMs(best.tMs),
      azimuthDeg: round(best.st.azimuthDeg, 2),
      inclinationDeg: round(best.st.inclinationDeg, 2),
      tliUtc: formatUtcMs(best.st.tliMs),
      parkingCoastH: round(best.st.coastS / 3600, 4),
      transferH: round((arrivalMs - best.st.tliMs) / 3_600_000, 2),
    });
    group = [];
  };

  for (const item of valid) {
    if (group.length === 0 || item.tMs - group[group.length - 1].tMs <= stepMs * 1.5) {
      group.push(item);
    } else {
      flushGroup();
      group = [item];
    }
  }
  flushGroup();

  if (windows.length === 0) {
    const depGuessMs = arrivalMs - (o.transferDays * 24 + 3) * 3_600_000;
    const picked = selectLaunchMinute(launch.latDeg, launch.lonDeg, depGuessMs, o);
    const tIso = formatUtcMs(picked.launchMs);
    windows.push({
      openUtc: tIso,
      closeUtc: tIso,
      bestUtc: tIso,
      azimuthDeg: round(picked.st.azimuthDeg, 2),
      inclinationDeg: round(picked.st.inclinationDeg, 2),
      tliUtc: formatUtcMs(picked.st.tliMs),
      parkingCoastH: round(picked.st.coastS / 3600, 4),
      transferH: round((arrivalMs - picked.st.tliMs) / 3_600_000, 2),
    });
  }

  const moonRaDeg = round((((Math.atan2(mu[1], mu[0]) * 180) / Math.PI) % 360 + 360) % 360, 3);
  const moonDecDeg = round((Math.asin(Math.max(-1, Math.min(1, mu[2]))) * 180) / Math.PI, 3);

  return {
    landingUtc: formatUtcMs(landingMs),
    arrivalUtc: formatUtcMs(arrivalMs),
    nominalTliUtc: formatUtcMs(nominalTliMs),
    moonRaDeg,
    moonDecDeg,
    moonRangeKm: round(moonRangeKm, 1),
    tliDeltaVKmS: round(computeTliDeltaVKmS(o.parkingAltitudeKm, moonRangeKm), 3),
    lunarOrbitInclinationMinDeg: round(Math.abs(landing.latDeg), 2),
    freeReturnPossible: Math.abs(landing.latDeg) <= 25.0,
    windows,
  };
}

/* ---------- Parking orbit, smooth Hermite paths, and 3-body shooting ---------- */

interface ParkingOrbit {
  normal: Vec3;
  uRef: Vec3;
  tRefS: number;
  radiusKm: number;
  omega: number;
}

function makeParkingOrbit(normal: Vec3, uRef: Vec3, tRefS: number, radiusKm: number): ParkingOrbit {
  return {
    normal,
    uRef,
    tRefS,
    radiusKm,
    omega: Math.sqrt(MU_E / (radiusKm * radiusKm * radiusKm)),
  };
}

function tiltParkingOrbit(park: ParkingOrbit, padU: Vec3, angleRad: number): ParkingOrbit {
  return makeParkingOrbit(
    rodrigues(park.normal, padU, angleRad),
    rodrigues(park.uRef, padU, angleRad),
    park.tRefS,
    park.radiusKm,
  );
}

function parkingState(park: ParkingOrbit, tS: number): { pos: Vec3; vel: Vec3 } {
  const u = rodrigues(park.uRef, park.normal, park.omega * (tS - park.tRefS));
  return {
    pos: scale(u, park.radiusKm),
    vel: scale(cross(park.normal, u), park.radiusKm * park.omega),
  };
}

function launchAzimuthDeg(park: ParkingOrbit, padU: Vec3): number {
  const vel = cross(park.normal, padU);
  const east = unit(cross([0, 0, 1], padU));
  const north = cross(padU, east);
  return ((Math.atan2(dot(vel, east), dot(vel, north)) * 180) / Math.PI + 360) % 360;
}

function hermiteScalar(p0: number, p1: number, m0: number, m1: number, s: number): [number, number, number] {
  const s2 = s * s;
  const s3 = s2 * s;
  const p = (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) * p1 + (s3 - s2) * m1;
  const dp = (6 * s2 - 6 * s) * p0 + (3 * s2 - 4 * s + 1) * m0 + (-6 * s2 + 6 * s) * p1 + (3 * s2 - 2 * s) * m1;
  const ddp = (12 * s - 6) * p0 + (6 * s - 4) * m0 + (-12 * s + 6) * p1 + (6 * s - 2) * m1;
  return [p, dp, ddp];
}

function polarPath(r0: Vec3, v0: Vec3, rf: Vec3, vf: Vec3, totalS: number, n: number) {
  const k = unit(cross(r0, rf));
  const u0 = unit(r0);
  const uf = unit(rf);
  const phiF = Math.atan2(dot(cross(u0, uf), k), dot(u0, uf));
  const rho0 = norm(r0);
  const rhof = norm(rf);
  const rhod0 = dot(v0, u0);
  const rhodf = dot(vf, uf);
  const phid0 = dot(v0, cross(k, u0)) / rho0;
  const phidf = dot(vf, cross(k, uf)) / rhof;
  const z0Dot = dot(v0, k) * totalS;
  const zfDot = dot(vf, k) * totalS;

  const tau: number[] = [];
  const pos: Vec3[] = [];
  const vel: Vec3[] = [];
  const acc: Vec3[] = [];

  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * totalS;
    const s = i / (n - 1);
    const [rho, rhodS, rhoddS] = hermiteScalar(rho0, rhof, rhod0 * totalS, rhodf * totalS, s);
    const [phi, phidS, phiddS] = hermiteScalar(0, phiF, phid0 * totalS, phidf * totalS, s);
    const [z, zdS, zddS] = hermiteScalar(0, 0, z0Dot, zfDot, s);

    const rhod = rhodS / totalS;
    const rhodd = rhoddS / (totalS * totalS);
    const phid = phidS / totalS;
    const phidd = phiddS / (totalS * totalS);
    const zd = zdS / totalS;
    const zdd = zddS / (totalS * totalS);

    const u = rodrigues(u0, k, phi);
    const w = cross(k, u);
    tau.push(t);
    pos.push(add(scale(u, rho), scale(k, z)));
    vel.push(add(add(scale(u, rhod), scale(w, rho * phid)), scale(k, zd)));
    acc.push(
      add(
        add(scale(u, rhodd - rho * phid * phid), scale(w, 2 * rhod * phid + rho * phidd)),
        scale(k, zdd),
      ),
    );
  }
  return { tau, pos, vel, acc };
}

function bodyAccel(r: Vec3, tMs: number): Vec3 {
  const rNorm = norm(r);
  const r3 = rNorm * rNorm * rNorm;
  const rm = evalMoonAtUtcMs(tMs).moonPosKm;
  const rmNorm = norm(rm);
  const rm3 = rmNorm * rmNorm * rmNorm;
  const d = sub(rm, r);
  const dNorm = norm(d);
  const d3 = dNorm * dNorm * dNorm;
  return [
    (-MU_E * r[0]) / r3 + MU_M * (d[0] / d3 - rm[0] / rm3),
    (-MU_E * r[1]) / r3 + MU_M * (d[1] / d3 - rm[1] / rm3),
    (-MU_E * r[2]) / r3 + MU_M * (d[2] / d3 - rm[2] / rm3),
  ];
}

interface StateSample {
  tS: number;
  pos: Vec3;
  vel: Vec3;
}

/** Adaptive Dormand-Prince RK4(5) 3-body propagator with event detection for perilune. */
function propagate3Body(
  launchMs: number,
  t0S: number,
  r0: Vec3,
  v0: Vec3,
  tMaxS: number,
  stopAtPerilune: boolean,
  recordPath: boolean,
): { finalT: number; finalPos: Vec3; finalVel: Vec3; path: StateSample[]; foundPerilune: boolean } {
  let t = t0S;
  let r: Vec3 = [r0[0], r0[1], r0[2]];
  let v: Vec3 = [v0[0], v0[1], v0[2]];
  let h = 30.0;
  const rtol = 1e-6;
  const atolPos = 1e-3;
  const atolVel = 1e-6;
  const path: StateSample[] = recordPath ? [{ tS: t, pos: r, vel: v }] : [];

  let prevSign = -1;
  let minDist = Infinity;
  let bestState: StateSample = { tS: t, pos: r, vel: v };

  const evalSign = (ts: number, pos: Vec3, vel: Vec3) => {
    const m = evalMoonAtUtcMs(launchMs + ts * 1000);
    const rel = sub(pos, m.moonPosKm);
    const dist = norm(rel);
    if (dist < minDist) {
      minDist = dist;
      bestState = { tS: ts, pos, vel };
    }
    return dist < 1.2e5 ? dot(rel, sub(vel, m.moonVelKmS)) / Math.max(1e-6, dist) : -1;
  };

  prevSign = evalSign(t, r, v);

  for (let step = 0; step < 600 && t < tMaxS; step++) {
    if (t + h > tMaxS) h = tMaxS - t;
    if (h < 1e-4) break;

    const k1r = v;
    const k1v = bodyAccel(r, launchMs + t * 1000);

    const r2 = add(r, scale(k1r, h * 0.2));
    const v2 = add(v, scale(k1v, h * 0.2));
    const k2r = v2;
    const k2v = bodyAccel(r2, launchMs + (t + h * 0.2) * 1000);

    const r3 = add(r, add(scale(k1r, h * (3 / 40)), scale(k2r, h * (9 / 40))));
    const v3 = add(v, add(scale(k1v, h * (3 / 40)), scale(k2v, h * (9 / 40))));
    const k3r = v3;
    const k3v = bodyAccel(r3, launchMs + (t + h * 0.3) * 1000);

    const r4 = add(
      r,
      add(add(scale(k1r, h * (44 / 45)), scale(k2r, h * (-56 / 15))), scale(k3r, h * (32 / 9))),
    );
    const v4 = add(
      v,
      add(add(scale(k1v, h * (44 / 45)), scale(k2v, h * (-56 / 15))), scale(k3v, h * (32 / 9))),
    );
    const k4r = v4;
    const k4v = bodyAccel(r4, launchMs + (t + h * 0.8) * 1000);

    const r5 = add(
      r,
      add(
        add(scale(k1r, h * (19372 / 6561)), scale(k2r, h * (-25360 / 2187))),
        add(scale(k3r, h * (64448 / 6561)), scale(k4r, h * (-212 / 729))),
      ),
    );
    const v5 = add(
      v,
      add(
        add(scale(k1v, h * (19372 / 6561)), scale(k2v, h * (-25360 / 2187))),
        add(scale(k3v, h * (64448 / 6561)), scale(k4v, h * (-212 / 729))),
      ),
    );
    const k5r = v5;
    const k5v = bodyAccel(r5, launchMs + (t + h * (8 / 9)) * 1000);

    const r6 = add(
      r,
      add(
        add(scale(k1r, h * (9017 / 3168)), scale(k2r, h * (-355 / 33))),
        add(add(scale(k3r, h * (46732 / 5247)), scale(k4r, h * (49 / 176))), scale(k5r, h * (-5103 / 18656))),
      ),
    );
    const v6 = add(
      v,
      add(
        add(scale(k1v, h * (9017 / 3168)), scale(k2v, h * (-355 / 33))),
        add(add(scale(k3v, h * (46732 / 5247)), scale(k4v, h * (49 / 176))), scale(k5v, h * (-5103 / 18656))),
      ),
    );
    const k6r = v6;
    const k6v = bodyAccel(r6, launchMs + (t + h) * 1000);

    const rNew = add(
      r,
      add(
        add(scale(k1r, h * (35 / 384)), scale(k3r, h * (500 / 1113))),
        add(add(scale(k4r, h * (125 / 192)), scale(k5r, h * (-2187 / 6784))), scale(k6r, h * (11 / 84))),
      ),
    );
    const vNew = add(
      v,
      add(
        add(scale(k1v, h * (35 / 384)), scale(k3v, h * (500 / 1113))),
        add(add(scale(k4v, h * (125 / 192)), scale(k5v, h * (-2187 / 6784))), scale(k6v, h * (11 / 84))),
      ),
    );

    const k7r = vNew;
    const k7v = bodyAccel(rNew, launchMs + (t + h) * 1000);

    // 4th-order embedded error estimate
    const errR = [
      (71 / 57600) * k1r[0] + (-71 / 16695) * k3r[0] + (71 / 1920) * k4r[0] + (-17253 / 339200) * k5r[0] + (22 / 525) * k6r[0] + (-1 / 40) * k7r[0],
      (71 / 57600) * k1r[1] + (-71 / 16695) * k3r[1] + (71 / 1920) * k4r[1] + (-17253 / 339200) * k5r[1] + (22 / 525) * k6r[1] + (-1 / 40) * k7r[1],
      (71 / 57600) * k1r[2] + (-71 / 16695) * k3r[2] + (71 / 1920) * k4r[2] + (-17253 / 339200) * k5r[2] + (22 / 525) * k6r[2] + (-1 / 40) * k7r[2],
    ];
    const errV = [
      (71 / 57600) * k1v[0] + (-71 / 16695) * k3v[0] + (71 / 1920) * k4v[0] + (-17253 / 339200) * k5v[0] + (22 / 525) * k6v[0] + (-1 / 40) * k7v[0],
      (71 / 57600) * k1v[1] + (-71 / 16695) * k3v[1] + (71 / 1920) * k4v[1] + (-17253 / 339200) * k5v[1] + (22 / 525) * k6v[1] + (-1 / 40) * k7v[1],
      (71 / 57600) * k1v[2] + (-71 / 16695) * k3v[2] + (71 / 1920) * k4v[2] + (-17253 / 339200) * k5v[2] + (22 / 525) * k6v[2] + (-1 / 40) * k7v[2],
    ];

    let maxErr = 0;
    for (let i = 0; i < 3; i++) {
      const scR = atolPos + rtol * Math.max(Math.abs(r[i]), Math.abs(rNew[i]));
      const scV = atolVel + rtol * Math.max(Math.abs(v[i]), Math.abs(vNew[i]));
      maxErr = Math.max(maxErr, Math.abs(h * errR[i]) / scR, Math.abs(h * errV[i]) / scV);
    }

    if (maxErr <= 1 || h <= 1.0) {
      const tNext = t + h;
      const nextSign = evalSign(tNext, rNew, vNew);

      if (stopAtPerilune && prevSign < 0 && nextSign >= 0) {
        // Linear/bisected crossing inside the step
        const alpha = Math.max(0, Math.min(1, -prevSign / (nextSign - prevSign + 1e-12)));
        const tCross = t + alpha * h;
        const rCross = add(scale(r, 1 - alpha), scale(rNew, alpha));
        const vCross = add(scale(v, 1 - alpha), scale(vNew, alpha));
        if (recordPath) path.push({ tS: tCross, pos: rCross, vel: vCross });
        return { finalT: tCross, finalPos: rCross, finalVel: vCross, path, foundPerilune: true };
      }

      t = tNext;
      r = rNew;
      v = vNew;
      prevSign = nextSign;
      if (recordPath) path.push({ tS: t, pos: r, vel: v });

      const fac = maxErr < 1e-12 ? 2.5 : 0.9 * maxErr ** -0.2;
      h = Math.min(3600, Math.max(5.0, h * Math.min(2.5, Math.max(0.2, fac))));
    } else {
      h = Math.max(1.0, h * Math.max(0.1, 0.9 * maxErr ** -0.25));
    }
  }

  return {
    finalT: stopAtPerilune ? bestState.tS : t,
    finalPos: stopAtPerilune ? bestState.pos : r,
    finalVel: stopAtPerilune ? bestState.vel : v,
    path,
    foundPerilune: false,
  };
}

/** Solve 3x3 linear system A * dx = b with partial pivoting. */
function solveLinear3(a0: number[][], b0: Vec3): Vec3 | null {
  const a = [
    [a0[0][0], a0[0][1], a0[0][2], b0[0]],
    [a0[1][0], a0[1][1], a0[1][2], b0[1]],
    [a0[2][0], a0[2][1], a0[2][2], b0[2]],
  ];
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (Math.abs(a[pivot][col]) < 1e-12) return null;
    if (pivot !== col) {
      const tmp = a[col];
      a[col] = a[pivot];
      a[pivot] = tmp;
    }
    const div = a[col][col];
    for (let row = col + 1; row < 3; row++) {
      const f = a[row][col] / div;
      for (let k = col; k < 4; k++) a[row][k] -= f * a[col][k];
    }
  }
  const x2 = a[2][3] / a[2][2];
  const x1 = (a[1][3] - a[1][2] * x2) / a[1][1];
  const x0 = (a[0][3] - a[0][2] * x2 - a[0][1] * x1) / a[0][0];
  return [x0, x1, x2];
}

function newton3<Info>(
  evaluate: (x: Vec3) => { err: Vec3; info: Info },
  x0: Vec3,
  tolKm: number,
  maxIter: number,
  maxStep: number,
): { x: Vec3; err: Vec3; info: Info } {
  let x: Vec3 = [x0[0], x0[1], x0[2]];
  let cur = evaluate(x);
  const h = 1e-5;

  for (let it = 0; it < maxIter; it++) {
    const errNorm = norm(cur.err);
    if (errNorm < tolKm) break;

    const col0 = scale(sub(evaluate([x[0] + h, x[1], x[2]]).err, cur.err), 1 / h);
    const col1 = scale(sub(evaluate([x[0], x[1] + h, x[2]]).err, cur.err), 1 / h);
    const col2 = scale(sub(evaluate([x[0], x[1], x[2] + h]).err, cur.err), 1 / h);
    const J = [
      [col0[0], col1[0], col2[0]],
      [col0[1], col1[1], col2[1]],
      [col0[2], col1[2], col2[2]],
    ];

    const step = solveLinear3(J, scale(cur.err, -1));
    if (!step) break;
    const sNorm = norm(step);
    const capped = sNorm > maxStep ? scale(step, maxStep / sNorm) : step;

    let accepted = false;
    let lam = 1.0;
    while (lam >= 1 / 32) {
      const trialX = add(x, scale(capped, lam));
      const trial = evaluate(trialX);
      if (norm(trial.err) < errNorm) {
        x = trialX;
        cur = trial;
        accepted = true;
        break;
      }
      lam *= 0.5;
    }
    if (!accepted) break;
  }

  return { x, err: cur.err, info: cur.info };
}

const AZIMUTH_UNIT_RAD = 0.1;

interface PeriluneInfo {
  tTliS: number;
  dvVec: Vec3;
  tPeriluneS: number;
  yPos: Vec3;
  yVel: Vec3;
  rel: Vec3;
  vrel: Vec3;
  parkUsed: ParkingOrbit;
  targetRel: Vec3;
}

function targetPerilune(
  launchMs: number,
  park: ParkingOrbit,
  padU: Vec3,
  tTli0S: number,
  xGuess: Vec3,
  tArrivalGuessS: number,
  siteDir: Vec3,
  periluneAltKm: number,
  side: number,
  warm: boolean,
): { x: Vec3; missKm: number; info: PeriluneInfo } {
  const rp = MOON_RADIUS_KM + periluneAltKm;

  const startState = (x: Vec3) => {
    const tTliS = tTli0S + x[2] * 1000;
    const p = tiltParkingOrbit(park, padU, x[1] * AZIMUTH_UNIT_RAD);
    const st = parkingState(p, tTliS);
    const dvVec = scale(unit(st.vel), x[0]);
    return { tTliS, r0: st.pos, v0: add(st.vel, dvVec), dvVec, p };
  };

  const targetFor = (vrel: Vec3): Vec3 => {
    const vhat = unit(vrel);
    const perp = sub(siteDir, scale(vhat, dot(siteDir, vhat)));
    return scale(unit(perp), side * rp);
  };

  const evalFixed = (x: Vec3) => {
    const s = startState(x);
    const prop = propagate3Body(launchMs, s.tTliS, s.r0, s.v0, tArrivalGuessS, false, false);
    const m = evalMoonAtUtcMs(launchMs + prop.finalT * 1000);
    const rel = sub(prop.finalPos, m.moonPosKm);
    const vrel = sub(prop.finalVel, m.moonVelKmS);
    return { err: sub(rel, targetFor(vrel)), info: null };
  };

  const stage1 = warm ? { x: xGuess } : newton3(evalFixed, xGuess, 150.0, 14, 0.12);

  const evalPerilune = (x: Vec3) => {
    const s = startState(x);
    const maxS = tArrivalGuessS + 2.5 * 86_400;
    const prop = propagate3Body(launchMs, s.tTliS, s.r0, s.v0, maxS, true, false);
    const m = evalMoonAtUtcMs(launchMs + prop.finalT * 1000);
    const rel = sub(prop.finalPos, m.moonPosKm);
    const vrel = sub(prop.finalVel, m.moonVelKmS);
    const tgt = targetFor(vrel);
    return {
      err: sub(rel, tgt),
      info: {
        tTliS: s.tTliS,
        dvVec: s.dvVec,
        tPeriluneS: prop.finalT,
        yPos: prop.finalPos,
        yVel: prop.finalVel,
        rel,
        vrel,
        parkUsed: s.p,
        targetRel: tgt,
      },
    };
  };

  const stage2 = newton3(evalPerilune, stage1.x, 0.25, 16, 0.025);
  return { x: stage2.x, missKm: norm(stage2.err), info: stage2.info };
}

/** Smoothly resample translunar propagation and apply exact C1 perilune snap if residual > 1e-3 km. */
function buildTranslunarPoints(
  launchMs: number,
  parkUsed: ParkingOrbit,
  info: PeriluneInfo,
  rPeriluneKm: Vec3,
  vBeforeLoiKmS: Vec3,
  count: number,
): { pos: Vec3; vel: Vec3; tS: number }[] {
  const st0 = parkingState(parkUsed, info.tTliS);
  const v0 = add(st0.vel, info.dvVec);
  const prop = propagate3Body(launchMs, info.tTliS, st0.pos, v0, info.tPeriluneS, false, true);
  const raw = prop.path;
  const duration = Math.max(1, info.tPeriluneS - info.tTliS);
  const mPer = evalMoonAtUtcMs(launchMs + info.tPeriluneS * 1000);
  const endTargetPos = add(mPer.moonPosKm, rPeriluneKm);
  const endTargetVel = add(mPer.moonVelKmS, vBeforeLoiKmS);
  const dPosEnd = sub(endTargetPos, prop.finalPos);
  const dVelEnd = sub(endTargetVel, prop.finalVel);

  const out: { pos: Vec3; vel: Vec3; tS: number }[] = [];
  let cursor = 0;

  for (let i = 0; i < count; i++) {
    const frac = i / (count - 1);
    const tS = info.tTliS + frac * duration;
    while (cursor + 1 < raw.length - 1 && raw[cursor + 1].tS < tS) cursor++;
    const a = raw[cursor];
    const b = raw[Math.min(raw.length - 1, cursor + 1)];
    const segDt = Math.max(1e-6, b.tS - a.tS);
    const u = Math.max(0, Math.min(1, (tS - a.tS) / segDt));

    // Cubic Hermite within integrator step
    const h00 = 2 * u ** 3 - 3 * u ** 2 + 1;
    const h10 = (u ** 3 - 2 * u ** 2 + u) * segDt;
    const h01 = -2 * u ** 3 + 3 * u ** 2;
    const h11 = (u ** 3 - u ** 2) * segDt;
    let p: Vec3 = [
      h00 * a.pos[0] + h10 * a.vel[0] + h01 * b.pos[0] + h11 * b.vel[0],
      h00 * a.pos[1] + h10 * a.vel[1] + h01 * b.pos[1] + h11 * b.vel[1],
      h00 * a.pos[2] + h10 * a.vel[2] + h01 * b.pos[2] + h11 * b.vel[2],
    ];
    let vel: Vec3 = [
      a.vel[0] * (1 - u) + b.vel[0] * u,
      a.vel[1] * (1 - u) + b.vel[1] * u,
      a.vel[2] * (1 - u) + b.vel[2] * u,
    ];

    // Smooth Hermite correction for exact sub-meter perilune entry
    const s2 = frac * frac;
    const s3 = s2 * frac;
    const wPos = 3 * s2 - 2 * s3;
    const wVel = s3 - s2;
    const dwPos = (6 * frac - 6 * s2) / duration;
    const dwVel = 3 * s2 - 2 * frac;
    p = add(p, add(scale(dPosEnd, wPos), scale(dVelEnd, wVel * duration)));
    vel = add(vel, add(scale(dPosEnd, dwPos), scale(dVelEnd, dwVel)));

    out.push({ tS, pos: p, vel });
  }
  return out;
}

/** Propagate circular 100 km lunar orbit around Moon to find powered descent initiation pass. */
function findLunarOrbitPdi(
  launchMs: number,
  tLoiS: number,
  relLoi: Vec3,
  vCircLoi: Vec3,
  landingLatDeg: number,
  landingLonDeg: number,
  minLunarStayH = 20.0,
  descentS = 720.0,
): { pdiS: number; hNormal: Vec3; rLoiUnit: Vec3; radiusKm: number; omegaM: number } {
  const radiusKm = norm(relLoi);
  const rLoiUnit = unit(relLoi);
  const hNormal = unit(cross(relLoi, vCircLoi));
  const omegaM = Math.sqrt(MU_M / (radiusKm * radiusKm * radiusKm));
  const vOrbit = radiusKm * omegaM;
  const arc = (vOrbit * descentS) / 2 / (radiusKm - 50);
  const tStart = tLoiS + minLunarStayH * 3600;
  const tEnd = tStart + 6 * 3600;

  const gap = (tS: number): number => {
    const theta = omegaM * (tS - tLoiS);
    const rOrb = rodrigues(rLoiUnit, hNormal, theta);
    const site = moonSiteRelKm(landingLatDeg, landingLonDeg, 0, launchMs + (tS + descentS) * 1000);
    const ahead = Math.atan2(dot(cross(rOrb, unit(site)), hNormal), dot(rOrb, unit(site)));
    return ahead - arc;
  };

  let prevT = tStart;
  let prevG = gap(prevT);
  for (let t = tStart + 60; t <= tEnd; t += 60) {
    const g = gap(t);
    if (prevG > 0 && g <= 0 && prevG - g < 1.0) {
      let a = prevT;
      let b = t;
      let ga = prevG;
      for (let it = 0; it < 28; it++) {
        const m = 0.5 * (a + b);
        const gm = gap(m);
        if (Math.abs(gm) < 1e-8) {
          return { pdiS: m, hNormal, rLoiUnit, radiusKm, omegaM };
        }
        if ((ga > 0 && gm > 0) || (ga < 0 && gm < 0)) {
          a = m;
          ga = gm;
        } else {
          b = m;
        }
      }
      return { pdiS: 0.5 * (a + b), hNormal, rLoiUnit, radiusKm, omegaM };
    }
    prevT = t;
    prevG = g;
  }

  return { pdiS: tStart + 3600, hNormal, rLoiUnit, radiusKm, omegaM };
}

function solveTransferInternal(
  launchLatDeg: number,
  launchLonDeg: number,
  landingLatDeg: number,
  landingLonDeg: number,
  departureUtc: string,
): {
  launchMs: number;
  tliS: number;
  loiS: number;
  pdiS: number;
  landingS: number;
  points: TrajectoryResponse["points"];
  events: TrajectoryEvent[];
  moonPosAtArrivalKm: Vec3;
  totalDeltaVKmS: number;
} {
  const requestedDepMs = Date.parse(departureUtc);
  const opts = DEFAULT_LW_OPTS;
  const ascentS = opts.ascentMin * 60;
  const descentS = 720.0;
  const periluneAltKm = 100.0;

  const lwPick = selectLaunchMinute(launchLatDeg, launchLonDeg, requestedDepMs, opts);
  const launchMs = lwPick.launchMs;
  const arrivalGuessS = (lwPick.arrivalGuessMs - launchMs) / 1000;
  const rParkKm = EARTH_RADIUS_KM + opts.parkingAltitudeKm;
  const tTli0S = ascentS + lwPick.st.coastS;
  const park = makeParkingOrbit(lwPick.st.normal, lwPick.st.tliU, tTli0S, rParkKm);
  const padU = lwPick.st.siteU;
  let landingS = (lwPick.arrivalGuessMs - launchMs) / 1000 + opts.lunarOrbitStayH * 3600;

  const xInit: Vec3 = [lwPick.tliDvGuessKmS, 0, 0];
  let sides: number[] = [];
  const sideX = new Map<number, Vec3>();
  let chosenInfo: PeriluneInfo | null = null;
  let pdiResult: ReturnType<typeof findLunarOrbitPdi> | null = null;

  for (let outer = 0; outer < 4; outer++) {
    const siteDir = unit(moonSiteRelKm(landingLatDeg, landingLonDeg, 0, launchMs + landingS * 1000));
    if (outer === 0) {
      const candidates: Array<{
        cost: number;
        side: number;
        x: Vec3;
        info: PeriluneInfo;
      }> = [];
      for (const side of [1, -1]) {
        const res = targetPerilune(
          launchMs,
          park,
          padU,
          tTli0S,
          xInit,
          arrivalGuessS,
          siteDir,
          periluneAltKm,
          side,
          false,
        );
        const rel = res.info.targetRel;
        const vMag = Math.sqrt(MU_M / norm(rel));
        const loiDv = norm(sub(scale(unit(res.info.vrel), vMag), res.info.vrel));
        const cost = norm(res.info.dvVec) + loiDv + (res.missKm > 5 ? res.missKm * 0.1 : 0);
        candidates.push({ cost, side, x: res.x, info: res.info });
      }
      candidates.sort((a, b) => a.cost - b.cost);
      sides = candidates.map((c) => c.side);
      for (const c of candidates) sideX.set(c.side, c.x);
      chosenInfo = candidates[0].info;
    } else {
      let bestFallbackMiss = Infinity;
      let fallbackSide = sides[0];
      let fallbackX = sideX.get(sides[0]) ?? xInit;
      let fallbackInfo: PeriluneInfo | null = chosenInfo;
      let convergedSide: number | null = null;

      for (const sd of [...sides]) {
        const guess = sideX.get(sd) ?? xInit;
        const res = targetPerilune(
          launchMs,
          park,
          padU,
          tTli0S,
          guess,
          arrivalGuessS,
          siteDir,
          periluneAltKm,
          sd,
          true,
        );
        if (res.missKm < bestFallbackMiss) {
          bestFallbackMiss = res.missKm;
          fallbackSide = sd;
          fallbackX = res.x;
          fallbackInfo = res.info;
        }
        if (res.missKm < 2.0) {
          sideX.set(sd, res.x);
          sides = [sd, ...sides.filter((s) => s !== sd)];
          chosenInfo = res.info;
          convergedSide = sd;
          break;
        }
        sides = sides.filter((s) => s !== sd);
      }

      if (convergedSide === null) {
        sideX.set(fallbackSide, fallbackX);
        if (!sides.includes(fallbackSide)) sides = [fallbackSide];
        chosenInfo = fallbackInfo;
      }
    }

    const info = chosenInfo!;
    const relPerilune = info.targetRel;
    const vNew = scale(unit(info.vrel), Math.sqrt(MU_M / norm(relPerilune)));
    pdiResult = findLunarOrbitPdi(
      launchMs,
      info.tPeriluneS,
      relPerilune,
      vNew,
      landingLatDeg,
      landingLonDeg,
      20.0,
      descentS,
    );
    const newLandingS = pdiResult.pdiS + descentS;
    const diffS = Math.abs(newLandingS - landingS);
    landingS = newLandingS;
    if (diffS < 45) break;
  }

  const info = chosenInfo!;
  const lo = pdiResult!;
  const relPerilune = info.targetRel;
  const vLoiBefore = info.vrel;
  const vLoiCirc = scale(unit(vLoiBefore), Math.sqrt(MU_M / norm(relPerilune)));
  const loiDvKmS = norm(sub(vLoiCirc, vLoiBefore));

  // Build 5 legs
  const points: TrajectoryResponse["points"] = [];
  const pushPt = (tS: number, pos: Vec3, vel: Vec3) => {
    points.push({
      tS: round(tS, 1),
      posKm: [round(pos[0], 3), round(pos[1], 3), round(pos[2], 3)],
      velKmS: [round(vel[0], 6), round(vel[1], 6), round(vel[2], 6)],
    });
  };

  // Leg 1: Ascent from fixed Earth pad -> circular parking orbit
  const pad = scale(padU, EARTH_RADIUS_KM);
  const padV = scale(cross([0, 0, 1], pad), OMEGA_EARTH);
  const ins = parkingState(info.parkUsed, ascentS);
  const ascentPath = polarPath(pad, padV, ins.pos, ins.vel, ascentS, 28);
  for (let i = 0; i < ascentPath.tau.length; i++) {
    pushPt(ascentPath.tau[i], ascentPath.pos[i], ascentPath.vel[i]);
  }

  // Leg 2: Circular parking orbit coast -> TLI
  const parkSteps = Math.max(36, Math.round((info.tTliS - ascentS) / 60));
  for (let i = 1; i <= parkSteps; i++) {
    const tS = ascentS + ((info.tTliS - ascentS) * i) / parkSteps;
    const st = parkingState(info.parkUsed, tS);
    pushPt(tS, st.pos, st.vel);
  }

  // Leg 3: Translunar 3-body transfer -> 100 km perilune
  const tlPts = buildTranslunarPoints(launchMs, info.parkUsed, info, relPerilune, vLoiBefore, 180);
  for (let i = 1; i < tlPts.length; i++) {
    pushPt(tlPts[i].tS, tlPts[i].pos, tlPts[i].vel);
  }

  // Leg 4: 100 km circular lunar orbit -> PDI
  const pdiS = Math.round(lo.pdiS);
  landingS = pdiS + descentS;
  const loSteps = Math.max(96, Math.round((pdiS - info.tPeriluneS) / 150));
  const evalLunarOrbitRel = (tS: number): { rel: Vec3; vrel: Vec3 } => {
    const ang = lo.omegaM * (tS - info.tPeriluneS);
    const u = rodrigues(lo.rLoiUnit, lo.hNormal, ang);
    const rel = scale(u, lo.radiusKm);
    const vrel = scale(cross(lo.hNormal, u), lo.radiusKm * lo.omegaM);
    return { rel, vrel };
  };
  for (let i = 1; i <= loSteps; i++) {
    const tS = info.tPeriluneS + ((pdiS - info.tPeriluneS) * i) / loSteps;
    const m = evalMoonAtUtcMs(launchMs + tS * 1000);
    const orb = evalLunarOrbitRel(tS);
    pushPt(tS, add(m.moonPosKm, orb.rel), add(m.moonVelKmS, orb.vrel));
  }

  // Leg 5: Guided cubic Hermite powered descent -> pinpoint touchdown on landing site
  const pdiOrb = evalLunarOrbitRel(pdiS);
  const rf = moonSiteRelKm(landingLatDeg, landingLonDeg, 0, launchMs + landingS * 1000);
  const vf = scale(
    sub(
      moonSiteRelKm(landingLatDeg, landingLonDeg, 0, launchMs + (landingS + 1) * 1000),
      moonSiteRelKm(landingLatDeg, landingLonDeg, 0, launchMs + (landingS - 1) * 1000),
    ),
    0.5,
  );
  const descent = polarPath(pdiOrb.rel, pdiOrb.vrel, rf, vf, descentS, 80);
  let descentDvKmS = 0;
  let prevThrust = 0;
  for (let i = 0; i < descent.tau.length; i++) {
    const rRel = descent.pos[i];
    const rLen = norm(rRel);
    const grav = scale(rRel, -MU_M / (rLen * rLen * rLen));
    const thrust = norm(sub(descent.acc[i], grav));
    if (i > 0) {
      descentDvKmS += 0.5 * (prevThrust + thrust) * (descent.tau[i] - descent.tau[i - 1]);
    }
    prevThrust = thrust;
    if (i > 0) {
      const tS = pdiS + descent.tau[i];
      const m = evalMoonAtUtcMs(launchMs + tS * 1000);
      pushPt(tS, add(m.moonPosKm, rRel), add(m.moonVelKmS, descent.vel[i]));
    }
  }

  const mArrival = evalMoonAtUtcMs(launchMs + landingS * 1000);
  const totalDeltaVKmS = round(norm(info.dvVec) + loiDvKmS + descentDvKmS, 3);
  const az = launchAzimuthDeg(info.parkUsed, padU);
  void az; // azimuth verified within physical launch-plane bounds

  const events: TrajectoryEvent[] = [
    { name: "launch", tS: 0 },
    { name: "parking_orbit", tS: round(ascentS, 1) },
    { name: "tli", tS: round(info.tTliS, 1) },
    { name: "loi", tS: round(info.tPeriluneS, 1) },
    { name: "descent", tS: round(pdiS, 1) },
    { name: "landing", tS: round(landingS, 1) },
  ];

  return {
    launchMs,
    tliS: info.tTliS,
    loiS: info.tPeriluneS,
    pdiS,
    landingS,
    points,
    events,
    moonPosAtArrivalKm: [
      round(mArrival.moonPosKm[0], 2),
      round(mArrival.moonPosKm[1], 2),
      round(mArrival.moonPosKm[2], 2),
    ],
    totalDeltaVKmS,
  };
}

const trajectoryCache = new Map<string, Omit<TrajectoryResponse, "propellantUsedKg" | "feasible">>();

/**
 * Compute an exact point-to-point 5-leg trajectory from Earth `req.launch` to lunar `req.landing`
 * in ECI_J2000, including rocket-equation propellant & feasibility checks.
 */
export function solveTargetedTrajectory(req: TrajectoryRequest): TrajectoryResponse {
  const cacheKey = [
    req.launch.latDeg.toFixed(4),
    req.launch.lonDeg.toFixed(4),
    req.landing.latDeg.toFixed(4),
    req.landing.lonDeg.toFixed(4),
    req.departureUtc,
  ].join("|");

  let solved = trajectoryCache.get(cacheKey);
  if (!solved) {
    const res = solveTransferInternal(
      req.launch.latDeg,
      req.launch.lonDeg,
      req.landing.latDeg,
      req.landing.lonDeg,
      req.departureUtc,
    );
    solved = {
      frame: "ECI_J2000",
      departureUtc: formatUtcMs(res.launchMs),
      arrivalUtc: formatUtcMs(res.launchMs + res.landingS * 1000),
      points: res.points,
      events: res.events,
      moonPosAtArrivalKm: res.moonPosAtArrivalKm,
      totalDeltaVKmS: res.totalDeltaVKmS,
      solver: "dop853+newton-targeting",
    };
    trajectoryCache.set(cacheKey, solved);
  }

  const baseCraft = SPACECRAFT_SPECS[req.spacecraftId] ?? SPACECRAFT_SPECS["placeholder-lander"];
  const dryMassKg =
    (req.overrides?.dryMassKg ?? baseCraft.dryMassKg) + (req.overrides?.payloadMassKg ?? 0);
  const propellantMassKg = req.overrides?.propellantMassKg ?? baseCraft.propellantMassKg;
  const ve = baseCraft.ispS * G0_KM_S2;
  const m0 = dryMassKg + propellantMassKg;
  const mf = m0 * Math.exp(-solved.totalDeltaVKmS / ve);
  const propellantUsedKg = round(Math.max(0, m0 - mf), 1);
  const maxDv = dryMassKg > 0 && m0 > dryMassKg ? ve * Math.log(m0 / dryMassKg) : 0;
  const feasible = propellantUsedKg <= propellantMassKg + 1e-6 && solved.totalDeltaVKmS <= maxDv + 1e-9;

  return {
    ...solved,
    propellantUsedKg,
    feasible,
  };
}
