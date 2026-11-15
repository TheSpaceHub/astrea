/**
 * Pure helpers behind the app's single mission state (app-state.tsx):
 *   inputs  = selected point, earliest launch, days on the surface, viewing time
 *   derived = the catalog site the point snaps to, the trajectory request, the mission timeline
 *             (launch / landing / end of stay) and the Sun and Earth seen from the Moon at the
 *             viewing time.
 */
import { sites, spacecraftById } from "@lunar/catalog";
import { MOON_RADIUS_KM, type LatLon, type Site, type TrajectoryResponse } from "@lunar/contracts";
import { computeSystemState, daysSinceJ2000 } from "@lunar/scene3d";
import { api } from "./api";
import { STAY_LIMITS, TRANSFER_MS } from "./mission";
import { computeStayWindowMetrics, FIXED_LAUNCH_SITE, type CustomVehicleSpec, type StayWindowMetrics } from "./mission-data";
import { architectureById } from "@/data/lunarArchitectures";
import type { LaunchVehicleConfig } from "./app-state";

const DAY_MS = 86_400_000;
const D2R = Math.PI / 180;

/** A point within this distance of a catalog site selects that site. */
export const SNAP_KM = 2;

/** Great-circle distance on the Moon, km. */
export function moonDistanceKm(a: LatLon, b: LatLon): number {
  const la1 = a.latDeg * D2R;
  const la2 = b.latDeg * D2R;
  const dLa = la2 - la1;
  const dLo = (b.lonDeg - a.lonDeg) * D2R;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
  return 2 * MOON_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function normalizePoint(p: LatLon): LatLon {
  const lat = Math.max(-90, Math.min(90, p.latDeg));
  const lon = ((((p.lonDeg + 180) % 360) + 360) % 360) - 180;
  return { latDeg: lat, lonDeg: lon };
}

/** The catalog site within SNAP_KM of the point (the nearest one), else a custom site at the point. */
export function siteAtPoint(p: LatLon): Site {
  let best: Site | null = null;
  let bestKm = Infinity;
  for (const s of sites) {
    const d = moonDistanceKm(p, s);
    if (d < bestKm) {
      bestKm = d;
      best = s;
    }
  }
  if (best && bestKm <= SNAP_KM) return best;
  const lat = p.latDeg.toFixed(3);
  const lon = p.lonDeg.toFixed(3);
  return {
    id: "custom",
    name: `Custom point ${lat}°, ${lon}°`,
    category: "custom",
    latDeg: p.latDeg,
    lonDeg: p.lonDeg,
    verified: true,
  };
}

/** Clamp the days on the surface to what the app supports. */
export function clampStayDays(days: number): number {
  const n = Math.round(Number.isFinite(days) ? days : STAY_LIMITS.min);
  return Math.min(STAY_LIMITS.max, Math.max(STAY_LIMITS.min, n));
}

export const isoUtc = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export interface MissionTimeline {
  /** Actual launch: the trajectory's departure (first opportunity at or after the earliest launch). */
  launchUtc: string;
  /** Landing: the trajectory's arrival. */
  landingUtc: string;
  /** End of the surface stay: landing + days. */
  stayEndUtc: string;
  stayDays: number;
  /** False while the launch/landing are estimates (trajectory not solved yet, or it failed). */
  solved: boolean;
}

export function missionTimeline(earliestLaunchUtc: string, stayDays: number, traj: TrajectoryResponse | null): MissionTimeline {
  const launchMs = traj ? Date.parse(traj.departureUtc) : Date.parse(earliestLaunchUtc);
  const landingMs = traj ? Date.parse(traj.arrivalUtc) : launchMs + TRANSFER_MS;
  return {
    launchUtc: isoUtc(launchMs),
    landingUtc: isoUtc(landingMs),
    stayEndUtc: isoUtc(landingMs + stayDays * DAY_MS),
    stayDays,
    solved: Boolean(traj),
  };
}

/** The stay window in the shape the panels already use (exact launch and landing instants). */
export function stayMetricsOf(tl: MissionTimeline): StayWindowMetrics {
  const landing = Date.parse(tl.landingUtc);
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return computeStayWindowMetrics(day(landing), day(landing + (tl.stayDays - 1) * DAY_MS), {
    launchUtc: tl.launchUtc,
    arrivalUtc: tl.landingUtc,
  });
}

/** Sub-solar and sub-Earth points on the Moon at an instant (what the globe's lighting shows). */
export function skyAt(utc: string): { subSolar: LatLon; subEarth: LatLon } {
  const ms = Date.parse(utc);
  const st = computeSystemState(daysSinceJ2000(new Date(Number.isFinite(ms) ? ms : Date.UTC(2027, 2, 1))));
  return { subSolar: st.subSolar, subEarth: st.subEarth };
}

export type TrajectoryRequest = Parameters<typeof api.trajectory>[0];

/** The one trajectory request for the current mission inputs and vehicle. */
export function trajectoryRequest(opts: {
  site: LatLon;
  earliestLaunchUtc: string;
  spacecraftId: string;
  isCustomVehicle: boolean;
  customVehicle: CustomVehicleSpec;
  launchVehicle: LaunchVehicleConfig | null;
}): TrajectoryRequest {
  const { site, earliestLaunchUtc, spacecraftId, isCustomVehicle, customVehicle, launchVehicle } = opts;
  const arch = launchVehicle ? architectureById(launchVehicle.id) : undefined;
  const preset = spacecraftById(spacecraftId);
  let overrides: { dryMassKg?: number; propellantMassKg?: number; payloadMassKg?: number } | undefined;
  if (isCustomVehicle) {
    overrides = {
      dryMassKg: customVehicle.dryMassKg,
      propellantMassKg: customVehicle.propellantMassKg,
      payloadMassKg: customVehicle.payloadMassKg,
    };
  } else if (arch && launchVehicle && preset) {
    const scale = launchVehicle.massT / Math.max(1, arch.massT);
    overrides = {
      dryMassKg: Math.round(preset.dryMassKg * scale),
      propellantMassKg: Math.round(preset.propellantMassKg * scale),
      payloadMassKg:
        launchVehicle.lunar?.surfacePayloadT != null
          ? Math.round(Math.max(0, launchVehicle.lunar.surfacePayloadT) * 1000)
          : undefined,
    };
  }
  return {
    launch: { latDeg: FIXED_LAUNCH_SITE.latDeg, lonDeg: FIXED_LAUNCH_SITE.lonDeg },
    landing: { latDeg: site.latDeg, lonDeg: site.lonDeg },
    departureUtc: earliestLaunchUtc,
    spacecraftId: isCustomVehicle ? "placeholder-lander" : spacecraftId,
    overrides,
  };
}

/**
 * Trajectories already requested this session, keyed by the request. Holds the promise, so a
 * request still in flight is shared too. Failed requests are dropped so they can be retried.
 */
const trajectoryCache = new Map<string, Promise<TrajectoryResponse>>();
export const trajectoryKey = (req: TrajectoryRequest) => JSON.stringify(req);
export function hasCachedTrajectory(req: TrajectoryRequest): boolean {
  return trajectoryCache.has(trajectoryKey(req));
}
export function cachedTrajectory(req: TrajectoryRequest): Promise<TrajectoryResponse> {
  const key = trajectoryKey(req);
  let p = trajectoryCache.get(key);
  if (!p) {
    p = api.trajectory(req);
    trajectoryCache.set(key, p);
    p.catch(() => trajectoryCache.delete(key));
  }
  return p;
}
