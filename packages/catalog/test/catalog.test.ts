import { expect, it } from "vitest";
import { sites, spacecraft } from "../src";

it("catalog parses and ids are unique", () => {
  expect(new Set(sites.map((s) => s.id)).size).toBe(sites.length);
  expect(new Set(spacecraft.map((s) => s.id)).size).toBe(spacecraft.length);
});
