/**
 * Landing viability / risk scoring (pure functions, no I/O).
 *
 * Hard gates first: any fail => viability = 0.
 * Otherwise viability multiplies the four margins (each weighted 1/4): a weighted geometric
 * mean, i.e. the weighted sum of log-margins, exponentiated, scaled to [0, 100]. One weak
 * factor pulls the whole score down; a factor at its limit (margin 0) gives 0.
 *
 * Layer rasters use the same sense: 0 = unsuitable, 100 = best.
 * `risk = 100 - viability` is provided for red=bad overlays.
 */
// Type-only imports keep this file runnable with plain `node` (scripts/score-site.mts).
import type { LatLon, MissionSiteRequest, MissionSiteResponse, Spacecraft } from "./schemas";

export const DEFAULT_COMMS_OUTAGE_HOURS = 6;

/** Default craft limits when catalog fields are still placeholders. */
export const DEFAULT_LANDING_LIMITS = {
  batteryAutonomyHours: 72,
  maxCommsOutageHours: DEFAULT_COMMS_OUTAGE_HOURS,
  maxLandingSlopeDeg: 15,
  maxRoughnessM: 0.5,
  landingAccuracyM: 100,
  defaultSurfaceStayHours: 336,
} as const;

/** Exponents of the four margins in the product; they sum to 1. */
export const RISK_WEIGHTS = {
  slope: 0.25,
  roughness: 0.25,
  power: 0.25,
  comms: 0.25,
} as const;

/**
 * Weighted geometric mean of 0-100 scores: 100 * exp(sum w_i * ln(s_i / 100)) / sum w_i.
 * Any score at 0 gives 0.
 */
export function combineScores(scores: readonly number[], weights: readonly number[]): number {
  let logSum = 0;
  let wSum = 0;
  for (let i = 0; i < scores.length; i++) {
    const s = Math.max(0, Math.min(100, scores[i])) / 100;
    if (s <= 0) return 0;
    logSum += weights[i] * Math.log(s);
    wSum += weights[i];
  }
  return wSum > 0 ? 100 * Math.exp(logSum / wSum) : 0;
}

export type RiskGate = "slope" | "roughness" | "power" | "comms";

export interface LandingRiskLimits {
  batteryAutonomyHours: number;
  maxCommsOutageHours: number;
  maxLandingSlopeDeg: number;
  maxRoughnessM: number;
  landingAccuracyM: number;
}

export interface RiskFactorMeasurement {
  /** Worst slope (deg) inside the landing accuracy disk. */
  slopeWorstDeg: number;
  /** Worst roughness (m) inside the disk. */
  roughnessWorstM: number;
  /** Longest continuous stretch without Sun in the surface-stay window (hours). */
  maxDarkGapHours: number;
  /** Longest continuous stretch without Earth in the surface-stay window (hours). */
  maxNoEarthGapHours: number;
}

export interface ScoredRiskFactor {
  score: number;
  gateFailed: boolean;
  worst: number;
  limit: number;
}

export interface LandingRiskResult {
  viability: number;
  risk: number;
  suitable: boolean;
  failedGates: RiskGate[];
  factors: {
    slope: ScoredRiskFactor;
    roughness: ScoredRiskFactor;
    power: ScoredRiskFactor;
    comms: ScoredRiskFactor;
  };
  weights: typeof RISK_WEIGHTS;
  diskRadiusM: number;
}

export function landingLimitsFromSpacecraft(craft: Pick<
  Spacecraft,
  | "batteryAutonomyHours"
  | "maxCommsOutageHours"
  | "maxLandingSlopeDeg"
  | "maxRoughnessM"
  | "landingAccuracyM"
>): LandingRiskLimits {
  return {
    batteryAutonomyHours: craft.batteryAutonomyHours ?? DEFAULT_LANDING_LIMITS.batteryAutonomyHours,
    maxCommsOutageHours: craft.maxCommsOutageHours ?? DEFAULT_LANDING_LIMITS.maxCommsOutageHours,
    maxLandingSlopeDeg: craft.maxLandingSlopeDeg ?? DEFAULT_LANDING_LIMITS.maxLandingSlopeDeg,
    maxRoughnessM: craft.maxRoughnessM ?? DEFAULT_LANDING_LIMITS.maxRoughnessM,
    landingAccuracyM: craft.landingAccuracyM ?? DEFAULT_LANDING_LIMITS.landingAccuracyM,
  };
}

