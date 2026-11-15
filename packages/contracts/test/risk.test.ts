import { describe, expect, it } from "vitest";
import {
  buildParametricRiskMap,
  diskSampleOffsetsM,
  evaluateLandingRisk,
  marginScore,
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
});
