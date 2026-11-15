/**
 * Best landing site inside a zone the user accepts.
 *
 * The user picks a target (x, y) on the south polar map and a radius they are willing to
 * accept. We score points inside that circle with `scoreLanding` (risk.ts, unchanged) and
 * return the one with the highest viability. If no point in the circle is viable, we search
 * outwards in rings and return the viable point closest to the target.
 *
 * Coordinates: (x, y) in south polar stereographic metres, the projection of every polar
 * map in the repo (CONVENTIONS.md; +x toward 90°E, +y toward 0°E, true scale at the pole).
 * Distances reported are great-circle metres on the 1737.4 km sphere.
 *
 * Cost: every point is one `scoreLanding` call, i.e. 1 to 5 `/mission/site` requests.
 * The search is capped (`maxEvaluations`) and runs a few calls at a time (`concurrency`).
 * `/mission/site` answers per 1 km grid cell, so points are never closer than `minStepM`.
 *
 * Search:
 *  1. Grid over the circle, spacing chosen so it has about `maxPointsPerPass` points.
 *  2. Finer grids around the best viable point (`refinePasses` times, down to `minStepM`).
 *  3. Nothing viable: rings outside the circle (`fallbackBearings` points each, gaps growing
 *     by 15 % of the distance so far), until a viable point appears or
 *     `fallbackMaxDistanceM` is reached. Then a walk along that point's bearing, from the
 *     previous ring outwards every `minStepM`, finds the closest viable point on that line.
 * A coarse grid can miss a small viable pocket between its points: the answer is the best
 * point found, not a guaranteed optimum.
 */
import { MOON_RADIUS_KM } from "./conventions";
import { scoreLanding, type LandingScore, type LandingScoreInput } from "./risk";
import type { LatLon, MissionSiteRequest, MissionSiteResponse } from "./schemas";

const R_MOON_M = MOON_RADIUS_KM * 1000;
const D2R = Math.PI / 180;

/** Everything `scoreLanding` needs except the site, which this search chooses. */
export type ZoneMission = Omit<LandingScoreInput, "site">;

export type MissionSiteFn = (req: MissionSiteRequest) => Promise<MissionSiteResponse>;

export interface BestSiteOptions {
  /** Closest spacing between scored points, metres. Default 1000 (the API's grid cell). */
  minStepM?: number;
  /** Target number of points per grid / ring. Default 60. */
  maxPointsPerPass?: number;
  /** Finer grids around the best point. Default 2. */
  refinePasses?: number;
  /** Concurrent `scoreLanding` calls. Default 4. */
  concurrency?: number;
  /** How far from the target the fallback search goes, metres. Default max(5·radius, 50 km). */
  fallbackMaxDistanceM?: number;
  /** Hard cap on scored points for the whole search. Default 400. */
  maxEvaluations?: number;
  /** Directions sampled on each fallback ring. Default 24. */
  fallbackBearings?: number;
}

export interface ZoneCandidate {
  xM: number;
  yM: number;
  site: LatLon;
  /** Great-circle distance from the target, metres. */
  distanceFromCenterM: number;
  /** 0..100 from scoreLanding; 0 when a gate fails or the call errored. */
  viability: number;
  suitable: boolean;
  score?: LandingScore;
  /** Set when scoreLanding threw for this point (e.g. outside the data coverage). */
  error?: string;
}

/** in-zone: best viable point inside the circle. nearest-outside: no viable point inside,
 * this is the closest viable one outside. none-found: nothing viable up to the fallback limit. */
export type BestSiteStatus = "in-zone" | "nearest-outside" | "none-found";

export interface BestSiteResult {
  status: BestSiteStatus;
  center: { xM: number; yM: number; site: LatLon };
  radiusM: number;
  best: ZoneCandidate | null;
  /** Every point scored, in order, for drawing on the map. */
  evaluated: ZoneCandidate[];
  /** True if `maxEvaluations` stopped the search before it finished. */
  stoppedEarly: boolean;
}

/* ---------- geometry ---------- */