/** Margin score: 100 at 0 hazard, 0 at the limit (caller must gate separately). */
export function marginScore(worst: number, limit: number): number {
  if (limit <= 0) return worst > 0 ? 0 : 100;
  return Math.max(0, Math.min(100, (1 - worst / limit) * 100));
}

/**
 * Longest run of `false` in a regular time series.
 * `stepHours` is the sample spacing (e.g. 0.5 for 30 min).
 */
export function maxContinuousGapHours(visible: readonly boolean[], stepHours: number): number {
  if (visible.length === 0 || stepHours <= 0) return 0;
  let best = 0;
  let run = 0;
  for (const v of visible) {
    if (!v) {
      run += stepHours;
      if (run > best) best = run;
    } else {
      run = 0;
    }
  }
  return best;
}

/** Offsets (east, north) in metres covering a filled disk of radius `radiusM`. */
export function diskSampleOffsetsM(radiusM: number, stepM: number): { eastM: number; northM: number }[] {
  const step = Math.max(stepM, 1);
  const r = Math.max(radiusM, 0);
  const out: { eastM: number; northM: number }[] = [{ eastM: 0, northM: 0 }];
  if (r === 0) return out;
  const r2 = r * r;
  for (let e = -r; e <= r; e += step) {
    for (let n = -r; n <= r; n += step) {
      if (e === 0 && n === 0) continue;
      if (e * e + n * n <= r2) out.push({ eastM: e, northM: n });
    }
  }
  return out;
}

export function evaluateLandingRisk(
  limits: LandingRiskLimits,
  m: RiskFactorMeasurement,
): LandingRiskResult {
  const slopeGate = m.slopeWorstDeg > limits.maxLandingSlopeDeg;
  const roughGate = m.roughnessWorstM > limits.maxRoughnessM;
  const powerGate = m.maxDarkGapHours > limits.batteryAutonomyHours;
  const commsGate = m.maxNoEarthGapHours > limits.maxCommsOutageHours;

  const failedGates: RiskGate[] = [];
  if (slopeGate) failedGates.push("slope");
  if (roughGate) failedGates.push("roughness");
  if (powerGate) failedGates.push("power");
  if (commsGate) failedGates.push("comms");

  const factors = {
    slope: {
      score: marginScore(m.slopeWorstDeg, limits.maxLandingSlopeDeg),
      gateFailed: slopeGate,
      worst: m.slopeWorstDeg,
      limit: limits.maxLandingSlopeDeg,
    },
    roughness: {
      score: marginScore(m.roughnessWorstM, limits.maxRoughnessM),
      gateFailed: roughGate,
      worst: m.roughnessWorstM,
      limit: limits.maxRoughnessM,
    },
    power: {
      score: marginScore(m.maxDarkGapHours, limits.batteryAutonomyHours),
      gateFailed: powerGate,
      worst: m.maxDarkGapHours,
      limit: limits.batteryAutonomyHours,
    },
    comms: {
      score: marginScore(m.maxNoEarthGapHours, limits.maxCommsOutageHours),
      gateFailed: commsGate,
      worst: m.maxNoEarthGapHours,
      limit: limits.maxCommsOutageHours,
    },
  };

  const suitable = failedGates.length === 0;
  const viability = suitable
    ? combineScores(
        [factors.slope.score, factors.roughness.score, factors.power.score, factors.comms.score],
        [RISK_WEIGHTS.slope, RISK_WEIGHTS.roughness, RISK_WEIGHTS.power, RISK_WEIGHTS.comms],
      )
    : 0;

  return {
    viability,
    risk: 100 - viability,
    suitable,
    failedGates,
    factors,
    weights: RISK_WEIGHTS,
    diskRadiusM: limits.landingAccuracyM,
  };
}

