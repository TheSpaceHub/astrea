/**
 * The only way the frontend talks to the backend. All physics runs in the API (services/api).
 * With no baseUrl it replays fixtures generated from that same API code (tools_write_fixtures.py):
 * real outputs, but only for the fixture requests (one site, one date range), not for any input.
 */
import * as S from "./schemas";
import bodiesFixture from "../fixtures/bodies.response.json";
import ephemerisFixture from "../fixtures/ephemeris.response.json";
import launchWindowsFixture from "../fixtures/launch-windows.response.json";
import layersFixture from "../fixtures/layers.manifest.json";
import trajectoryFixture from "../fixtures/trajectory.response.json";

export interface ApiClient {
  readonly mock: boolean;
  ephemeris(req: S.EphemerisRequest): Promise<S.EphemerisResponse>;
  bodies(req: S.BodiesRequest): Promise<S.BodiesResponse>;
  trajectory(req: S.TrajectoryRequest): Promise<S.TrajectoryResponse>;
  launchWindows(req: S.LaunchWindowsRequest): Promise<S.LaunchWindowsResponse>;
  layers(): Promise<S.LayerManifest>;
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
      layers: async () => S.LayerManifest.parse(layersFixture),
    };
  }
  return {
    mock: false,
    ephemeris: (req) => post("/ephemeris", req, S.EphemerisResponse),
    bodies: (req) => post("/bodies", req, S.BodiesResponse),
    trajectory: (req) => post("/trajectory", req, S.TrajectoryResponse),
    launchWindows: (req) => post("/launch-windows", req, S.LaunchWindowsResponse),
    layers: async () => {
      const res = await fetch(`${layersUrl}/manifest.json`);
      if (!res.ok) throw new Error(`layer manifest failed: ${res.status}`);
      return S.LayerManifest.parse(await res.json());
    },
  };
}
