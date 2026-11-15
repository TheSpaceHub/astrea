/**
 * The only way the frontend talks to the backend. All physics runs in the API (services/api).
 * With no baseUrl it replays fixtures generated from that same API code (tools_write_fixtures.py):
 * real outputs, but only for the fixture requests (one site, one date range), not for any input.
 *
 * Live backends may still expose placeholder POST /risk — when /mission/site exists we compose
 * real Sun/Earth/slope measurements and run evaluateLandingRisk on the client.
 */
import * as S from "./schemas";
import {
  DEFAULT_LANDING_LIMITS,
  buildParametricRiskMap,
  evaluateLandingRisk,
  measurementsFromMissionSite,
  placeholderMeasurements,
  type LandingRiskLimits,
} from "./risk";
import bodiesFixture from "../fixtures/bodies.response.json";
import ephemerisFixture from "../fixtures/ephemeris.response.json";
import launchWindowsFixture from "../fixtures/launch-windows.response.json";
import layersFixture from "../fixtures/layers.manifest.json";
import missionMapFixture from "../fixtures/mission-map.response.json";
import trajectoryFixture from "../fixtures/trajectory.response.json";

export interface ApiClient {
  readonly mock: boolean;
  ephemeris(req: S.EphemerisRequest): Promise<S.EphemerisResponse>;
  bodies(req: S.BodiesRequest): Promise<S.BodiesResponse>;
  trajectory(req: S.TrajectoryRequest): Promise<S.TrajectoryResponse>;
  launchWindows(req: S.LaunchWindowsRequest): Promise<S.LaunchWindowsResponse>;
  /** Power (Sun) and comms (Earth) at one site during a mission window. */
  missionSite(req: S.MissionSiteRequest): Promise<S.MissionSiteResponse>;
  /** Which cells meet the power/comms constraints during a window; image at mapImageUrl(res). */
  missionMap(req: S.MissionMapRequest): Promise<S.MissionMapResponse>;
  /** The same map over one lunar nodal cycle (18.6 y), precomputed: long-term site selection. */
  missionLongTerm(req: S.MissionLongTermRequest): Promise<S.MissionMapResponse>;
  /** Absolute URL of a mission map image (null in mock mode: there is no image). Pass a layer's url
   *  from res.images, or nothing for the main image. */
  mapImageUrl(res: S.MissionMapResponse, url?: string): string | null;
  /** Absolute URL for a possibly-relative mission map image path. */
  missionMapImageUrl(imageUrl: string): string;
  risk(req: S.RiskEvaluateRequest): Promise<S.RiskEvaluateResponse>;
  /** Parametric south-polar viability map; regenerates when craft / window change. */
  riskMap(req: S.RiskMapRequest): Promise<S.RiskMapResponse>;
  layers(): Promise<S.LayerManifest>;
}

/** Mirrors packages/catalog landing fields for offline mock only (no catalog import). */
const MOCK_CRAFT_LIMITS: Record<string, LandingRiskLimits> = {
  "placeholder-lander": {
    batteryAutonomyHours: 72,
    maxCommsOutageHours: 6,
    maxLandingSlopeDeg: 15,
    maxRoughnessM: 10,
    landingAccuracyM: 100,
  },
  "placeholder-small-lander": {
    batteryAutonomyHours: 48,
    maxCommsOutageHours: 6,
    maxLandingSlopeDeg: 12,
    maxRoughnessM: 8,
    landingAccuracyM: 50,
  },
};

function resolveLimits(spacecraftId: string, overrides?: S.RiskEvaluateRequest["overrides"]): LandingRiskLimits {
  const base = MOCK_CRAFT_LIMITS[spacecraftId] ?? { ...DEFAULT_LANDING_LIMITS };
  const o = overrides ?? {};
  return {
    batteryAutonomyHours: o.batteryAutonomyHours ?? base.batteryAutonomyHours,
    maxCommsOutageHours: o.maxCommsOutageHours ?? base.maxCommsOutageHours,
    maxLandingSlopeDeg: o.maxLandingSlopeDeg ?? base.maxLandingSlopeDeg,
    maxRoughnessM: o.maxRoughnessM ?? base.maxRoughnessM,
    landingAccuracyM: o.landingAccuracyM ?? base.landingAccuracyM,
  };
}

function mockRisk(req: S.RiskEvaluateRequest): S.RiskEvaluateResponse {
  const limits = resolveLimits(req.spacecraftId, req.overrides);
  const measured = placeholderMeasurements(req.site.latDeg, req.site.lonDeg, limits);
  const scored = evaluateLandingRisk(limits, measured);
  return S.RiskEvaluateResponse.parse({
    ...scored,
    placeholder: true,
    notes: "PLACEHOLDER measurements; replace with DEM disk stats + ephemeris gap series.",
  });
}