/**
 * Infer worst slope in the accuracy disk from the landable% curve:
 * landablePct(X) = fraction of disk with slope ≤ X → worst ≈ X where landable ≈ 99%.
 */
export function slopeWorstFromLandable(
  landable: readonly { maxSlopeDeg: number; landablePct: number }[],
): number {
  const sorted = [...landable].sort((a, b) => a.maxSlopeDeg - b.maxSlopeDeg);
  if (sorted.length === 0) return 0;
  const target = 99;
  for (let i = 0; i < sorted.length; i++) {
    const b = sorted[i]!;
    if (b.landablePct >= target) {
      if (i === 0) return b.maxSlopeDeg;
      const a = sorted[i - 1]!;
      const span = b.landablePct - a.landablePct;
      const t = span <= 1e-9 ? 1 : (target - a.landablePct) / span;
      return a.maxSlopeDeg + t * (b.maxSlopeDeg - a.maxSlopeDeg);
    }
  }
  return sorted[sorted.length - 1]!.maxSlopeDeg;
}

export interface MissionSiteLike {
  sun: { longestHiddenHours: number; visibleFraction: number };
  earth: { longestHiddenHours: number; visibleFraction: number };
  landable?: readonly { maxSlopeDeg: number; landablePct: number }[] | null;
  skyline?: { maxDeg: number; minDeg: number };
}

/**
 * Build risk measurements from live `/mission/site` (Sun/Earth gaps + DEM landable curve).
 * Roughness is not in that payload yet → soft estimate from slope so the gate stays defined.
 */
export function measurementsFromMissionSite(
  site: MissionSiteLike,
  limits: LandingRiskLimits,
): RiskFactorMeasurement {
  const slopeWorstDeg = site.landable?.length
    ? slopeWorstFromLandable(site.landable)
    : Math.max(0, -(site.skyline?.minDeg ?? 0));
  // Heuristic until a roughness raster is exposed: ~2 cm per degree of worst slope, capped.
  const roughnessWorstM = Math.min(limits.maxRoughnessM * 1.5, Math.max(0.02, slopeWorstDeg * 0.02));
  return {
    slopeWorstDeg,
    roughnessWorstM,
    maxDarkGapHours: site.sun.longestHiddenHours,
    maxNoEarthGapHours: site.earth.longestHiddenHours,
  };
}

/** Earth → Moon transfer, launch to landing: 3 d 3 h 0 min 36 s (team value, apps/web/lib/mission.ts). */
export const DEFAULT_TRANSFER_HOURS = 3 * 24 + 3 + 36 / 3600;
/** Longest window /mission/site accepts, days. */
const MISSION_SITE_MAX_DAYS = 400;
/**
 * /mission/site answers for the 1 km grid cell holding the point, so footprint points closer
 * than half a cell repeat the centre; below this radius only the centre is queried.
 */
export const FOOTPRINT_MIN_RADIUS_M = 500;

/** Everything the user picks for a landing score. */
export interface LandingScoreInput {
  site: LatLon;
  /** Launch instant (ISO UTC); landing = launch + transferHours. Sets where the Sun and Earth are. */
  launchUtc: string;
  transferHours?: number;
  /** Days on the surface; sets the window over which dark and comms gaps are measured. */
  surfaceDays: number;
  batteryAutonomyHours: number;
  maxCommsOutageHours: number;
  maxLandingSlopeDeg: number;
  maxRoughnessM: number;
  /** Landing precision (footprint radius), metres. */
  landingAccuracyM: number;
}

export interface LandingScore {
  arrivalUtc: string;
  /** Days actually scored (capped at the API's 400 d window). */
  scoredDays: number;
  limits: LandingRiskLimits;
  /** Points queried: the site, plus N/E/S/W at the precision radius when it spans cells. */
  footprint: LatLon[];
  /** One /mission/site answer per footprint point, centre first. */
  samples: MissionSiteResponse[];
  /** Worst value of each factor over the footprint. */
  measurements: RiskFactorMeasurement;
  result: LandingRiskResult;
}

