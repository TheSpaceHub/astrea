/**
 * Moon-centred Earth / Moon / Sun model.
 *
 * PLACEHOLDER physics, no data files and no network: mean orbital elements plus the largest
 * periodic terms of the classic low-precision formulae (Moon ~0.3°, Sun ~0.01°), Cassini's laws
 * for the Moon's rotation and a uniformly spinning, tilted Earth. That is enough for phases,
 * optical libration, eclipse seasons and day/night on the surface to come out right on their
 * own. Swap `computeSystemState` for W3's `/bodies` once it is real; everything else keeps working.
 *
 * Frames
 *  - ecliptic (internal maths): X = vernal equinox, Z = ecliptic north, km.
 *  - scene: 1 unit = 1000 km, Moon at the origin, Y up. Two flavours:
 *      "inertial"  axes fixed to the stars: ecliptic (x, y, z) -> scene (x, z, -y)
 *      "moonFixed" axes fixed to the Moon (MOON_ME-like): +X = 0° lon (mean Earth direction),
 *                  +Y = north pole, -Z = 90°E. In this frame the Moon never moves.
 *  - selenographic lat/lon: degrees, longitude east-positive, -180..180 (CONVENTIONS.md).
 */

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number]; // x, y, z, w (three.js order)
export type Frame = "inertial" | "moonFixed";
export interface LatLon { latDeg: number; lonDeg: number }

export const KM_PER_UNIT = 1000;
export const MOON_RADIUS_KM = 1737.4;
export const EARTH_RADIUS_KM = 6371.0;
/** Earth's shadow is ~2% larger than the solid Earth because of the atmosphere (Danjon). */
export const EARTH_SHADOW_RADIUS_KM = EARTH_RADIUS_KM * 1.02;
export const SUN_RADIUS_KM = 695_700;
export const AU_KM = 149_597_870.7;
export const SIDEREAL_MONTH_D = 27.321661;
export const SYNODIC_MONTH_D = 29.530589;

const DEG = Math.PI / 180;
const J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0);
export const daysSinceJ2000 = (d: Date) => (d.getTime() - J2000_MS) / 86_400_000;
export const dateFromDays = (t: number) => new Date(J2000_MS + t * 86_400_000);

// ---------- tiny vector / quaternion helpers (no three.js here on purpose) ----------
const norm360 = (d: number) => ((d % 360) + 360) % 360;
const wrap180 = (d: number) => { const x = norm360(d); return x > 180 ? x - 360 : x; };
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => scale(a, 1 / (len(a) || 1));
const neg = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];
const angle = (a: Vec3, b: Vec3) => 2 * Math.asin(Math.min(1, len(sub(unit(a), unit(b))) / 2));
const rotX = (v: Vec3, a: number): Vec3 => {
  const c = Math.cos(a), s = Math.sin(a);
  return [v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c];
};
const rotZ = (v: Vec3, a: number): Vec3 => {
  const c = Math.cos(a), s = Math.sin(a);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
};
/** ecliptic -> inertial scene axes */
const T = (v: Vec3): Vec3 => [v[0], v[2], -v[1]];