function mockRiskMap(req: S.RiskMapRequest): S.RiskMapResponse {
  const limits = resolveLimits(req.spacecraftId, req.overrides);
  const grid = buildParametricRiskMap(
    limits,
    { landingUtc: req.landingUtc, surfaceStayHours: req.surfaceStayHours },
    { resolutionM: req.resolutionM ?? 400 }, // ~1520² cells; sharp when zoomed to a local site
  );
  return S.RiskMapResponse.parse({
    projection: "SOUTH_POLAR_STEREO",
    extentM: [...grid.extentM],
    resolutionM: grid.resolutionM,
    width: grid.width,
    height: grid.height,
    valueMin: 0,
    valueMax: 100,
    units: "viability score, 0 = unsuitable, 100 = best",
    values: grid.values,
    placeholder: true,
    notes:
      "PLACEHOLDER parametric map from craft limits. Swap sampler for DEM/ephemeris; API may return pngBase64 or url instead of values.",
  });
}

function mockMissionSite(req: S.MissionSiteRequest): S.MissionSiteResponse {
  const limits = {
    ...DEFAULT_LANDING_LIMITS,
    maxLandingSlopeDeg: req.constraints?.maxSlopeDeg ?? DEFAULT_LANDING_LIMITS.maxLandingSlopeDeg,
    batteryAutonomyHours: req.constraints?.maxDarkHours ?? DEFAULT_LANDING_LIMITS.batteryAutonomyHours,
    maxCommsOutageHours: req.constraints?.maxBlackoutHours ?? DEFAULT_LANDING_LIMITS.maxCommsOutageHours,
  };
  const m = placeholderMeasurements(req.site.latDeg, req.site.lonDeg, limits);
  const start = Date.parse(req.startUtc);
  const end = new Date(start + req.days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  return S.MissionSiteResponse.parse({
    site: req.site,
    heightM: 0,
    startUtc: req.startUtc,
    endUtc: end,
    skyline: { source: "stored", maxDeg: 0, minDeg: -2 },
    sun: {
      visibleFraction: Math.max(0, Math.min(1, 1 - m.maxDarkGapHours / (req.days * 24))),
      longestHiddenHours: m.maxDarkGapHours,
      hiddenPeriods: m.maxDarkGapHours > 0 ? 1 : 0,
      events: [],
    },
    earth: {
      visibleFraction: Math.max(0, Math.min(1, 1 - m.maxNoEarthGapHours / (req.days * 24))),
      longestHiddenHours: m.maxNoEarthGapHours,
      hiddenPeriods: m.maxNoEarthGapHours > 0 ? 1 : 0,
      events: [],
    },
    landable: [
      { maxSlopeDeg: Math.max(1, m.slopeWorstDeg - 2), landablePct: 70 },
      { maxSlopeDeg: m.slopeWorstDeg, landablePct: 99 },
      { maxSlopeDeg: m.slopeWorstDeg + 5, landablePct: 100 },
    ],
    meetsConstraints: true,
  });
}

function scoreFromMission(
  mission: S.MissionSiteResponse,
  limits: LandingRiskLimits,
): S.RiskEvaluateResponse {
  const measured = measurementsFromMissionSite(mission, limits);
  const scored = evaluateLandingRisk(limits, measured);
  return S.RiskEvaluateResponse.parse({
    ...scored,
    placeholder: false,
    notes:
      "Scored from /mission/site (Sun/Earth hidden gaps + DEM landable curve). Roughness estimated from slope until a roughness layer is exposed.",
  });
}

export interface ApiClientOptions {
  baseUrl?: string;
  /** Optional backup API URL used when the primary is unreachable or times out. */
  backupBaseUrl?: string;
  layersUrl?: string;
  /**
   * How long a primary request may stay unanswered before the primary's /health is checked (ms).
   * Default: 900. A slow but healthy primary is kept (maps and site scores take tens of seconds);
   * only when /health also fails is the request abandoned for the backup.
   */
  primaryTimeoutMs?: number;
  /** Timeout of that /health check (ms). Default: 1_500. */
  healthTimeoutMs?: number;
  /** Cooldown before re-trying the primary after it fails (ms). Default: 30_000. */
  primaryCooldownMs?: number;
}

export function createApiClient(opts: ApiClientOptions = {}): ApiClient {
  const baseUrl = opts.baseUrl?.replace(/\/$/, "");
  const rawBackup = opts.backupBaseUrl?.replace(/\/$/, "");
  const backupBaseUrl = rawBackup && rawBackup !== baseUrl ? rawBackup : undefined;
  const layersUrl = (opts.layersUrl ?? "/layers").replace(/\/$/, "");
  const primaryTimeoutMs = opts.primaryTimeoutMs ?? 900;
  const healthTimeoutMs = opts.healthTimeoutMs ?? 1_500;
  const primaryCooldownMs = opts.primaryCooldownMs ?? 30_000;

  // The proxy answers 502/503/504 (without CORS headers, so browsers report "Failed to fetch")
  // while the backend restarts; when no backup is configured those are worth a few retries.
  const RETRY_DELAYS_MS = [2_000, 5_000, 10_000];
  const isTransientStatus = (status: number) => status === 502 || status === 503 || status === 504;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  let primaryDownUntil = 0;
  const responseOrigin = new WeakMap<object, string>();

  function activeBaseUrl(): string | undefined {
    if (backupBaseUrl && Date.now() < primaryDownUntil) return backupBaseUrl;
    return baseUrl;
  }

  async function postTo<T>(
    targetBaseUrl: string,
    path: string,
    body: unknown,
    schema: { parse(v: unknown): T },
    signal?: AbortSignal,
  ): Promise<T> {
    const res = await fetch(`${targetBaseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const err = new Error(`${path} failed: ${res.status} ${await res.text()}`) as Error & {
        status?: number;
      };
      err.status = res.status;
      throw err;
    }
    const parsed = schema.parse(await res.json());
    if (parsed && typeof parsed === "object") {
      responseOrigin.set(parsed as object, targetBaseUrl);
    }
    return parsed;
  }

  /** True when `base`/health answers OK within healthTimeoutMs. */
  async function healthy(base: string): Promise<boolean> {
    try {
      const signal =
        typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(healthTimeoutMs) : undefined;
      const res = await fetch(`${base}/health`, { signal });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Primary request that tells "slow" from "unreachable": if it has not answered after
   * primaryTimeoutMs, ask /health; keep waiting when the primary is up, otherwise abort (the
   * caller then fails over).
   */
  async function postPrimary<T>(path: string, body: unknown, schema: { parse(v: unknown): T }): Promise<T> {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : undefined;
    const req = postTo(baseUrl!, path, body, schema, ctrl?.signal);
    req.catch(() => {}); // handled below; avoid an unhandled rejection if we abort
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<"slow">((resolve) => {
      timer = setTimeout(() => resolve("slow"), primaryTimeoutMs);
    });
    const first = await Promise.race([req.then((v) => ({ v }), (e: unknown) => ({ e })), waited]);
    clearTimeout(timer);
    if (first !== "slow") {
      if ("e" in first) throw first.e;
      return first.v;
    }
    if (await healthy(baseUrl!)) return req;
    ctrl?.abort();
    throw new Error(`${path}: primary API unreachable (no answer in ${primaryTimeoutMs} ms and /health failed)`);
  }

  async function post<T>(path: string, body: unknown, schema: { parse(v: unknown): T }): Promise<T> {
    if (backupBaseUrl && baseUrl) {
      const useBackupFirst = Date.now() < primaryDownUntil;
      if (useBackupFirst) {
        try {
          return await postTo(backupBaseUrl, path, body, schema);
        } catch (backupErr) {
          const status = (backupErr as { status?: number }).status;
          if (status != null && !isTransientStatus(status)) throw backupErr;
          // Backup also failed transiently; fall through and try primary once.
          return await postPrimary(path, body, schema);
        }
      }

      try {
        return await postPrimary(path, body, schema);
      } catch (err) {
        const status = (err as { status?: number }).status;
        // Only fail over on network/timeout errors or transient 502/503/504 proxy errors.
        if (status != null && !isTransientStatus(status)) throw err;
        primaryDownUntil = Date.now() + primaryCooldownMs;
        return await postTo(backupBaseUrl, path, body, schema);
      }
    }

    for (let attempt = 0; ; attempt++) {
      const canRetry = attempt < RETRY_DELAYS_MS.length;
      let res: Response;
      try {
        res = await fetch(`${baseUrl}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      } catch (err) {
        if (canRetry) {
          await sleep(RETRY_DELAYS_MS[attempt]!);
          continue;
        }
        const why = err instanceof Error ? err.message : String(err);
        const onLoopbackIp = typeof location !== "undefined" && location.hostname === "127.0.0.1";
        throw new Error(
          `${path} unreachable at ${baseUrl} (${why}) after ${attempt + 1} attempts. ` +
            (onLoopbackIp
              ? "Open the app as http://localhost:3000 — the API CORS allowlist does not include 127.0.0.1."
              : "The API backend is probably restarting; try again in a minute."),
        );
      }
      if (isTransientStatus(res.status) && canRetry) {
        await sleep(RETRY_DELAYS_MS[attempt]!);
        continue;
      }
      if (!res.ok) throw new Error(`${path} failed: ${res.status} ${await res.text()}`);
      const parsed = schema.parse(await res.json());
      if (parsed && typeof parsed === "object" && baseUrl) {
        responseOrigin.set(parsed as object, baseUrl);
      }
      return parsed;
    }
  }

  function missionMapImageUrl(imageUrl: string): string {
    if (/^https?:\/\//i.test(imageUrl)) return imageUrl;
    const target = activeBaseUrl();
    if (!target) return imageUrl;
    return `${target}${imageUrl.startsWith("/") ? "" : "/"}${imageUrl}`;
  }

  if (!baseUrl) {
    return {
      mock: true,
      ephemeris: async () => S.EphemerisResponse.parse(ephemerisFixture),
      bodies: async () => S.BodiesResponse.parse(bodiesFixture),
      trajectory: async () => S.TrajectoryResponse.parse(trajectoryFixture),
      launchWindows: async () => S.LaunchWindowsResponse.parse(launchWindowsFixture),
      missionSite: async (req) => mockMissionSite(S.MissionSiteRequest.parse(req)),
      missionMap: async () => S.MissionMapResponse.parse(missionMapFixture),
      missionLongTerm: async () => S.MissionMapResponse.parse(missionMapFixture),
      mapImageUrl: () => null,
      missionMapImageUrl,
      risk: async (req) => mockRisk(S.RiskEvaluateRequest.parse(req)),
      riskMap: async (req) => mockRiskMap(S.RiskMapRequest.parse(req)),
      layers: async () => S.LayerManifest.parse(layersFixture),
    };
  }

  async function liveRisk(req: S.RiskEvaluateRequest): Promise<S.RiskEvaluateResponse> {
    const parsed = S.RiskEvaluateRequest.parse(req);
    const limits = resolveLimits(parsed.spacecraftId, parsed.overrides);
    const days = Math.min(
      S.MISSION_WINDOW_MAX_DAYS,
      Math.max(1 / 24, parsed.surfaceStayHours / 24),
    );
    // Always score from /mission/site on live backends — POST /risk there is still placeholder.
    const mission = await post(
      "/mission/site",
      {
        site: parsed.site,
        startUtc: parsed.landingUtc,
        days,
        constraints: {
          maxDarkHours: limits.batteryAutonomyHours,
          maxBlackoutHours: limits.maxCommsOutageHours,
          maxSlopeDeg: limits.maxLandingSlopeDeg,
        },
      },
      S.MissionSiteResponse,
    );
    const scored = scoreFromMission(mission, limits);
    if (parsed.surfaceStayHours / 24 > S.MISSION_WINDOW_MAX_DAYS) {
      return {
        ...scored,
        notes: `${scored.notes} Scored first ${S.MISSION_WINDOW_MAX_DAYS} d of a ${Math.round(parsed.surfaceStayHours / 24)} d stay (API window cap).`,
      };
    }
    return scored;
  }

  return {
    mock: false,
    ephemeris: (req) => post("/ephemeris", req, S.EphemerisResponse),
    bodies: (req) => post("/bodies", req, S.BodiesResponse),
    trajectory: (req) => post("/trajectory", req, S.TrajectoryResponse),
    launchWindows: (req) => post("/launch-windows", req, S.LaunchWindowsResponse),
    missionSite: (req) => post("/mission/site", req, S.MissionSiteResponse),
    missionMap: (req) => post("/mission/map", req, S.MissionMapResponse),
    missionLongTerm: (req) => post("/mission/longterm", req, S.MissionMapResponse),
    mapImageUrl: (res, url) => `${responseOrigin.get(res) ?? activeBaseUrl() ?? baseUrl}${url ?? res.imageUrl}`,
    missionMapImageUrl,
    risk: liveRisk,
    riskMap: (req) => post("/risk/map", req, S.RiskMapResponse),
    layers: async () => {
      const res = await fetch(`${layersUrl}/manifest.json`);
      if (!res.ok) throw new Error(`layer manifest failed: ${res.status}`);
      return S.LayerManifest.parse(await res.json());
    },
  };
}
