/**
 * The only way the frontend talks to the backend.
 * With no baseUrl it answers from fixtures, so UI and 3D work never wait for the API.
 */
import * as S from "./schemas";
import { solveBodies, solveEphemeris, solveTargetedTrajectory } from "./targeting";
import layersFixture from "../fixtures/layers.manifest.json";

export interface ApiClient {
  readonly mock: boolean;
  ephemeris(req: S.EphemerisRequest): Promise<S.EphemerisResponse>;
  bodies(req: S.BodiesRequest): Promise<S.BodiesResponse>;
  trajectory(req: S.TrajectoryRequest): Promise<S.TrajectoryResponse>;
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
      ephemeris: async (req) => S.EphemerisResponse.parse(solveEphemeris(S.EphemerisRequest.parse(req))),
      bodies: async (req) => S.BodiesResponse.parse(solveBodies(S.BodiesRequest.parse(req))),
      trajectory: async (req) => solveTargetedTrajectory(S.TrajectoryRequest.parse(req)),
      layers: async () => S.LayerManifest.parse(layersFixture),
    };
  }
  return {
    mock: false,
    ephemeris: (req) => post("/ephemeris", req, S.EphemerisResponse),
    bodies: (req) => post("/bodies", req, S.BodiesResponse),
    trajectory: (req) => post("/trajectory", req, S.TrajectoryResponse),
    layers: async () => {
      const res = await fetch(`${layersUrl}/manifest.json`);
      if (!res.ok) throw new Error(`layer manifest failed: ${res.status}`);
      return S.LayerManifest.parse(await res.json());
    },
  };
}
