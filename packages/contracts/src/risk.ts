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
  maxRoughnessM: 10, // terrain relief: RMS height in each 1 km cell (m), see measurementsFromMissionSite
  landingAccuracyM: 100,
  defaultSurfaceStayHours: 336,
} as const;

/**
 * Colour scale for risk scoring (viability 0 → 100): red and fully transparent at 0, yellow
 * half-opaque at 12, green from 45 up. Skewed toward the low end because expected viability
 * under a km-scale landing dispersion rarely goes past ~30 even at the best sites.
 * Stops are [t, r, g, b, alpha 0-1].
 */
export const RISK_SCALE: readonly (readonly [number, number, number, number, number])[] = [
  [0, 239, 68, 68, 0],
  [0.12, 234, 179, 8, 0.6],
  [0.45, 34, 197, 94, 0.95],
  [1, 34, 197, 94, 1],
];

/** RGBA (0-255 colour, 0-1 alpha) on RISK_SCALE for viability as a fraction 0-1. */
export function riskScaleRgba(v01: number): [number, number, number, number] {
  const t = Math.max(0, Math.min(1, Number.isFinite(v01) ? v01 : 0));
  for (let i = 0; i < RISK_SCALE.length - 1; i++) {
    const a = RISK_SCALE[i];
    const b = RISK_SCALE[i + 1];
    if (t <= b[0]) {
      const f = (t - a[0]) / (b[0] - a[0] || 1);
      const mix = (k: number) => a[k] + (b[k] - a[k]) * f;
      return [Math.round(mix(1)), Math.round(mix(2)), Math.round(mix(3)), mix(4)];
    }
  }
  const z = RISK_SCALE[RISK_SCALE.length - 1];
  return [z[1], z[2], z[3], z[4]];
}

/** The scale as a CSS gradient (left = 0, right = 100), for legends. */
export const RISK_SCALE_CSS = `linear-gradient(90deg, ${RISK_SCALE.map(
  ([t, r, g, b, a]) => `rgba(${r}, ${g}, ${b}, ${a}) ${t * 100}%`,
).join(", ")})`;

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
  surface?: { roughnessM?: number | null } | null;
}

/**
 * Build risk measurements from live `/mission/site` (Sun/Earth gaps + DEM landable curve +
 * the cell's roughness). Servers without the surface map send no roughness → soft estimate
 * from slope so the gate stays defined.
 */
export function measurementsFromMissionSite(
  site: MissionSiteLike,
  limits: LandingRiskLimits,
): RiskFactorMeasurement {
  const slopeWorstDeg = site.landable?.length
    ? slopeWorstFromLandable(site.landable)
    : Math.max(0, -(site.skyline?.minDeg ?? 0));
  const measuredRoughness = site.surface?.roughnessM;
  // Terrain relief: the 1 km cell's RMS height about its best-fit plane (m), the same as the map's
  // viability layer. Without it, a rough stand-in from the worst slope (~0.5 m of relief per degree).
  const roughnessWorstM =
    typeof measuredRoughness === "number" && Number.isFinite(measuredRoughness)
      ? measuredRoughness
      : Math.min(limits.maxRoughnessM * 1.5, Math.max(0.5, slopeWorstDeg * 0.5));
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

/**
 * Landing dispersion: the touchdown point follows a 2-D normal distribution around the aimed
 * point, standard deviation sigma = the landing precision (`landingAccuracyM`). Every score is
 * the expectation over it, the same as the maps (services/api/app/core/gauss.py).
 *
 * For one site we approximate that expectation with 5 points: the centre (weight 1/3) and N/E/S/W
 * at sqrt(3)·sigma (1/6 each). Along each axis that is the 3-point Gauss-Hermite rule, exact for
 * polynomials up to degree 5. When sqrt(3)·sigma is under half a grid cell the ring points would
 * repeat the centre, so only the centre is scored.
 */
export const DISPERSION_RING_SIGMAS = Math.sqrt(3);
export const DISPERSION_CENTRE_WEIGHT = 1 / 3;

export interface DispersionPoint {
  site: LatLon;
  weight: number;
}

export function landingDispersionPoints(site: LatLon, sigmaM: number): DispersionPoint[] {
  const r = DISPERSION_RING_SIGMAS * Math.max(0, sigmaM);
  if (r < FOOTPRINT_MIN_RADIUS_M) return [{ site, weight: 1 }];
  const ring = (1 - DISPERSION_CENTRE_WEIGHT) / 4;
  return [
    { site, weight: DISPERSION_CENTRE_WEIGHT },
    ...[0, 90, 180, 270].map((b) => ({ site: destinationOnMoon(site, b, r), weight: ring })),
  ];
}

/** Points scored for a landing with dispersion sigma (centre first). */
export function landingFootprint(site: LatLon, sigmaM: number): LatLon[] {
  return landingDispersionPoints(site, sigmaM).map((p) => p.site);
}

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
  /** Landing precision: standard deviation of the normal landing dispersion, metres. */
  landingAccuracyM: number;
}

