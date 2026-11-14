import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as S from "../src/schemas";
import { latLonToMoonFixed } from "../src/conventions";
import {
  earthSiteEciKm,
  evalMoonAtUtc,
  findLaunchWindows,
  quatRotateVec,
  solveBodies,
  solveEphemeris,
  solveTargetedTrajectory,
} from "../src/targeting";

const load = (name: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), "utf8"));

const cases: [string, { parse(v: unknown): unknown }][] = [
  ["ephemeris.request.json", S.EphemerisRequest],
  ["ephemeris.response.json", S.EphemerisResponse],
  ["bodies.request.json", S.BodiesRequest],
  ["bodies.response.json", S.BodiesResponse],
  ["trajectory.request.json", S.TrajectoryRequest],
  ["trajectory.response.json", S.TrajectoryResponse],
  ["layers.manifest.json", S.LayerManifest],
];

describe("fixtures match the TypeScript contract", () => {
  it.each(cases)("%s", (file, schema) => {
    expect(() => schema.parse(load(file))).not.toThrow();
  });
});

function dist3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

describe("point-to-point targeted trajectory solver", () => {
  const siteCases: [string, { latDeg: number; lonDeg: number }][] = [
    ["shackleton-ridge", { latDeg: -89.45, lonDeg: -137.0 }],
    ["apollo-11", { latDeg: 0.674, lonDeg: 23.473 }],
  ];

  it.each(siteCases)("lands cleanly from KSC onto %s", (_name, landing) => {
    const res = solveTargetedTrajectory({
      launch: { latDeg: 28.573, lonDeg: -80.649 },
      landing,
      departureUtc: "2027-03-01T00:00:00Z",
      spacecraftId: "starship-hls",
    });

    expect(() => S.TrajectoryResponse.parse(res)).not.toThrow();
    expect(res.points.length).toBeGreaterThan(200);
    expect(res.totalDeltaVKmS).toBeGreaterThan(5.0);
    expect(res.totalDeltaVKmS).toBeLessThan(7.5);

    const p0 = res.points[0].posKm;
    const padKm = earthSiteEciKm(28.573, -80.649, res.departureUtc);
    expect(dist3(p0, padKm)).toBeLessThan(0.05);

    const pEnd = res.points[res.points.length - 1].posKm;
    const moonArr = evalMoonAtUtc(res.arrivalUtc);
    const siteRel = quatRotateVec(moonArr.moonQuat, latLonToMoonFixed(landing.latDeg, landing.lonDeg, 0));
    const expectedLandingKm: [number, number, number] = [
      res.moonPosAtArrivalKm[0] + siteRel[0],
      res.moonPosAtArrivalKm[1] + siteRel[1],
      res.moonPosAtArrivalKm[2] + siteRel[2],
    ];
    expect(dist3(pEnd, expectedLandingKm)).toBeLessThan(0.05);
  });

  it("computes launch windows from KSC to Shackleton Ridge for a landing date", () => {
    const op = findLaunchWindows(
      { latDeg: 28.573, lonDeg: -80.649 },
      { latDeg: -89.45, lonDeg: -137.0 },
      "2027-03-04T00:00:00Z",
    );
    expect(op.windows.length).toBeGreaterThanOrEqual(1);
    for (const w of op.windows) {
      expect(w.azimuthDeg).toBeGreaterThanOrEqual(35);
      expect(w.azimuthDeg).toBeLessThanOrEqual(120);
      expect(() => S.Utc.parse(w.bestUtc)).not.toThrow();
      expect(() => S.Utc.parse(w.tliUtc)).not.toThrow();
    }
  });
});

describe("DE440 + Almanac bodies and topocentric ephemeris solvers", () => {
  it("computes site-specific ephemeris for Apollo 11, Far Side, and South Pole", () => {
    const apollo = solveEphemeris({
      site: { latDeg: 0.674, lonDeg: 23.473 },
      startUtc: "2027-03-01T00:00:00Z",
      endUtc: "2027-03-15T00:00:00Z",
      stepMinutes: 720,
      useTerrain: false,
      heightM: 0,
    });
    expect(() => S.EphemerisResponse.parse(apollo)).not.toThrow();
    // Matches fixtures/ephemeris.response.json sample[0] within light-time aberration (~0.25 deg)
    expect(Math.abs(apollo.samples[0].sun.elDeg - -27.95)).toBeLessThan(0.35);
    expect(Math.abs(apollo.samples[0].earth.elDeg - 69.822)).toBeLessThan(0.35);
    expect(apollo.summary.earthVisibleFraction).toBe(1);

    const farside = solveEphemeris({
      site: { latDeg: -45.457, lonDeg: 177.589 },
      startUtc: "2027-03-04T00:00:00Z",
      endUtc: "2027-03-14T00:00:00Z",
      stepMinutes: 720,
      useTerrain: false,
      heightM: 0,
    });
    expect(() => S.EphemerisResponse.parse(farside)).not.toThrow();
    expect(farside.summary.earthVisibleFraction).toBe(0);

    const bodies = solveBodies({
      utc: ["2027-03-04T00:00:00Z", "2027-06-21T12:00:00Z"],
    });
    expect(() => S.BodiesResponse.parse(bodies)).not.toThrow();
    expect(bodies.samples).toHaveLength(2);
    expect(bodies.samples[1].sunPosKm[2]).toBeGreaterThan(50_000_000);
  });
});
