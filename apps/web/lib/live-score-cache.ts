/**
 * Live landing scores (scoreLanding over /mission/site, ~30-60 s each) remembered in
 * localStorage, so a site already scored for the same mission comes back instantly, also
 * after a reload, and the sites list can show it instead of the local placeholder.
 *
 * The key is everything scoreLanding depends on: the point, launch instant, transfer time,
 * surface days and the five limits (precision included: the sigma of the landing dispersion).
 * v2: scores are the expectation over a normal dispersion, no longer the worst footprint point.
 * Storage can be missing or full; every access is guarded and the app works without it.
 */
import type { LandingRiskLimits, LatLon, MissionSiteResponse, RiskEvaluateResponse } from "@lunar/contracts";

export interface ScoreMission {
  launchUtc: string;
  transferHours: number;
  surfaceDays: number;
  limits: LandingRiskLimits;
}

export interface CachedScore {
  risk: RiskEvaluateResponse;
  /** Centre /mission/site answer, shown in the mission panel. */
  missionSite: MissionSiteResponse | null;
  savedAt: number;
}

const STORAGE_KEY = "astrea.liveScores.v2";
/** Oldest entries are dropped past this; one entry is a few kB. */
const MAX_ENTRIES = 300;

export function scoreKey(site: LatLon, m: ScoreMission): string {
  const l = m.limits;
  return [
    site.latDeg.toFixed(5),
    site.lonDeg.toFixed(5),
    m.launchUtc,
    m.transferHours.toFixed(3),
    m.surfaceDays.toFixed(4),
    l.batteryAutonomyHours,
    l.maxCommsOutageHours,
    l.maxLandingSlopeDeg,
    l.maxRoughnessM,
    l.landingAccuracyM,
  ].join("|");
}

let memory: Record<string, CachedScore> | null = null;

function load(): Record<string, CachedScore> {
  if (memory) return memory;
  memory = {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) memory = JSON.parse(raw) as Record<string, CachedScore>;
  } catch {
    // No storage or a corrupt entry: start empty.
  }
  return memory;
}

export function getCachedScore(key: string): CachedScore | undefined {
  return load()[key];
}

export function saveScore(key: string, risk: RiskEvaluateResponse, missionSite: MissionSiteResponse | null): void {
  const all = load();
  all[key] = { risk, missionSite, savedAt: Date.now() };
  const keys = Object.keys(all);
  if (keys.length > MAX_ENTRIES) {
    keys
      .sort((a, b) => all[a].savedAt - all[b].savedAt)
      .slice(0, keys.length - MAX_ENTRIES)
      .forEach((k) => delete all[k]);
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Full or unavailable: the score still lives in memory for this visit.
  }
}
