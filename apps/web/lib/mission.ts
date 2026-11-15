/**
 * Landing mission parameters and the go / marginal / no-go check for a site and date.
 * Owner: W1. The launch vehicle is fixed (SLS Block 1); what the user tunes is the landing:
 * battery, slope tolerance, landing standard deviation, comms outage and terrain relief. The surface stay is the home "Lunar Stay"
 * dates (arrival → departure), not a parameter here.
 *
 * Pure functions except `maxSlopeInFootprint`, which reads the slope texture in the browser.
 * Thresholds for "marginal" are PLACEHOLDER engineering margins, not NASA requirements.
 */
import type { EphemerisSample, LandingRiskLimits, LatLon, MissionSiteResponse } from "@lunar/contracts";
import { MOON_RADIUS_KM } from "@lunar/contracts";

/** The only selectable launch vehicle (team decision). Other architectures stay in the data. */
export const MISSION_VEHICLE_ID = "sls-block-1";

export interface MissionParams {
  /** Hours the lander survives without sunlight. */
  batteryH: number;
  /** Maximum tolerable landing slope, degrees. */
  maxSlopeDeg: number;
  /**
   * Landing standard deviation (sigma) of the normal landing dispersion, metres.
   * Every viability (site score, map, best sites) is the expectation over that distribution.
   */
  precisionM: number;
  /** Longest tolerable stretch without a direct-to-Earth link, hours. */
  maxCommsOutageH: number;
  /** Maximum tolerable surface roughness, metres. */
  maxRoughnessM: number;
}

export const MISSION_LIMITS = {
  batteryH: { min: 10, max: 360, step: 1 }, // up to 15 days
  maxSlopeDeg: { min: 0, max: 20, step: 0.5 },
  precisionM: { min: 50, max: 10_000, step: 50 }, // sigma of the landing dispersion, up to 10 km
  maxCommsOutageH: { min: 1, max: 360, step: 1 }, // up to 15 days
  // Terrain relief at the 1 km scale: RMS height about each 1 km cell's best-fit plane (the API's
  // roughness map, from 60 m elevations). It measures hills and crater walls, not rocks; across the
  // Moon it runs ~0-26 m (half the cells are under ~7 m).
  maxRoughnessM: { min: 1, max: 30, step: 0.5 },
} as const;

/** Days on the Moon, chosen with the launch date and time in the vehicle selector. */
export const STAY_LIMITS = { min: 1, max: 180, step: 1 } as const;
/** Earth → Moon transfer, launch to landing: 3 d 3 h 0 min 36 s (team value). */
export const TRANSFER_MS = ((3 * 24 + 3) * 3600 + 36) * 1000;
export const TRANSFER_LABEL = "3 d 3 h 0 m 36 s";

const DAY_MS = 86_400_000;
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** ISO UTC without milliseconds, e.g. 2027-03-01T14:30:00Z. */
export const isoUtc = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export interface MissionTimeline {
  launchUtc: string;
  /** Landing on the Moon (launch + transfer). */
  arrivalUtc: string;
  /** Lift-off from the Moon (arrival + days). */
  liftoffUtc: string;
  /** Stay dates in the app state: arrival day and last full day on the surface. */
  startDate: string;
  endDate: string;
  days: number;
}

/** Whole mission timeline from the launch instant and the number of days on the Moon. */
export function timelineFromLaunch(launchUtc: string, days: number): MissionTimeline {
  const launch = Date.parse(launchUtc);
  const n = clamp(Math.round(days), STAY_LIMITS.min, STAY_LIMITS.max);
  const arrival = launch + TRANSFER_MS;
  const liftoff = arrival + n * DAY_MS;
  return {
    launchUtc: isoUtc(launch),
    arrivalUtc: isoUtc(arrival),
    liftoffUtc: isoUtc(liftoff),
    startDate: isoDate(arrival),
    endDate: isoDate(arrival + (n - 1) * DAY_MS),
    days: n,
  };
}

/** PLACEHOLDER defaults for a crewed lander; the user changes them in the vehicle selector. */
export const MISSION_DEFAULT: MissionParams = {
  batteryH: 48,
  maxSlopeDeg: 8,
  precisionM: 5000,
  maxCommsOutageH: 240,
  maxRoughnessM: 10,
};

