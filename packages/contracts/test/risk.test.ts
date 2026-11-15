import { describe, expect, it } from "vitest";
import {
  buildParametricRiskMap,
  diskSampleOffsetsM,
  evaluateLandingRisk,
  gaussianExpectationGrid,
  landingDispersionPoints,
  marginScore,
  scoreLanding,
  maxContinuousGapHours,
  measurementsFromMissionSite,
  RISK_WEIGHTS,
  slopeWorstFromLandable,
} from "../src/risk";

const limits = {
  batteryAutonomyHours: 72,
  maxCommsOutageHours: 6,
  maxLandingSlopeDeg: 15,
  maxRoughnessM: 0.5,
  landingAccuracyM: 100,
};

describe("risk scoring", () => {
  it("returns viability 0 when any gate fails", () => {
    const r = evaluateLandingRisk(limits, {
      slopeWorstDeg: 16,
      roughnessWorstM: 0.1,
      maxDarkGapHours: 10,
      maxNoEarthGapHours: 1,
    });
    expect(r.suitable).toBe(false);
    expect(r.viability).toBe(0);
    expect(r.failedGates).toContain("slope");
  });

  it("weights margins when all gates pass", () => {
    const r = evaluateLandingRisk(limits, {
      slopeWorstDeg: 0,
      roughnessWorstM: 0,
      maxDarkGapHours: 0,
      maxNoEarthGapHours: 0,
    });
    expect(r.suitable).toBe(true);
    expect(r.viability).toBeCloseTo(100);
    expect(r.risk).toBeCloseTo(0);
    expect(r.weights).toEqual(RISK_WEIGHTS);
  });

  it("multiplies the margins with equal 1/4 weights (weighted sum of logs)", () => {
    // Margins 100, 50, 100, 50 -> (1 * 0.5 * 1 * 0.5)^(1/4) * 100 = 70.7 (the sum would give 75).
    const r = evaluateLandingRisk(limits, {
      slopeWorstDeg: 0,
      roughnessWorstM: limits.maxRoughnessM / 2,
      maxDarkGapHours: 0,
      maxNoEarthGapHours: limits.maxCommsOutageHours / 2,
    });
    expect(r.suitable).toBe(true);
    expect(r.viability).toBeCloseTo(100 * Math.SQRT1_2);
    expect(Object.values(RISK_WEIGHTS)).toEqual([0.25, 0.25, 0.25, 0.25]);
  });

  it("a factor exactly at its limit makes viability 0", () => {
    const r = evaluateLandingRisk(limits, {
      slopeWorstDeg: limits.maxLandingSlopeDeg,
      roughnessWorstM: 0,
      maxDarkGapHours: 0,
      maxNoEarthGapHours: 0,
    });
    expect(r.suitable).toBe(true);
    expect(r.viability).toBe(0);
  });

  it("marginScore clamps to 0..100", () => {
    expect(marginScore(0, 15)).toBe(100);
    expect(marginScore(15, 15)).toBe(0);
    expect(marginScore(30, 15)).toBe(0);
  });

  it("maxContinuousGapHours finds longest dark run", () => {
    // 1 h steps: false,false,true,false,false,false => 3 h
    expect(maxContinuousGapHours([false, false, true, false, false, false], 1)).toBe(3);
  });

  it("diskSampleOffsetsM includes centre and stays inside radius", () => {
    const pts = diskSampleOffsetsM(10, 5);
    expect(pts.some((p) => p.eastM === 0 && p.northM === 0)).toBe(true);
    for (const p of pts) {
      expect(p.eastM * p.eastM + p.northM * p.northM).toBeLessThanOrEqual(100 + 1e-6);
    }
  });

  it("buildParametricRiskMap reacts to craft limits", () => {
    const ctx = { landingUtc: "2027-03-15T12:00:00Z", surfaceStayHours: 336 };
    const loose = buildParametricRiskMap(
      { ...limits, maxLandingSlopeDeg: 30 },
      ctx,
      { resolutionM: 80_000 },
    );
    const tight = buildParametricRiskMap(
      { ...limits, maxLandingSlopeDeg: 5 },
      ctx,
      { resolutionM: 80_000 },
    );
    expect(loose.values.length).toBe(loose.width * loose.height);
    const mean = (vals: number[]) => {
      const ok = vals.filter((v) => v >= 0);
      return ok.reduce((a, b) => a + b, 0) / ok.length;
    };
    expect(mean(loose.values)).toBeGreaterThan(mean(tight.values));
  });

  it("slopeWorstFromLandable interpolates to ~99% landable", () => {
    const worst = slopeWorstFromLandable([
      { maxSlopeDeg: 5, landablePct: 67 },
      { maxSlopeDeg: 8, landablePct: 96 },
      { maxSlopeDeg: 10, landablePct: 100 },
    ]);
    expect(worst).toBeGreaterThan(8);
    expect(worst).toBeLessThanOrEqual(10);
  });

  it("measurementsFromMissionSite uses Sun/Earth gaps and landable curve", () => {
    const m = measurementsFromMissionSite(
      {
        sun: { longestHiddenHours: 13.1, visibleFraction: 0.8 },
        earth: { longestHiddenHours: 0, visibleFraction: 1 },
        landable: [
          { maxSlopeDeg: 5, landablePct: 67 },
          { maxSlopeDeg: 8, landablePct: 96 },
          { maxSlopeDeg: 10, landablePct: 100 },
        ],
      },
      limits,
    );
    expect(m.maxDarkGapHours).toBeCloseTo(13.1);
    expect(m.maxNoEarthGapHours).toBe(0);
    expect(m.slopeWorstDeg).toBeGreaterThan(8);
    expect(m.roughnessWorstM).toBeGreaterThan(0);
  });

  it("measurementsFromMissionSite uses the cell's measured roughness when sent", () => {
    const m = measurementsFromMissionSite(
      {
        sun: { longestHiddenHours: 1, visibleFraction: 1 },
        earth: { longestHiddenHours: 0, visibleFraction: 1 },
        landable: [{ maxSlopeDeg: 5, landablePct: 100 }],
        surface: { roughnessM: 0.37 },
      },
      limits,
    );
    expect(m.roughnessWorstM).toBe(0.37);
  });
});