const isoUtc = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** Point at `distM` metres from `p` along `bearingDeg` (clockwise from north), on the sphere. */
function destinationOnMoon(p: LatLon, bearingDeg: number, distM: number): LatLon {
  const d2r = Math.PI / 180;
  const d = distM / R_MOON_M;
  const lat1 = p.latDeg * d2r;
  const lon1 = p.lonDeg * d2r;
  const b = bearingDeg * d2r;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 = lon1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  const lonDeg = ((((lon2 / d2r + 180) % 360) + 360) % 360) - 180;
  return { latDeg: lat2 / d2r, lonDeg };
}

export function landingFootprint(site: LatLon, radiusM: number): LatLon[] {
  if (radiusM < FOOTPRINT_MIN_RADIUS_M) return [site];
  return [site, ...[0, 90, 180, 270].map((b) => destinationOnMoon(site, b, radiusM))];
}

/**
 * Score a landing from the user's choices: launch time → landing instant, surface days → the
 * window, precision → footprint points (worst case wins), craft limits → gates and margins.
 * `missionSite` is the /mission/site call (ApiClient.missionSite or a plain fetch).
 */
export async function scoreLanding(
  input: LandingScoreInput,
  missionSite: (req: MissionSiteRequest) => Promise<MissionSiteResponse>,
): Promise<LandingScore> {
  const limits: LandingRiskLimits = {
    batteryAutonomyHours: input.batteryAutonomyHours,
    maxCommsOutageHours: input.maxCommsOutageHours,
    maxLandingSlopeDeg: input.maxLandingSlopeDeg,
    maxRoughnessM: input.maxRoughnessM,
    landingAccuracyM: input.landingAccuracyM,
  };
  const arrivalMs = Date.parse(input.launchUtc) + (input.transferHours ?? DEFAULT_TRANSFER_HOURS) * 3_600_000;
  if (!Number.isFinite(arrivalMs)) throw new Error(`invalid launchUtc: ${input.launchUtc}`);
  const arrivalUtc = isoUtc(arrivalMs);
  const scoredDays = Math.min(MISSION_SITE_MAX_DAYS, Math.max(1 / 24, input.surfaceDays));
  const footprint = landingFootprint(input.site, input.landingAccuracyM);

  const samples = await Promise.all(
    footprint.map((p) =>
      missionSite({
        site: p,
        startUtc: arrivalUtc,
        days: scoredDays,
        constraints: {
          maxDarkHours: limits.batteryAutonomyHours,
          maxBlackoutHours: limits.maxCommsOutageHours,
          maxSlopeDeg: limits.maxLandingSlopeDeg,
        },
      }),
    ),
  );
  const each = samples.map((s) => measurementsFromMissionSite(s, limits));
  const worst = (k: keyof RiskFactorMeasurement) => Math.max(...each.map((m) => m[k]));
  const measurements: RiskFactorMeasurement = {
    slopeWorstDeg: worst("slopeWorstDeg"),
    roughnessWorstM: worst("roughnessWorstM"),
    maxDarkGapHours: worst("maxDarkGapHours"),
    maxNoEarthGapHours: worst("maxNoEarthGapHours"),
  };
  return {
    arrivalUtc,
    scoredDays,
    limits,
    footprint,
    samples,
    measurements,
    result: evaluateLandingRisk(limits, measurements),
  };
}

/**
 * Synthetic factor measurements for UI/pipeline stubs until real DEM + ephemeris exist.
 * South-polar sites look better; equatorial look worse. Deterministic from lat/lon.
 */