/** Above this share of a limit the verdict drops to "marginal". PLACEHOLDER. */
export const MARGIN = 0.8;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Coerce anything (e.g. old localStorage data) into valid parameters. */
export function sanitizeMission(x: unknown): MissionParams {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const pick = (k: keyof MissionParams) => {
    const v = o[k];
    const lim = MISSION_LIMITS[k];
    if (typeof v !== "number" || !Number.isFinite(v)) return MISSION_DEFAULT[k];
    // Saved before the relief limit existed: a lander-scale roughness (0.05-2 m), not a relief.
    if (k === "maxRoughnessM" && v < lim.min) return MISSION_DEFAULT[k];
    return clamp(v, lim.min, lim.max);
  };
  return {
    batteryH: pick("batteryH"),
    maxSlopeDeg: pick("maxSlopeDeg"),
    precisionM: pick("precisionM"),
    maxCommsOutageH: pick("maxCommsOutageH"),
    maxRoughnessM: pick("maxRoughnessM"),
  };
}

/** Gates for the landing risk score (contracts/risk.ts), taken from the mission setup. */
export function landingLimitsFromMission(p: MissionParams): LandingRiskLimits {
  return {
    batteryAutonomyHours: p.batteryH,
    maxCommsOutageHours: p.maxCommsOutageH,
    maxLandingSlopeDeg: p.maxSlopeDeg,
    maxRoughnessM: p.maxRoughnessM,
    landingAccuracyM: p.precisionM,
  };
}

/* ---------------------------------------------------------------------------------- */
/* Landing footprint                                                                   */
/* ---------------------------------------------------------------------------------- */

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

/** Point at `distM` metres from `p` along `bearingDeg` (clockwise from north), on the sphere. */
export function destination(p: LatLon, bearingDeg: number, distM: number): LatLon {
  const d = distM / 1000 / MOON_RADIUS_KM;
  const lat1 = p.latDeg * D2R;
  const lon1 = p.lonDeg * D2R;
  const b = bearingDeg * D2R;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 = lon1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  const lon = ((((lon2 * R2D + 180) % 360) + 360) % 360) - 180;
  return { latDeg: lat2 * R2D, lonDeg: lon };
}

/** Great-circle distance in metres. */
export function distanceM(a: LatLon, b: LatLon): number {
  const dLat = (b.latDeg - a.latDeg) * D2R;
  const dLon = (b.lonDeg - a.lonDeg) * D2R;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latDeg * D2R) * Math.cos(b.latDeg * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * MOON_RADIUS_KM * 1000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Centre plus four points on the edge of the footprint (N, E, S, W). */
export function footprintPoints(center: LatLon, radiusM: number): LatLon[] {
  return [center, ...[0, 90, 180, 270].map((b) => destination(center, b, radiusM))];
}

/* ---------------------------------------------------------------------------------- */
/* Light and Earth visibility over the stay                                            */
/* ---------------------------------------------------------------------------------- */

export interface LightStats {
  /** Hours actually covered by samples inside the stay. */
  coveredH: number;
  sunlitFraction: number;
  earthVisibleFraction: number;
  /** Longest continuous stretch without the Sun, hours (counts the stay's edges). */
  longestDarkH: number;
  /** Longest continuous stretch without Earth in view, hours. */
  longestNoEarthH: number;
  landsInDark: boolean;
  /** Hours from landing to the first sunset; null if the Sun never sets in the stay. */
  hoursToSunset: number | null;
  hoursToEarthset: number | null;
}

const ms = (utc: string) => Date.parse(utc);

/** Keep only the samples inside [startUtc, endUtc]. */
export function clipToStay(samples: EphemerisSample[], startUtc: string, endUtc: string): EphemerisSample[] {
  const t0 = ms(startUtc);
  const t1 = ms(endUtc);
  return samples.filter((s) => {
    const t = ms(s.utc);
    return t >= t0 && t <= t1;
  });
}

/**
 * Each sample stands for the time until the next one (the last one closes the stay), so the
 * covered time equals the sampled span. Longest gaps are only as fine as the step.
 */
export function lightStats(samples: EphemerisSample[]): LightStats | null {
  if (samples.length === 0) return null;
  const t = samples.map((s) => ms(s.utc));
  const single = samples.length === 1;
  const dur = t.map((ti, i) => (i + 1 < t.length ? t[i + 1] - ti : single ? 3_600_000 : 0));
  const total = dur.reduce((a, b) => a + b, 0);
  let sun = 0;
  let earth = 0;
  let dark = 0;
  let maxDark = 0;
  let noEarth = 0;
  let maxNoEarth = 0;
  let sunset: number | null = null;
  let earthset: number | null = null;
  samples.forEach((s, i) => {
    if (s.sun.visible) {
      sun += dur[i];
      dark = 0;
    } else {
      dark += dur[i];
      maxDark = Math.max(maxDark, dark);
      if (sunset === null && i > 0 && samples[i - 1].sun.visible) sunset = t[i] - t[0];
    }
    if (s.earth.visible) {
      earth += dur[i];
      noEarth = 0;
    } else {
      noEarth += dur[i];
      maxNoEarth = Math.max(maxNoEarth, noEarth);
      if (earthset === null && i > 0 && samples[i - 1].earth.visible) earthset = t[i] - t[0];
    }
  });
  const h = (x: number) => x / 3_600_000;
  return {
    coveredH: h(total),
    sunlitFraction: total ? sun / total : 0,
    earthVisibleFraction: total ? earth / total : 0,
    longestDarkH: h(maxDark),
    longestNoEarthH: h(maxNoEarth),
    landsInDark: !samples[0].sun.visible,
    hoursToSunset: sunset === null ? null : h(sunset),
    hoursToEarthset: earthset === null ? null : h(earthset),
  };
}

/** Light and Earth visibility stats directly from a /mission/site response. */
export function lightStatsFromMissionSite(res: MissionSiteResponse, startUtc: string, endUtc: string): LightStats {
  const t0 = ms(startUtc);
  const t1 = ms(endUtc);
  const durH = Math.max(0, (t1 - t0) / 3_600_000);

  const sunsetEv = res.sun.events.find((e) => e.kind === "set");
  const sunsetH = sunsetEv ? Math.max(0, (ms(sunsetEv.utc) - t0) / 3_600_000) : null;

  const earthsetEv = res.earth.events.find((e) => e.kind === "set");
  const earthsetH = earthsetEv ? Math.max(0, (ms(earthsetEv.utc) - t0) / 3_600_000) : null;

  const landsInDark = res.sun.events.length > 0
    ? res.sun.events[0].kind === "rise"
    : res.sun.visibleFraction === 0;

  return {
    coveredH: durH,
    sunlitFraction: res.sun.visibleFraction,
    earthVisibleFraction: res.earth.visibleFraction,
    longestDarkH: res.sun.longestHiddenHours,
    longestNoEarthH: res.earth.longestHiddenHours,
    landsInDark,
    hoursToSunset: sunsetH,
    hoursToEarthset: earthsetH,
  };
}

/** Worst case across the footprint points. */
export function worstLight(all: LightStats[]): LightStats | null {
  if (all.length === 0) return null;
  const minNull = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null);
    return v.length ? Math.min(...v) : null;
  };
  return {
    coveredH: Math.min(...all.map((a) => a.coveredH)),
    sunlitFraction: Math.min(...all.map((a) => a.sunlitFraction)),
    earthVisibleFraction: Math.min(...all.map((a) => a.earthVisibleFraction)),
    longestDarkH: Math.max(...all.map((a) => a.longestDarkH)),
    longestNoEarthH: Math.max(...all.map((a) => a.longestNoEarthH)),
    landsInDark: all.some((a) => a.landsInDark),
    hoursToSunset: minNull(all.map((a) => a.hoursToSunset)),
    hoursToEarthset: minNull(all.map((a) => a.hoursToEarthset)),
  };
}

