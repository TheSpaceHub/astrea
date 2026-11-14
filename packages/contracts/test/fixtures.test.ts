import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as S from "../src/schemas";
import { gmstRad } from "../src/conventions";
import { bodiesTrack, bodiesTrackUtcs, moonAtUtcMs } from "../src/interpolate";

const load = (name: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), "utf8"));

const cases: [string, { parse(v: unknown): unknown }][] = [
  ["ephemeris.request.json", S.EphemerisRequest],
  ["ephemeris.response.json", S.EphemerisResponse],
  ["bodies.request.json", S.BodiesRequest],
  ["bodies.response.json", S.BodiesResponse],
  ["trajectory.request.json", S.TrajectoryRequest],
  ["trajectory.response.json", S.TrajectoryResponse],
  ["launch-windows.request.json", S.LaunchWindowsRequest],
  ["launch-windows.response.json", S.LaunchWindowsResponse],
  ["mission-site.request.json", S.MissionSiteRequest],
  ["mission-site.response.json", S.MissionSiteResponse],
  ["mission-map.request.json", S.MissionMapRequest],
  ["mission-map.response.json", S.MissionMapResponse],
  ["risk.request.json", S.RiskEvaluateRequest],
  ["risk.response.json", S.RiskEvaluateResponse],
  ["risk.map.request.json", S.RiskMapRequest],
  ["risk.map.response.json", S.RiskMapResponse],
  ["layers.manifest.json", S.LayerManifest],
];

describe("fixtures match the TypeScript contract", () => {
  it.each(cases)("%s", (file, schema) => {
    expect(() => schema.parse(load(file))).not.toThrow();
  });
});

function rotate(q: readonly number[], v: readonly number[]): number[] {
  const [x, y, z, w] = q;
  const R = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
  return R.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
}

describe("Moon interpolated from API /bodies samples (DE440)", () => {
  const bodies = S.BodiesResponse.parse(load("bodies.response.json"));

  it("predicts held-out samples at 24 h spacing within 0.5 % of the Moon distance (app uses 1 h)", () => {
    const even = { ...bodies, samples: bodies.samples.filter((_, i) => i % 2 === 0) };
    const track = bodiesTrack(even)!;
    let worst = 0;
    bodies.samples.forEach((s, i) => {
      if (i % 2 === 0 || i === bodies.samples.length - 1) return;
      const p = moonAtUtcMs(track, Date.parse(s.utc)).moonPosKm;
      worst = Math.max(worst, Math.hypot(p[0] - s.moonPosKm[0], p[1] - s.moonPosKm[1], p[2] - s.moonPosKm[2]));
    });
    expect(worst).toBeLessThan(2000);
  });

  it("keeps the near side facing Earth between samples", () => {
    const track = bodiesTrack(bodies)!;
    const t0 = track.tMs[0];
    const t1 = track.tMs[track.tMs.length - 1];
    for (let k = 1; k < 20; k++) {
      const st = moonAtUtcMs(track, t0 + ((t1 - t0) * k) / 20);
      const near = rotate(st.moonQuat, [1, 0, 0]);
      const r = Math.hypot(...st.moonPosKm);
      const toEarth = st.moonPosKm.map((c) => -c / r);
      expect(near[0] * toEarth[0] + near[1] * toEarth[1] + near[2] * toEarth[2]).toBeGreaterThan(0.98);
    }
  });

  it("returns exact samples at sample times and hourly UTCs covering a span", () => {
    const track = bodiesTrack(bodies)!;
    const s = bodies.samples[7];
    expect(moonAtUtcMs(track, Date.parse(s.utc)).moonPosKm[0]).toBeCloseTo(s.moonPosKm[0], 6);
    const utcs = bodiesTrackUtcs("2027-03-01T00:00:00Z", "2027-03-02T00:00:00Z", 60, 6);
    expect(utcs[0]).toBe("2027-02-28T18:00:00Z");
    expect(utcs[utcs.length - 1]).toBe("2027-03-02T06:00:00Z");
    expect(utcs).toHaveLength(37);
  });
});

describe("Earth rotation", () => {
  it("GMST matches its J2000 value (same formula as launch_windows.py)", () => {
    expect((gmstRad(Date.UTC(2000, 0, 1, 12)) * 180) / Math.PI).toBeCloseTo(280.46061837, 6);
  });
});