export function quatFromBasis(cx: Vec3, cy: Vec3, cz: Vec3): Quat {
  const [m00, m10, m20] = cx, [m01, m11, m21] = cy, [m02, m12, m22] = cz;
  const tr = m00 + m11 + m22;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    return [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s];
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    return [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    return [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  }
  const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
  return [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
}
export const quatConj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
export function quatMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** Area of overlap of two discs (radii r1, r2) whose centres are d apart. Small-angle safe. */
export function discOverlap(d: number, r1: number, r2: number): number {
  if (d >= r1 + r2) return 0;
  if (d <= Math.abs(r1 - r2)) return Math.PI * Math.min(r1, r2) ** 2;
  const a = r1 * r1 * Math.acos(Math.max(-1, Math.min(1, (d * d + r1 * r1 - r2 * r2) / (2 * d * r1))));
  const b = r2 * r2 * Math.acos(Math.max(-1, Math.min(1, (d * d + r2 * r2 - r1 * r1) / (2 * d * r2))));
  const c = 0.5 * Math.sqrt(Math.max(0, (-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2)));
  return a + b - c;
}

/** Fraction of the solar disc hidden by an occulter, both seen from the same point. */
function hiddenFraction(toSunKm: Vec3, toOccKm: Vec3, occRadiusKm: number): number {
  if (dot(toSunKm, toOccKm) <= 0) return 0;
  const aS = Math.asin(SUN_RADIUS_KM / len(toSunKm));
  const aO = Math.asin(Math.min(1, occRadiusKm / len(toOccKm)));
  return discOverlap(angle(toSunKm, toOccKm), aS, aO) / (Math.PI * aS * aS);
}

// ---------- state ----------
export interface BodyAxes { x: Vec3; y: Vec3; z: Vec3 } // body axes expressed in ecliptic coords

export type PhaseName =
  | "new" | "waxingCrescent" | "firstQuarter" | "waxingGibbous"
  | "full" | "waningGibbous" | "lastQuarter" | "waningCrescent";

export interface SystemState {
  tDays: number;
  /** Earth -> Moon, ecliptic km */
  moonGeoKm: Vec3;
  /** Earth -> Sun, ecliptic km */
  sunGeoKm: Vec3;
  /** Moon -> Sun and Moon -> Earth, ecliptic km */
  sunFromMoonKm: Vec3;
  earthFromMoonKm: Vec3;
  moonAxes: BodyAxes;
  earthAxes: BodyAxes;
  moonEclLonDeg: number;
  moonEclLatDeg: number;
  sunEclLonDeg: number;
  earthMoonDistKm: number;
  /** Sun-Moon-Earth angle. 0 = full Moon, 180 = new Moon. */
  phaseAngleDeg: number;
  /** Illuminated fraction of the Moon seen from Earth, 0..1 */
  moonIllum: number;
  waxing: boolean;
  phase: PhaseName;
  moonAgeDays: number;
  /** Illuminated fraction of the Earth seen from the Moon, 0..1 ("full Earth" at new Moon) */
  earthIllum: number;
  /** Where the Sun / Earth is at the zenith on the Moon. subEarth = optical libration. */
  subSolar: LatLon;
  subEarth: LatLon;
  /** Fraction of the solar disc hidden by the Earth, seen from the Moon's centre (lunar eclipse). */
  lunarEclipse: number;
  /** Fraction hidden by the Moon seen from Earth's centre, and whether the shadow touches Earth at all. */
  solarEclipseGeocentric: number;
  solarEclipseSomewhere: boolean;
}

function bodyAxes(apply: (v: Vec3) => Vec3): BodyAxes {
  return { x: apply([1, 0, 0]), y: apply([0, 1, 0]), z: apply([0, 0, 1]) };
}

function phaseName(illum: number, waxing: boolean): PhaseName {
  if (illum < 0.03) return "new";
  if (illum > 0.97) return "full";
  if (illum > 0.47 && illum < 0.53) return waxing ? "firstQuarter" : "lastQuarter";
  if (illum < 0.5) return waxing ? "waxingCrescent" : "waningCrescent";
  return waxing ? "waxingGibbous" : "waningGibbous";
}

const toBody = (axes: BodyAxes, v: Vec3): Vec3 => [dot(v, axes.x), dot(v, axes.y), dot(v, axes.z)];
const latLonOf = (b: Vec3): LatLon => {
  const u = unit(b);
  return { latDeg: Math.asin(u[2]) / DEG, lonDeg: wrap180(Math.atan2(u[1], u[0]) / DEG) };
};

export function computeSystemState(tDays: number): SystemState {
  const T_c = tDays / 36525;

  // Sun, geocentric (Astronomical Almanac low-precision formulae)
  const g = (357.529 + 0.98560028 * tDays) * DEG;
  const sunLon = norm360(280.459 + 0.98564736 * tDays + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g));
  const sunR = (1.00014 - 0.01671 * Math.cos(g) - 0.00014 * Math.cos(2 * g)) * AU_KM;
  const sunGeoKm: Vec3 = [sunR * Math.cos(sunLon * DEG), sunR * Math.sin(sunLon * DEG), 0];

  // Moon, geocentric: mean elements + main periodic terms
  const Lm = 218.3164477 + 13.17639648 * tDays; // mean longitude
  const Mm = (134.9633964 + 13.06499295 * tDays) * DEG; // mean anomaly
  const F = 93.272095 + 13.22935024 * tDays; // argument of latitude
  const D = (297.8501921 + 12.19074912 * tDays) * DEG; // mean elongation
  const Ms = g;
  const Fr = F * DEG;
  const lon = Lm
    + 6.289 * Math.sin(Mm) + 1.274 * Math.sin(2 * D - Mm) + 0.658 * Math.sin(2 * D)
    + 0.214 * Math.sin(2 * Mm) - 0.186 * Math.sin(Ms) - 0.114 * Math.sin(2 * Fr);
  const lat = 5.128 * Math.sin(Fr) + 0.281 * Math.sin(Mm + Fr) + 0.278 * Math.sin(Mm - Fr) + 0.173 * Math.sin(2 * D - Fr);
  const dist = 385000.56 - 20905.36 * Math.cos(Mm) - 3699.11 * Math.cos(2 * D - Mm)
    - 2955.97 * Math.cos(2 * D) - 569.93 * Math.cos(2 * Mm);
  const cl = Math.cos(lat * DEG);
  const moonGeoKm: Vec3 = [dist * cl * Math.cos(lon * DEG), dist * cl * Math.sin(lon * DEG), dist * Math.sin(lat * DEG)];

  // Moon rotation, Cassini's laws: spin locked to the MEAN longitude (so the eccentric,
  // inclined orbit produces optical libration by itself), equator tilted 1.543° to the
  // ecliptic with its ascending node on the orbit's descending node.
  const node = (Lm - F) * DEG; // ascending node of the orbit
  const I = 1.543 * DEG;
  const W = Fr; // prime meridian angle from the equator's node -> 0° lon faces the mean Earth
  const moonAxes = bodyAxes((v) => rotZ(rotX(rotZ(v, W), I), node + Math.PI));

  // Earth rotation: GMST spin about a pole tilted by the obliquity
  const gmst = norm360(280.46061837 + 360.98564736629 * tDays) * DEG;
  const eps = (23.4393 - 0.013 * T_c) * DEG;
  const earthAxes = bodyAxes((v) => rotX(rotZ(v, gmst), -eps));

  // Derived quantities
  const sunFromMoonKm = sub(sunGeoKm, moonGeoKm);
  const earthFromMoonKm = neg(moonGeoKm);
  const phaseAngle = angle(sunFromMoonKm, earthFromMoonKm);
  const moonIllum = (1 + Math.cos(phaseAngle)) / 2;
  const elong = norm360(lon - sunLon);
  const waxing = elong < 180;
  const earthIllum = (1 + Math.cos(angle(sunGeoKm, moonGeoKm))) / 2;

  const aS = Math.asin(SUN_RADIUS_KM / len(sunGeoKm));
  const aM = Math.asin(MOON_RADIUS_KM / dist);
  const parallax = Math.asin(EARTH_RADIUS_KM / dist);

  return {
    tDays,
    moonGeoKm, sunGeoKm, sunFromMoonKm, earthFromMoonKm, moonAxes, earthAxes,
    moonEclLonDeg: norm360(lon), moonEclLatDeg: lat, sunEclLonDeg: sunLon, earthMoonDistKm: dist,
    phaseAngleDeg: phaseAngle / DEG,
    moonIllum, waxing, phase: phaseName(moonIllum, waxing),
    moonAgeDays: (elong / 360) * SYNODIC_MONTH_D,
    earthIllum,
    subSolar: latLonOf(toBody(moonAxes, sunFromMoonKm)),
    subEarth: latLonOf(toBody(moonAxes, earthFromMoonKm)),
    lunarEclipse: hiddenFraction(sunFromMoonKm, earthFromMoonKm, EARTH_SHADOW_RADIUS_KM),
    solarEclipseGeocentric: hiddenFraction(sunGeoKm, moonGeoKm, MOON_RADIUS_KM),
    solarEclipseSomewhere: angle(sunGeoKm, moonGeoKm) < aS + aM + parallax,
  };
}

// ---------- frames ----------
/** Ecliptic km vector (Moon-centred) -> scene units in the chosen frame. */
export function toFrame(s: SystemState, vKm: Vec3, frame: Frame): Vec3 {
  const v = frame === "inertial" ? T(vKm) : [dot(vKm, s.moonAxes.x), dot(vKm, s.moonAxes.z), -dot(vKm, s.moonAxes.y)] as Vec3;
  return scale(v, 1 / KM_PER_UNIT);
}

const bodyQuat = (a: BodyAxes) => quatFromBasis(T(a.x), T(a.z), T(neg(a.y)));

/** Orientation of each object in the chosen frame (mesh local axes: +X = 0° lon, +Y = north). */
export function frameQuats(s: SystemState, frame: Frame): { moon: Quat; earth: Quat; sky: Quat } {
  const moonQ = bodyQuat(s.moonAxes);
  const earthQ = bodyQuat(s.earthAxes);
  if (frame === "inertial") return { moon: moonQ, earth: earthQ, sky: [0, 0, 0, 1] };
  const inv = quatConj(moonQ);
  return { moon: [0, 0, 0, 1], earth: quatMul(inv, earthQ), sky: inv };
}

/** Earth's path around the Moon over one sidereal month, in the chosen frame (scene units).
 *  Inertial: a big ellipse. Moon-fixed: the small libration loop near 0°N 0°E. */
export function earthPath(tCenter: number, frame: Frame, n = 240): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = tCenter + (i / n - 0.5) * SIDEREAL_MONTH_D;
    const s = computeSystemState(t);
    pts.push(toFrame(s, s.earthFromMoonKm, frame));
  }
  return pts;
}

