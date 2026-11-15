/**
 * Landing risk score for one site, same calculation as the Moon panel (contracts/risk.ts).
 *
 *   node scripts/score-site.mts --lat=-89.45 --lon=-137 --launch 2027-03-01T00:00:00Z --days 11 \
 *     --battery 24 --comms 6 --slope 8 --roughness 0.5 --precision 100
 *
 * Negative numbers need the `--flag=value` form.
 * Needs Node >= 23.6 (runs the TypeScript directly). Optional: --transfer-hours (default
 * 3 d 3 h 0 m 36 s), --api (default the live backend).
 */
import { parseArgs } from "node:util";
import type { MissionSiteRequest, MissionSiteResponse } from "../packages/contracts/src/schemas.ts";
import { DEFAULT_TRANSFER_HOURS, scoreLanding } from "../packages/contracts/src/risk.ts";

const REQUIRED = ["lat", "lon", "launch", "days", "battery", "comms", "slope", "roughness", "precision"] as const;

const { values } = parseArgs({
  options: {
    lat: { type: "string" },
    lon: { type: "string" },
    launch: { type: "string" },
    days: { type: "string" },
    battery: { type: "string" },
    comms: { type: "string" },
    slope: { type: "string" },
    roughness: { type: "string" },
    precision: { type: "string" },
    "transfer-hours": { type: "string" },
    api: { type: "string", default: "https://3-134-32-98.sslip.io" },
  },
});

const missing = REQUIRED.filter((k) => values[k] === undefined);
if (missing.length) {
  console.error(`missing: ${missing.map((k) => `--${k}`).join(" ")}`);
  process.exit(1);
}
const num = (k: (typeof REQUIRED)[number] | "transfer-hours") => {
  const v = Number(values[k]);
  if (!Number.isFinite(v)) throw new Error(`--${k} must be a number, got ${values[k]}`);
  return v;
};

const api = values.api!.replace(/\/$/, "");
async function missionSite(req: MissionSiteRequest): Promise<MissionSiteResponse> {
  const res = await fetch(`${api}/mission/site`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) throw new Error(`/mission/site ${res.status}: ${await res.text()}`);
  return (await res.json()) as MissionSiteResponse;
}

const score = await scoreLanding(
  {
    site: { latDeg: num("lat"), lonDeg: num("lon") },
    launchUtc: values.launch!,
    transferHours: values["transfer-hours"] === undefined ? DEFAULT_TRANSFER_HOURS : num("transfer-hours"),
    surfaceDays: num("days"),
    batteryAutonomyHours: num("battery"),
    maxCommsOutageHours: num("comms"),
    maxLandingSlopeDeg: num("slope"),
    maxRoughnessM: num("roughness"),
    landingAccuracyM: num("precision"),
  },
  missionSite,
);

const { result } = score;
console.log(`Landing ${score.arrivalUtc} · ${score.scoredDays} d scored · ${score.footprint.length} footprint point(s)`);
console.table(
  Object.fromEntries(
    Object.entries(result.factors).map(([k, f]) => [
      k,
      { worst: +f.worst.toFixed(2), limit: f.limit, score: +f.score.toFixed(1), gateFailed: f.gateFailed },
    ]),
  ),
);
console.log(
  result.suitable
    ? `Viability ${result.viability.toFixed(1)} / 100 · risk ${result.risk.toFixed(1)}`
    : `NO-GO · ${result.failedGates.join(", ")}`,
);
