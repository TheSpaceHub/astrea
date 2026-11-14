import { describe, expect, it } from "vitest";
import catalog from "../src/data/gaia-visible-v1.json";

describe("Gaia starfield data", () => {
  it("contains the expected magnitude-limited catalog with normalized directions", () => {
    expect(catalog.count).toBe(catalog.stars.length);
    expect(catalog.count).toBeGreaterThan(1000);
    for (const [x, y, z, magnitude, rgb] of catalog.stars) {
      expect(magnitude).toBeLessThanOrEqual(catalog.limitingMagnitude);
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 4);
      expect(rgb).toBeGreaterThanOrEqual(0);
      expect(rgb).toBeLessThanOrEqual(0xffffff);
    }
  });
});