// ---------- surface ----------
/** Selenographic lat/lon -> mesh-local position (scene units, +Y north, +X 0° lon). */
export function latLonToLocal(latDeg: number, lonDeg: number, r = MOON_RADIUS_KM / KM_PER_UNIT): Vec3 {
  const la = latDeg * DEG, lo = lonDeg * DEG;
  return [r * Math.cos(la) * Math.cos(lo), r * Math.sin(la), -r * Math.cos(la) * Math.sin(lo)];
}
export function localToLatLon(p: Vec3): LatLon {
  return latLonOf([p[0], -p[2], p[1]]);
}

export interface SkyBody { azDeg: number; elDeg: number; angularRadiusDeg: number; distanceKm: number }
export interface LocalSky {
  sun: SkyBody;
  earth: SkyBody;
  /** 0..1 of the solar disc above the (ideal, terrain-free) horizon, times eclipse factor */
  sunlight: number;
  earthVisible: boolean;
}

/** What an observer standing at lat/lon sees: azimuth from north through east, elevation above
 *  the ideal horizon (no terrain yet: W4's skylines plug in here). */
export function localSky(s: SystemState, latDeg: number, lonDeg: number): LocalSky {
  const la = latDeg * DEG, lo = lonDeg * DEG;
  const up: Vec3 = [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
  const east: Vec3 = [-Math.sin(lo), Math.cos(lo), 0];
  const north: Vec3 = [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)];
  const pos = scale(up, MOON_RADIUS_KM);
  const body = (vFromMoonKm: Vec3, radiusKm: number): SkyBody => {
    const d = sub(toBody(s.moonAxes, vFromMoonKm), pos);
    const u = unit(d);
    return {
      azDeg: norm360(Math.atan2(dot(u, east), dot(u, north)) / DEG),
      elDeg: Math.asin(dot(u, up)) / DEG,
      angularRadiusDeg: Math.asin(Math.min(1, radiusKm / len(d))) / DEG,
      distanceKm: len(d),
    };
  };
  const sun = body(s.sunFromMoonKm, SUN_RADIUS_KM);
  const earth = body(s.earthFromMoonKm, EARTH_RADIUS_KM);
  const above = Math.max(0, Math.min(1, (sun.elDeg + sun.angularRadiusDeg) / (2 * sun.angularRadiusDeg)));
  const toSun = sub(toBody(s.moonAxes, s.sunFromMoonKm), pos);
  const toEarth = sub(toBody(s.moonAxes, s.earthFromMoonKm), pos);
  const eclipse = hiddenFraction(toSun, toEarth, EARTH_SHADOW_RADIUS_KM);
  return { sun, earth, sunlight: above * (1 - eclipse), earthVisible: earth.elDeg > -earth.angularRadiusDeg };
}