/** South polar stereographic metres -> selenographic lat/lon (same maths as risk.ts). */
export function southPolarStereoToLatLon(xM: number, yM: number): LatLon {
  const rho = Math.hypot(xM, yM);
  const latDeg = (2 * Math.atan(rho / (2 * R_MOON_M)) - Math.PI / 2) / D2R;
  const lonDeg = Math.atan2(xM, yM) / D2R;
  return { latDeg, lonDeg };
}

/** Selenographic lat/lon -> south polar stereographic metres (services/api coords.py). */
export function latLonToSouthPolarStereo(site: LatLon): { xM: number; yM: number } {
  const rho = 2 * R_MOON_M * Math.tan(Math.PI / 4 + (site.latDeg * D2R) / 2);
  return { xM: rho * Math.sin(site.lonDeg * D2R), yM: rho * Math.cos(site.lonDeg * D2R) };
}

/** Great-circle distance on the reference sphere, metres. */
export function moonDistanceM(a: LatLon, b: LatLon): number {
  const dLat = (b.latDeg - a.latDeg) * D2R;
  const dLon = (b.lonDeg - a.lonDeg) * D2R;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.latDeg * D2R) * Math.cos(b.latDeg * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * R_MOON_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

type MapPoint = { xM: number; yM: number };

/** Square grid of spacing `stepM` around (cx, cy), clipped to a map disk of `radiusM`. */
function gridInDisk(cx: number, cy: number, radiusM: number, stepM: number): MapPoint[] {
  const out: MapPoint[] = [{ xM: cx, yM: cy }];
  const n = Math.floor(radiusM / stepM);
  for (let i = -n; i <= n; i++) {
    for (let j = -n; j <= n; j++) {
      if (i === 0 && j === 0) continue;
      const dx = i * stepM;
      const dy = j * stepM;
      if (dx * dx + dy * dy <= radiusM * radiusM) out.push({ xM: cx + dx, yM: cy + dy });
    }
  }
  return out;
}

/** `n` points evenly spaced on a map circle of radius `r` around (cx, cy). */
function ring(cx: number, cy: number, r: number, n: number): MapPoint[] {
  return Array.from({ length: n }, (_, k) => {
    const t = (2 * Math.PI * k) / n;
    return { xM: cx + r * Math.sin(t), yM: cy + r * Math.cos(t) };
  });
}

/* ---------- search ---------- */

async function mapPool<T, R>(items: readonly T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

/** Higher viability first, then closer to the target. */
const byViability = (a: ZoneCandidate, b: ZoneCandidate) =>
  b.viability - a.viability || a.distanceFromCenterM - b.distanceFromCenterM;
/** Closer to the target first, then higher viability. */
const byDistance = (a: ZoneCandidate, b: ZoneCandidate) =>
  a.distanceFromCenterM - b.distanceFromCenterM || b.viability - a.viability;

/**
 * Best viable landing site within `radiusM` of (xM, yM); if none, the closest viable one.
 *
 * @param xM, yM      target on the south polar stereographic map, metres
 * @param radiusM     radius of the zone the user accepts, metres (0 = only the target)
 * @param mission     launch time, surface days and craft limits, as for scoreLanding
 * @param missionSite the /mission/site call (ApiClient.missionSite or a plain fetch)
 */
export async function bestSiteInZone(
  xM: number,
  yM: number,
  radiusM: number,
  mission: ZoneMission,
  missionSite: MissionSiteFn,
  options: BestSiteOptions = {},
): Promise<BestSiteResult> {
  if (![xM, yM, radiusM].every(Number.isFinite)) throw new Error("xM, yM and radiusM must be finite numbers");
  if (radiusM < 0) throw new Error("radiusM must be >= 0");

  const minStepM = Math.max(1, options.minStepM ?? 1000);
  const maxPoints = Math.max(1, options.maxPointsPerPass ?? 60);
  const refinePasses = Math.max(0, options.refinePasses ?? 2);
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const fallbackMaxM = options.fallbackMaxDistanceM ?? Math.max(5 * radiusM, 50_000);
  const maxEvaluations = Math.max(1, options.maxEvaluations ?? 400);
  const bearings = Math.max(4, options.fallbackBearings ?? 24);

  const centerSite = southPolarStereoToLatLon(xM, yM);
  const evaluated: ZoneCandidate[] = [];
  const cache = new Map<string, ZoneCandidate>();
  let stoppedEarly = false;

  const inZone = (c: ZoneCandidate) => c.distanceFromCenterM <= radiusM;

  /** Score the points not seen yet (up to the evaluation cap). Returns all of them. */
  const scorePoints = async (points: MapPoint[]): Promise<ZoneCandidate[]> => {
    const fresh: MapPoint[] = [];
    const seen: ZoneCandidate[] = [];
    for (const p of points) {
      const key = `${Math.round(p.xM)}:${Math.round(p.yM)}`;
      const hit = cache.get(key);
      if (hit) seen.push(hit);
      else if (cache.size + fresh.length < maxEvaluations) fresh.push(p);
      else stoppedEarly = true;
    }
    const scored = await mapPool(fresh, concurrency, async (p): Promise<ZoneCandidate> => {
      const site = southPolarStereoToLatLon(p.xM, p.yM);
      const base = { xM: p.xM, yM: p.yM, site, distanceFromCenterM: moonDistanceM(centerSite, site) };
      try {
        const score = await scoreLanding({ ...mission, site }, missionSite);
        return { ...base, viability: score.result.viability, suitable: score.result.suitable, score };
      } catch (err) {
        return { ...base, viability: 0, suitable: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    for (const c of scored) {
      cache.set(`${Math.round(c.xM)}:${Math.round(c.yM)}`, c);
      evaluated.push(c);
    }
    return [...seen, ...scored];
  };

  const result = (status: BestSiteStatus, best: ZoneCandidate | null): BestSiteResult => ({
    status,
    center: { xM, yM, site: centerSite },
    radiusM,
    best,
    evaluated,
    stoppedEarly,
  });

  // 1. Coarse grid over the zone (about maxPoints points).
  let step = Math.max(minStepM, radiusM * Math.sqrt(Math.PI / maxPoints));
  const first = (await scorePoints(gridInDisk(xM, yM, radiusM, step))).filter(inZone);
  if (first.length > 0 && first.every((c) => c.error)) {
    throw new Error(`scoreLanding failed for every point in the zone: ${first[0]!.error}`);
  }
  let best = first.filter((c) => c.suitable).sort(byViability)[0] ?? null;

  // 2. Finer grids around the best viable point.
  for (let pass = 0; best && pass < refinePasses && step > minStepM; pass++) {
    const fine = Math.max(minStepM, step / 3);
    const local = gridInDisk(best.xM, best.yM, step, fine);
    const scored = (await scorePoints(local)).filter(inZone);
    best = [best, ...scored.filter((c) => c.suitable)].sort(byViability)[0]!;
    step = fine;
  }
  if (best) return result("in-zone", best);

  // 3. Nothing viable inside: rings outwards, then walk in along the winner's bearing.
  const ringStep = Math.max(minStepM, step);
  let inner = radiusM;
  for (let r = radiusM + ringStep; r <= fallbackMaxM && !stoppedEarly; r += Math.max(ringStep, 0.15 * r)) {
    const n = Math.min(bearings, Math.max(4, Math.ceil((2 * Math.PI * r) / ringStep)));
    const found = (await scorePoints(ring(xM, yM, r, n))).filter((c) => c.suitable);
    if (found.length > 0) {
      let nearest = found.sort(byDistance)[0]!;
      const bearing = Math.atan2(nearest.xM - xM, nearest.yM - yM);
      const ray: MapPoint[] = [];
      for (let d = inner + minStepM; d < r - minStepM / 2; d += minStepM) {
        ray.push({ xM: xM + d * Math.sin(bearing), yM: yM + d * Math.cos(bearing) });
      }
      const closer = (await scorePoints(ray)).filter((c) => c.suitable && !inZone(c)).sort(byDistance)[0];
      if (closer && closer.distanceFromCenterM < nearest.distanceFromCenterM) nearest = closer;
      return result("nearest-outside", nearest);
    }
    inner = r;
  }
  return result("none-found", null);
}
