/**
 * Units, frames and axis conventions. Every module uses these and nothing else.
 * Read CONVENTIONS.md before writing any code that touches a coordinate.
 */
export const MOON_RADIUS_KM = 1737.4; // LOLA reference sphere
export const EARTH_RADIUS_KM = 6378.137;
export const AU_KM = 149_597_870.7;
export const SYNODIC_MONTH_DAYS = 29.530589;

/** Space scene: 1 three.js unit = 1000 km. Surface scene: 1 unit = 1 m. */
export const SPACE_SCENE_KM_PER_UNIT = 1000;

export type Vec3 = [number, number, number];

/** Earth-centred inertial J2000 (km, Z = north) -> three.js space scene (Y up). */
export function eciToScene([x, y, z]: Vec3): Vec3 {
  const s = 1 / SPACE_SCENE_KM_PER_UNIT;
  return [x * s, z * s, -y * s];
}

/** Local East-North-Up (m) at a lunar site -> three.js surface scene (Y up, -Z = north). */
export function enuToScene([e, n, u]: Vec3): Vec3 {
  return [e, u, -n];
}

/** Azimuth (deg, clockwise from north through east) + elevation (deg) -> unit ENU vector. */
export function azElToEnu(azDeg: number, elDeg: number): Vec3 {
  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  return [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el)];
}

/** Selenographic lat/lon (deg, east-positive, MOON_ME) -> Moon-fixed cartesian km. */
export function latLonToMoonFixed(latDeg: number, lonDeg: number, heightM = 0): Vec3 {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const r = MOON_RADIUS_KM + heightM / 1000;
  return [r * Math.cos(lat) * Math.cos(lon), r * Math.cos(lat) * Math.sin(lon), r * Math.sin(lat)];
}

/* ---------- Earth rotation (same GMST as services/api/app/core/launch_windows.py) ---------- */
const F_EARTH = 1 / 298.257223563;
const J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0);

/** Greenwich Mean Sidereal Time (radians) at a UTC epoch in ms (GMST only, no nutation). */
export function gmstRad(tMs: number): number {
  const d = (tMs - J2000_MS) / 86_400_000;
  const deg = (((280.46061837 + 360.98564736629 * d) % 360) + 360) % 360;
  return (deg * Math.PI) / 180;
}

/** Unit vector from Earth's centre to a geodetic site, ECI_J2000 (WGS84 ellipsoid, GMST rotation). */
export function siteEciUnit(latDeg: number, lonDeg: number, tMs: number): Vec3 {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const e2 = F_EARTH * (2 - F_EARTH);
  const n = EARTH_RADIUS_KM / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  const x = n * Math.cos(lat) * Math.cos(lon);
  const y = n * Math.cos(lat) * Math.sin(lon);
  const z = n * (1 - e2) * Math.sin(lat);
  const g = gmstRad(tMs);
  const v: Vec3 = [x * Math.cos(g) - y * Math.sin(g), x * Math.sin(g) + y * Math.cos(g), z];
  const len = Math.hypot(...v);
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** Launch-pad position on Earth's surface (km, ECI_J2000) at an ISO UTC time. */
export function earthSiteEciKm(latDeg: number, lonDeg: number, utcIso: string): Vec3 {
  const u = siteEciUnit(latDeg, lonDeg, Date.parse(utcIso));
  return [u[0] * EARTH_RADIUS_KM, u[1] * EARTH_RADIUS_KM, u[2] * EARTH_RADIUS_KM];
}
