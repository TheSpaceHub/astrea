import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as S from "../src/schemas";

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
