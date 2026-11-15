import { describe, expect, it } from "vitest";
import {
  bestSiteInZone,
  latLonToSouthPolarStereo,
  moonDistanceM,
  southPolarStereoToLatLon,
  type ZoneMission,
} from "../src/best-site";
import type { MissionSiteRequest, MissionSiteResponse } from "../src/schemas";

const mission: ZoneMission = {
  launchUtc: "2027-03-01T00:00:00Z",
  surfaceDays: 7,
  batteryAutonomyHours: 24,
  maxCommsOutageHours: 6,
  maxLandingSlopeDeg: 8,
  maxRoughnessM: 10, // terrain relief limit (1 km RMS height, m)
  landingAccuracyM: 100, // below 500 m: one /mission/site call per point
};

/** Fake /mission/site: slope (deg) comes from `slopeAt(x, y)`; Sun and Earth always fine. */
function fakeApi(slopeAt: (xM: number, yM: number) => number) {
  const calls: MissionSiteRequest[] = [];
  const missionSite = async (req: MissionSiteRequest): Promise<MissionSiteResponse> => {
    calls.push(req);
    const { xM, yM } = latLonToSouthPolarStereo(req.site);
    const slope = slopeAt(xM, yM);
    const window = { visibleFraction: 0.9, longestHiddenHours: 2, hiddenPeriods: 1, events: [] };
    return {
      site: req.site,
      heightM: 0,
      startUtc: req.startUtc,
      endUtc: req.startUtc,
      skyline: { source: "stored", maxDeg: 1, minDeg: 0 },
      sun: window,
      earth: window,
      landable: [{ maxSlopeDeg: slope, landablePct: 100 }],
      meetsConstraints: null,
    };
  };
  return { missionSite, calls };
}

const CX = 20_000;
const CY = -35_000;

describe("map helpers", () => {
  it("stereo <-> lat/lon round trip", () => {
    const p = southPolarStereoToLatLon(CX, CY);
    const back = latLonToSouthPolarStereo(p);
    expect(back.xM).toBeCloseTo(CX, 6);
    expect(back.yM).toBeCloseTo(CY, 6);
  });

  it("map distance is close to true distance near the pole", () => {
    const a = southPolarStereoToLatLon(CX, CY);
    const b = southPolarStereoToLatLon(CX + 3000, CY + 4000);
    expect(moonDistanceM(a, b)).toBeCloseTo(5000, -1); // within ~10 m
  });
});

describe("bestSiteInZone", () => {
  it("finds the flattest spot inside the zone", async () => {
    const flat = { xM: CX + 6000, yM: CY - 4000 }; // 7.2 km from the target
    const { missionSite } = fakeApi((x, y) => 1 + Math.hypot(x - flat.xM, y - flat.yM) / 1000);
    const r = await bestSiteInZone(CX, CY, 10_000, mission, missionSite);
    expect(r.status).toBe("in-zone");
    expect(r.best).not.toBeNull();
    expect(r.best!.distanceFromCenterM).toBeLessThanOrEqual(10_000);
    expect(Math.hypot(r.best!.xM - flat.xM, r.best!.yM - flat.yM)).toBeLessThanOrEqual(1000);
    // the winner beats every other point scored inside the zone
    const inside = r.evaluated.filter((c) => c.distanceFromCenterM <= 10_000);
    expect(Math.max(...inside.map((c) => c.viability))).toBe(r.best!.viability);
  });

  it("prefers the point closer to the target when viability ties", async () => {
    const { missionSite } = fakeApi(() => 2); // flat everywhere
    const r = await bestSiteInZone(CX, CY, 5000, mission, missionSite);
    expect(r.status).toBe("in-zone");
    expect(r.best!.distanceFromCenterM).toBeLessThan(1); // the target itself
  });

  it("proposes the closest viable point when the zone has none", async () => {
    // steep (20°) within 14 km of the target, flat (3°) beyond
    const { missionSite } = fakeApi((x, y) => (Math.hypot(x - CX, y - CY) < 14_000 ? 20 : 3));
    const r = await bestSiteInZone(CX, CY, 5000, mission, missionSite);
    expect(r.status).toBe("nearest-outside");
    expect(r.best!.suitable).toBe(true);
    expect(r.best!.distanceFromCenterM).toBeGreaterThan(13_800);
    expect(r.best!.distanceFromCenterM).toBeLessThan(15_200); // within one 1 km step
    expect(r.evaluated.filter((c) => c.distanceFromCenterM <= 5000).every((c) => !c.suitable)).toBe(true);
  });

  it("returns none-found when nothing is viable up to the limit", async () => {
    const { missionSite } = fakeApi(() => 30);
    const r = await bestSiteInZone(CX, CY, 2000, mission, missionSite, { fallbackMaxDistanceM: 8000 });
    expect(r.status).toBe("none-found");
    expect(r.best).toBeNull();
  });

  it("radius 0 scores only the target", async () => {
    const { missionSite, calls } = fakeApi(() => 2);
    const r = await bestSiteInZone(CX, CY, 0, mission, missionSite);
    expect(r.status).toBe("in-zone");
    expect(calls).toHaveLength(1);
  });

  it("respects maxEvaluations", async () => {
    const { missionSite } = fakeApi(() => 30);
    const r = await bestSiteInZone(CX, CY, 20_000, mission, missionSite, { maxEvaluations: 25 });
    expect(r.evaluated.length).toBeLessThanOrEqual(25);
    expect(r.stoppedEarly).toBe(true);
    expect(r.status).toBe("none-found");
  });

  it("keeps going when single points fail, but throws if the whole zone fails", async () => {
    const { missionSite } = fakeApi(() => 2);
    let n = 0;
    const flaky = (req: MissionSiteRequest) => (n++ % 2 ? missionSite(req) : Promise.reject(new Error("422")));
    const ok = await bestSiteInZone(CX, CY, 5000, mission, flaky);
    expect(ok.best).not.toBeNull();
    expect(ok.evaluated.some((c) => c.error === "422")).toBe(true);

    const down = () => Promise.reject(new Error("API down"));
    await expect(bestSiteInZone(CX, CY, 5000, mission, down)).rejects.toThrow("API down");
  });

  it("rejects bad input", async () => {
    const { missionSite } = fakeApi(() => 2);
    await expect(bestSiteInZone(CX, CY, -1, mission, missionSite)).rejects.toThrow();
    await expect(bestSiteInZone(Number.NaN, CY, 10, mission, missionSite)).rejects.toThrow();
  });
});
