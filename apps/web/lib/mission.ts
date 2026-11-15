/**
 * Landing mission parameters (pure functions). Owner: W1. The launch vehicle is fixed (SLS Block 1);
 * what the user tunes is the landing: battery, slope tolerance, landing precision, comms outage and
 * roughness. They are also the gates of the landing risk score. The surface stay is the home
 * "Lunar Stay" dates (arrival → departure), not a parameter here.
 */
import type { LandingRiskLimits } from "@lunar/contracts";

/** The only selectable launch vehicle (team decision). Other architectures stay in the data. */
export const MISSION_VEHICLE_ID = "sls-block-1";

export interface MissionParams {
  /** Hours the lander survives without sunlight. */
  batteryH: number;
  /** Maximum tolerable landing slope, degrees. */
  maxSlopeDeg: number;
  /** Landing precision: radius of the landing footprint, metres. */
  precisionM: number;
  /** Longest tolerable stretch without a direct-to-Earth link, hours. */
  maxCommsOutageH: number;
  /** Maximum tolerable surface roughness, metres. */
  maxRoughnessM: number;
}

export const MISSION_LIMITS = {
  batteryH: { min: 10, max: 100, step: 1 },
  maxSlopeDeg: { min: 0, max: 20, step: 0.5 },
  precisionM: { min: 50, max: 5000, step: 50 },
  maxCommsOutageH: { min: 1, max: 336, step: 1 },
  maxRoughnessM: { min: 0.05, max: 2, step: 0.05 },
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
  batteryH: 24,
  maxSlopeDeg: 8,
  precisionM: 100,
  maxCommsOutageH: 6,
  maxRoughnessM: 0.5,
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Coerce anything (e.g. old localStorage data) into valid parameters. */
export function sanitizeMission(x: unknown): MissionParams {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const pick = (k: keyof MissionParams) => {
    const v = o[k];
    const lim = MISSION_LIMITS[k];
    return typeof v === "number" && Number.isFinite(v) ? clamp(v, lim.min, lim.max) : MISSION_DEFAULT[k];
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