export interface LandingScore {
  arrivalUtc: string;
  /** Days actually scored (capped at the API's 400 d window). */
  scoredDays: number;
  limits: LandingRiskLimits;
  /** Points queried: the site, plus N/E/S/W at sqrt(3)·sigma when that spans cells. */
  footprint: LatLon[];
  /** Weight of each footprint point in the expectation (sums to 1). */
  weights: number[];
  /** One /mission/site answer per footprint point, centre first. */
  samples: MissionSiteResponse[];
  /** Factor values at the centre (what the factor bars show). */
  measurements: RiskFactorMeasurement;
  /** Score of each footprint point on its own, centre first. */
  pointResults: LandingRiskResult[];
  /**
   * Gates and factors of the centre; `viability` / `risk` are the expectation over the landing
   * dispersion (what the map shows at this point).
   */
  result: LandingRiskResult;
  /** Probability of touching down where every gate passes. */
  passProbability: number;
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

/**
 * Score a landing from the user's choices: launch time → landing instant, surface days → the
 * window, precision → sigma of the normal landing dispersion (expected viability over it),
 * craft limits → gates and margins.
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
  const dispersion = landingDispersionPoints(input.site, input.landingAccuracyM);
  const footprint = dispersion.map((d) => d.site);
  const weights = dispersion.map((d) => d.weight);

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
  const pointResults = each.map((m) => evaluateLandingRisk(limits, m));
  const expectedViability = pointResults.reduce((acc, r, i) => acc + weights[i]! * r.viability, 0);
  const passProbability = pointResults.reduce((acc, r, i) => acc + weights[i]! * (r.suitable ? 1 : 0), 0);
  const centre = pointResults[0]!;
  return {
    arrivalUtc,
    scoredDays,
    limits,
    footprint,
    weights,
    samples,
    measurements: each[0]!,
    pointResults,
    result: { ...centre, viability: expectedViability, risk: 100 - expectedViability },
    passProbability,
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
 * Expectation of a grid under a normal landing dispersion: normalised Gaussian convolution with
 * sigma `sigmaPx` cells (square cells), separable, truncated at 3 sigma. Cells marked unknown
 * (`value < 0`, e.g. -1 outside the map disk) carry no weight and stay unknown.
 * Twin of `expect_uniform` in services/api/app/core/gauss.py.
 */
export function gaussianExpectationGrid(
  values: readonly number[],
  width: number,
  height: number,
  sigmaPx: number,
): number[] {
  if (!(sigmaPx >= 0.1)) return [...values];
  const sx = Math.min(sigmaPx, width);
  const sy = Math.min(sigmaPx, height);
  const kernel = (s: number) => {
    const r = Math.ceil(3 * s);
    const k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-0.5 * ((i - r) / s) ** 2));
    const sum = k.reduce((a, b) => a + b, 0);
    return { r, k: k.map((x) => x / sum) };
  };
  const kx = kernel(sx);
  const ky = kernel(sy);
  const n = width * height;
  const num = new Float64Array(n);
  const den = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (values[i]! >= 0) {
      num[i] = values[i]!;
      den[i] = 1;
    }
  }
  const clamp = (v: number, hi: number) => (v < 0 ? 0 : v > hi ? hi : v);
  const pass = (src: Float64Array, horizontal: boolean) => {
    const { r, k } = horizontal ? kx : ky;
    const out = new Float64Array(n);
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        let acc = 0;
        for (let j = -r; j <= r; j++) {
          const idx = horizontal
            ? row * width + clamp(col + j, width - 1)
            : clamp(row + j, height - 1) * width + col;
          acc += k[j + r]! * src[idx]!;
        }
        out[row * width + col] = acc;
      }
    }
    return out;
  };
  const numB = pass(pass(num, true), false);
  const denB = pass(pass(den, true), false);
  return values.map((v, i) => (v >= 0 && denB[i]! > 1e-9 ? numB[i]! / denB[i]! : v));
}

/**
 * Build a parametric viability grid for the current craft limits + mission window.
 * Swap `sampler` for real DEM/ephemeris; UI/API keep calling this (or the Python twin).
 * Each cell is the expected viability under a normal landing dispersion of sigma
 * `opts.sigmaM` (default: the landing precision, `limits.landingAccuracyM`).
 */
export function buildParametricRiskMap(
  limits: LandingRiskLimits,
  ctx: RiskMapContext,
  opts: { resolutionM?: number; sampler?: RiskMeasurementSampler; sigmaM?: number } = {},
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

  const sigmaM = opts.sigmaM ?? limits.landingAccuracyM;
  const expected = gaussianExpectationGrid(values, width, height, sigmaM / resolutionM);
  return { width, height, extentM: RISK_MAP_EXTENT_M, resolutionM, values: expected };
}