/* ---------------------------------------------------------------------------------- */
/* Verdict                                                                             */
/* ---------------------------------------------------------------------------------- */

export type Level = "go" | "marginal" | "no-go";

export interface Finding {
  level: Level;
  text: string;
}

export interface Verdict {
  level: Level;
  findings: Finding[];
}

const RANK: Record<Level, number> = { go: 0, marginal: 1, "no-go": 2 };
const f1 = (x: number) => (Math.round(x * 10) / 10).toString();

/** `stayH`: length of the surface stay, hours (to flag ephemeris that covers only part of it). */
export function evaluate(p: MissionParams, light: LightStats | null, slopeDeg: number | null, stayH: number): Verdict {
  const out: Finding[] = [];

  if (!light) {
    out.push({ level: "marginal", text: "No ephemeris samples for this stay." });
  } else {
    if (light.longestDarkH > p.batteryH) {
      out.push({ level: "no-go", text: `Longest shadow ${f1(light.longestDarkH)} h exceeds the ${f1(p.batteryH)} h battery.` });
    } else if (light.longestDarkH > MARGIN * p.batteryH) {
      out.push({ level: "marginal", text: `Longest shadow ${f1(light.longestDarkH)} h is close to the ${f1(p.batteryH)} h battery.` });
    } else {
      out.push({ level: "go", text: `Longest shadow ${f1(light.longestDarkH)} h, battery ${f1(p.batteryH)} h.` });
    }
    if (light.landsInDark) out.push({ level: "marginal", text: "Landing time is in shadow." });
    if (light.earthVisibleFraction === 0) {
      out.push({ level: "no-go", text: "Earth never in view: no direct-to-Earth link." });
    } else if (light.earthVisibleFraction < 0.5) {
      out.push({ level: "marginal", text: `Earth in view only ${Math.round(light.earthVisibleFraction * 100)}% of the stay.` });
    }
    if (light.coveredH < stayH * 0.9) {
      out.push({ level: "marginal", text: `Data covers ${f1(light.coveredH / 24)} of ${f1(stayH / 24)} days.` });
    }
  }

  if (slopeDeg === null) {
    out.push({ level: "marginal", text: "No slope data for this footprint." });
  } else if (slopeDeg > p.maxSlopeDeg) {
    out.push({ level: "no-go", text: `Worst slope ${f1(slopeDeg)}° exceeds the ${f1(p.maxSlopeDeg)}° limit.` });
  } else if (slopeDeg > MARGIN * p.maxSlopeDeg) {
    out.push({ level: "marginal", text: `Worst slope ${f1(slopeDeg)}° is close to the ${f1(p.maxSlopeDeg)}° limit.` });
  } else {
    out.push({ level: "go", text: `Worst slope ${f1(slopeDeg)}°, limit ${f1(p.maxSlopeDeg)}°.` });
  }

  const level = out.reduce<Level>((acc, x) => (RANK[x.level] > RANK[acc] ? x.level : acc), "go");
  out.sort((a, b) => RANK[b.level] - RANK[a.level]);
  return { level, findings: out };
}