describe("landing dispersion (normal, sigma = landing precision)", () => {
  it("scores only the centre while sqrt(3) sigma stays inside the 1 km cell", () => {
    expect(landingDispersionPoints({ latDeg: -89, lonDeg: 0 }, 100)).toHaveLength(1);
  });

  it("uses centre 1/3 + four points at sqrt(3) sigma, weights summing to 1", () => {
    const pts = landingDispersionPoints({ latDeg: -85, lonDeg: 30 }, 1000);
    expect(pts).toHaveLength(5);
    expect(pts[0]!.weight).toBeCloseTo(1 / 3);
    expect(pts.reduce((a, p) => a + p.weight, 0)).toBeCloseTo(1);
  });

  it("scoreLanding gives the weighted mean viability and the pass probability", async () => {
    // The centre passes; points north of it are too steep (a gate fails there).
    const centre = { latDeg: -85, lonDeg: 0 };
    const missionSite = async (req: { site: { latDeg: number } }) =>
      ({
        sun: { longestHiddenHours: 0, visibleFraction: 1 },
        earth: { longestHiddenHours: 0, visibleFraction: 1 },
        // north point: ~0.057° further north (E/W great circles drift north far less)
        landable: [{ maxSlopeDeg: req.site.latDeg > centre.latDeg + 0.02 ? 25 : 5, landablePct: 100 }],
        surface: { roughnessM: 0.1 },
      }) as never;
    const s = await scoreLanding(
      { ...limits, site: centre, launchUtc: "2030-01-01T00:00:00Z", surfaceDays: 10, landingAccuracyM: 1000 },
      missionSite,
    );
    const centreViability = s.pointResults[0]!.viability;
    expect(s.pointResults.filter((r) => !r.suitable)).toHaveLength(1);
    // north point fails (viability 0); the other three ring points equal the centre
    expect(s.result.viability).toBeCloseTo(centreViability * (1 / 3 + 3 / 6));
    expect(s.result.viability).toBeLessThan(centreViability);
    expect(s.result.factors.slope.worst).toBe(5); // factor bars show the centre
    expect(s.passProbability).toBeCloseTo(5 / 6);
  });

  it("gaussianExpectationGrid keeps constants, ignores unknown cells and smooths steps", () => {
    const flat = gaussianExpectationGrid([50, 50, -1, 50, 50, 50], 3, 2, 1);
    expect(flat).toEqual([50, 50, -1, 50, 50, 50].map((v) => (v < 0 ? -1 : expect.closeTo(50))));
    const step = gaussianExpectationGrid([0, 0, 100, 100], 4, 1, 1);
    expect(step[1]!).toBeGreaterThan(0);
    expect(step[2]!).toBeLessThan(100);
    expect(gaussianExpectationGrid([0, 100], 2, 1, 0)).toEqual([0, 100]);
  });
});