export function placeholderMeasurements(
  latDeg: number,
  lonDeg: number,
  limits: LandingRiskLimits,
): RiskFactorMeasurement {
  const polar = Math.min(1, Math.max(0, (Math.abs(latDeg) - 70) / 20)); // 0 at ≤70°, 1 at ≥90°
  const lonWave = 0.5 + 0.5 * Math.sin((lonDeg * Math.PI) / 180);
  const slopeWorstDeg = 4 + (1 - polar) * 18 + lonWave * 3;
  const roughnessWorstM = 0.05 + (1 - polar) * 0.8 + lonWave * 0.1;
  const maxDarkGapHours = limits.batteryAutonomyHours * (0.15 + (1 - polar) * 0.9);
  const maxNoEarthGapHours = limits.maxCommsOutageHours * (0.2 + (latDeg < -85 ? 0.2 : 0.7) * (1 - polar * 0.5));
  return {
    slopeWorstDeg,
    roughnessWorstM,
    maxDarkGapHours,
    maxNoEarthGapHours,
  };
}

/** South polar stereo extent used by the placeholder / default risk map (to 80°S). */
export const RISK_MAP_EXTENT_M = [-304_000, -304_000, 304_000, 304_000] as const;
export const RISK_MAP_DEFAULT_RESOLUTION_M = 2375;
const R_MOON_M = 1_737_400;

export interface RiskMapContext {
  landingUtc: string;
  surfaceStayHours: number;
}

/**
 * Hook for real data: replace this to sample DEM disk + ephemeris gaps at (lat, lon).
 * Signature stays stable so `/risk/map` and point `/risk` share one path.
 */
export type RiskMeasurementSampler = (
  latDeg: number,
  lonDeg: number,
  limits: LandingRiskLimits,
  ctx: RiskMapContext,
) => RiskFactorMeasurement;

export const defaultRiskSampler: RiskMeasurementSampler = (lat, lon, limits, _ctx) =>
  placeholderMeasurements(lat, lon, limits);

function stereoToLatLon(xM: number, yM: number): { latDeg: number; lonDeg: number } {
  const rho = Math.hypot(xM, yM);
  const latDeg = ((2 * Math.atan(rho / (2 * R_MOON_M)) - Math.PI / 2) * 180) / Math.PI;
  const lonDeg = (Math.atan2(xM, yM) * 180) / Math.PI;
  return { latDeg, lonDeg };
}

function rho80S(): number {
  // 2 R tan((90-80)/2 °) in metres — disk to 80°S
  return 2 * R_MOON_M * Math.tan(((10 / 2) * Math.PI) / 180);
}

export interface BuiltRiskMapGrid {
  width: number;
  height: number;
  extentM: readonly [number, number, number, number];
  resolutionM: number;
  /** Row-major; -1 = outside disk / nodata. */
  values: number[];
}

/**
 * Build a parametric viability grid for the current craft limits + mission window.
 * Swap `sampler` for real DEM/ephemeris; UI/API keep calling this (or the Python twin).
 */
export function buildParametricRiskMap(
  limits: LandingRiskLimits,
  ctx: RiskMapContext,
  opts: { resolutionM?: number; sampler?: RiskMeasurementSampler } = {},
): BuiltRiskMapGrid {
  const resolutionM = opts.resolutionM ?? RISK_MAP_DEFAULT_RESOLUTION_M;
  const sampler = opts.sampler ?? defaultRiskSampler;
  const [xmin, ymin, xmax, ymax] = RISK_MAP_EXTENT_M;
  const width = Math.max(1, Math.round((xmax - xmin) / resolutionM));
  const height = Math.max(1, Math.round((ymax - ymin) / resolutionM));
  const values = new Array<number>(width * height);
  const rMax = rho80S();

  for (let row = 0; row < height; row++) {
    const y = ymax - (row + 0.5) * resolutionM;
    for (let col = 0; col < width; col++) {
      const x = xmin + (col + 0.5) * resolutionM;
      const i = row * width + col;
      if (x * x + y * y > rMax * rMax) {
        values[i] = -1;
        continue;
      }
      const { latDeg, lonDeg } = stereoToLatLon(x, y);
      const measured = sampler(latDeg, lonDeg, limits, ctx);
      values[i] = evaluateLandingRisk(limits, measured).viability;
    }
  }

  return { width, height, extentM: RISK_MAP_EXTENT_M, resolutionM, values };
}