/* ---------------------------------------------------------------------------------- */
/* Slope from the global texture (browser only)                                        */
/* ---------------------------------------------------------------------------------- */

/**
 * public/moon/moon_slope_4k.png: simple cylindrical, row 0 = 90N, column 0 = 180W.
 * R, G = 128 + 127 * clip(dh/dEast, dh/dNorth / SLOPE_SCALE). See moon_textures.json.
 * One pixel is about 2.7 km, so slopes are smoothed: a coarse screen, not a landing survey.
 */
export const SLOPE_TEXTURE_URL = "/moon/moon_slope_4k.png";
const SLOPE_SCALE = 0.8;

export function decodeSlopeDeg(r: number, g: number): number {
  const ge = ((r - 128) / 127) * SLOPE_SCALE;
  const gn = ((g - 128) / 127) * SLOPE_SCALE;
  return Math.atan(Math.hypot(ge, gn)) * R2D;
}

interface SlopeImage {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

let slopeImage: Promise<SlopeImage> | null = null;

function loadSlopeImage(url = SLOPE_TEXTURE_URL): Promise<SlopeImage> {
  if (!slopeImage) {
    slopeImage = new Promise<SlopeImage>((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext("2d", { willReadFrequently: true });
        if (!ctx) return reject(new Error("no 2D canvas"));
        ctx.drawImage(img, 0, 0);
        resolve({ w: c.width, h: c.height, data: ctx.getImageData(0, 0, c.width, c.height).data });
      };
      img.onerror = () => reject(new Error(`could not load ${url}`));
      img.src = url;
    }).catch((e) => {
      slopeImage = null; // allow a retry
      throw e;
    });
  }
  return slopeImage;
}

/** Worst slope (degrees) over every texture pixel that touches the landing footprint. */
export function maxSlopeFromImage(img: SlopeImage, center: LatLon, radiusM: number): number {
  const { w, h, data } = img;
  const pxDeg = 360 / w;
  const pxM = pxDeg * D2R * MOON_RADIUS_KM * 1000;
  const reachM = radiusM + pxM * 0.75; // footprint edge plus half a pixel diagonal
  const row0 = Math.floor(((90 - center.latDeg) / 180) * h);
  const col0 = Math.floor(((center.lonDeg + 180) / 360) * w);
  const dRows = Math.ceil(reachM / pxM);
  const cosLat = Math.max(Math.cos(center.latDeg * D2R), 1e-6);
  const dCols = Math.min(Math.ceil(w / 2), Math.ceil(reachM / (pxM * cosLat)));
  let worst = -1;
  for (let r = row0 - dRows; r <= row0 + dRows; r++) {
    if (r < 0 || r >= h) continue;
    const lat = 90 - ((r + 0.5) / h) * 180;
    for (let dc = -dCols; dc <= dCols; dc++) {
      const c = (((col0 + dc) % w) + w) % w;
      const lon = ((c + 0.5) / w) * 360 - 180;
      const inside = (r === row0 && dc === 0) || distanceM(center, { latDeg: lat, lonDeg: lon }) <= reachM;
      if (!inside) continue;
      const i = (r * w + c) * 4;
      worst = Math.max(worst, decodeSlopeDeg(data[i], data[i + 1]));
    }
  }
  return worst;
}

export async function maxSlopeInFootprint(center: LatLon, radiusM: number): Promise<number> {
  return maxSlopeFromImage(await loadSlopeImage(), center, radiusM);
}
