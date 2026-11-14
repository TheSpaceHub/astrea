/**
 * The only way the frontend talks to the backend. All physics runs in the API (services/api).
 * With no baseUrl it replays fixtures generated from that same API code (tools_write_fixtures.py):
 * real outputs, but only for the fixture requests (one site, one date range), not for any input.
 */
import * as S from "./schemas";
import {
  DEFAULT_LANDING_LIMITS,
  buildParametricRiskMap,
  evaluateLandingRisk,
  placeholderMeasurements,
  type LandingRiskLimits,
} from "./risk";
import bodiesFixture from "../fixtures/bodies.response.json";
import ephemerisFixture from "../fixtures/ephemeris.response.json";
import launchWindowsFixture from "../fixtures/launch-windows.response.json";
import layersFixture from "../fixtures/layers.manifest.json";
import missionMapFixture from "../fixtures/mission-map.response.json";
import missionSiteFixture from "../fixtures/mission-site.response.json";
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
  /** Absolute URL of a mission map image (null in mock mode: there is no image). Pass a layer's url
   *  from res.images, or nothing for the main image. */
  mapImageUrl(res: S.MissionMapResponse, url?: string): string | null;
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
    maxRoughnessM: 0.5,
    landingAccuracyM: 100,
  },
  "placeholder-small-lander": {
    batteryAutonomyHours: 48,
    maxCommsOutageHours: 6,
    maxLandingSlopeDeg: 12,
    maxRoughnessM: 0.3,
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

export function createApiClient(opts: { baseUrl?: string; layersUrl?: string } = {}): ApiClient {
  const baseUrl = opts.baseUrl?.replace(/\/$/, "");
  const layersUrl = (opts.layersUrl ?? "/layers").replace(/\/$/, "");

  async function post<T>(path: string, body: unknown, schema: { parse(v: unknown): T }): Promise<T> {
    const res = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${path} failed: ${res.status} ${await res.text()}`);
    return schema.parse(await res.json());
  }

  if (!baseUrl) {
    return {
      mock: true,
      ephemeris: async () => S.EphemerisResponse.parse(ephemerisFixture),
      bodies: async () => S.BodiesResponse.parse(bodiesFixture),
      trajectory: async () => S.TrajectoryResponse.parse(trajectoryFixture),
      launchWindows: async () => S.LaunchWindowsResponse.parse(launchWindowsFixture),
      missionSite: async () => S.MissionSiteResponse.parse(missionSiteFixture),
      missionMap: async () => S.MissionMapResponse.parse(missionMapFixture),
      mapImageUrl: () => null,
      risk: async (req) => mockRisk(S.RiskEvaluateRequest.parse(req)),
      riskMap: async (req) => mockRiskMap(S.RiskMapRequest.parse(req)),
      layers: async () => S.LayerManifest.parse(layersFixture),
    };
  }
  return {
    mock: false,
    ephemeris: (req) => post("/ephemeris", req, S.EphemerisResponse),
    bodies: (req) => post("/bodies", req, S.BodiesResponse),
    trajectory: (req) => post("/trajectory", req, S.TrajectoryResponse),
    launchWindows: (req) => post("/launch-windows", req, S.LaunchWindowsResponse),
    missionSite: (req) => post("/mission/site", req, S.MissionSiteResponse),
    missionMap: (req) => post("/mission/map", req, S.MissionMapResponse),
    mapImageUrl: (res, url) => `${baseUrl}${url ?? res.imageUrl}`,
    risk: (req) => post("/risk", req, S.RiskEvaluateResponse),
    riskMap: (req) => post("/risk/map", req, S.RiskMapResponse),
    layers: async () => {
      const res = await fetch(`${layersUrl}/manifest.json`);
      if (!res.ok) throw new Error(`layer manifest failed: ${res.status}`);
      return S.LayerManifest.parse(await res.json());
    },
  };
}
