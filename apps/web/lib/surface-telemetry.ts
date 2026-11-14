/**
 * Read-outs for the surface view, derived only from ephemeris samples (API, fixtures, or the
 * repo's own moon-centric model when the fixtures belong to a different site).
 */
import type { EphemerisResponse, EphemerisSample, Site } from "@lunar/contracts";
import { computeSystemState, daysSinceJ2000, localSky } from "@lunar/scene3d/src/moon-centric/model";
import { estimateSamples, parseUtcMs, toUtcIso } from "./time-range";

type Body = "sun" | "earth";

const ms = (utc: string) => parseUtcMs(utc);

/** Linear time at which elevation crosses 0 between two samples (falls back to the later sample). */
function crossingMs(a: EphemerisSample, b: EphemerisSample, body: Body): number {
  const ea = a[body].elDeg, eb = b[body].elDeg;
  const ta = ms(a.utc), tb = ms(b.utc);
  if (ea === eb || Math.sign(ea) === Math.sign(eb)) return tb;
  return ta + (tb - ta) * (ea / (ea - eb));
}

export interface Transition { index: number; atMs: number; inMs: number }

/** Next time the body changes visibility after sample `i` (set if it is up, rise if it is down). */
export function nextTransition(samples: EphemerisSample[], i: number, body: Body): Transition | null {
  if (!samples.length) return null;
  const up = samples[i][body].visible;
  for (let j = i + 1; j < samples.length; j += 1) {
    if (samples[j][body].visible !== up) {
      const atMs = crossingMs(samples[j - 1], samples[j], body);
      return { index: j, atMs, inMs: atMs - ms(samples[i].utc) };
    }
  }
  return null;
}

export interface Run { up: boolean; startMs: number; endMs: number; openStart: boolean; openEnd: boolean; durationMs: number }

/** The continuous visible / hidden stretch that contains sample `i`, clipped to the window. */
export function runAt(samples: EphemerisSample[], i: number, body: Body): Run | null {
  if (!samples.length) return null;
  const up = samples[i][body].visible;
  let a = i, b = i;
  while (a > 0 && samples[a - 1][body].visible === up) a -= 1;
  while (b < samples.length - 1 && samples[b + 1][body].visible === up) b += 1;
  const openStart = a === 0;
  const openEnd = b === samples.length - 1;
  const startMs = openStart ? ms(samples[a].utc) : crossingMs(samples[a - 1], samples[a], body);
  const endMs = openEnd ? ms(samples[b].utc) : crossingMs(samples[b], samples[b + 1], body);
  return { up, startMs, endMs, openStart, openEnd, durationMs: endMs - startMs };
}

export function fmtDuration(msValue: number): string {
  const m = Math.max(0, Math.round(msValue / 60_000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  if (d > 0) return `${d} d ${p(h)} h ${p(mm)} m`;
  if (h > 0) return `${p(h)} h ${p(mm)} m`;
  return `${mm} m`;
}

export function fmtUtc(msValue: number): string {
  return new Date(msValue).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

export function fmtSigned(v: number, digits = 1): string {
  return `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)}°`;
}

/** Index of the sample closest to `utc`, or null when it lies outside the window. */
export function nearestIndex(samples: EphemerisSample[], utc: string): number | null {
  if (!samples.length) return null;
  const t = ms(utc);
  if (t < ms(samples[0].utc) || t > ms(samples[samples.length - 1].utc)) return null;
  let best = 0;
  for (let i = 1; i < samples.length; i += 1) if (Math.abs(ms(samples[i].utc) - t) < Math.abs(ms(samples[best].utc) - t)) best = i;
  return best;
}

/** True when a response was computed for a different place (the mock fixtures are one Apollo 11 month). */
export function isForSite(eph: EphemerisResponse, site: Site): boolean {
  return Math.abs(eph.site.latDeg - site.latDeg) < 0.01 && Math.abs(eph.site.lonDeg - site.lonDeg) < 0.01;
}

/**
 * Same request answered by the repo's moon-centric model (packages/scene3d/src/moon-centric/model.ts).
 * Smooth-sphere horizon, like the API with useTerrain = false.
 */
export function modelEphemeris(site: Site, startUtc: string, endUtc: string, stepMinutes: number): EphemerisResponse {
  const n = Math.min(4000, estimateSamples(startUtc, endUtc, stepMinutes));
  const t0 = parseUtcMs(startUtc);
  const samples: EphemerisSample[] = [];
  for (let k = 0; k < n; k += 1) {
    const date = new Date(t0 + k * stepMinutes * 60_000);
    const sky = localSky(computeSystemState(daysSinceJ2000(date)), site.latDeg, site.lonDeg);
    samples.push({
      utc: toUtcIso(date),
      sun: { azDeg: sky.sun.azDeg, elDeg: sky.sun.elDeg, rangeKm: sky.sun.distanceKm, visible: sky.sunlight > 0 },
      earth: { azDeg: sky.earth.azDeg, elDeg: sky.earth.elDeg, rangeKm: sky.earth.distanceKm, visible: sky.earthVisible },
    });
  }
  const frac = (b: Body) => (samples.length ? samples.filter((s) => s[b].visible).length / samples.length : 0);
  const firstSet = (b: Body) => {
    if (!samples.length || !samples[0][b].visible) return null;
    const t = nextTransition(samples, 0, b);
    return t ? toUtcIso(new Date(t.atMs)) : null;
  };
  return {
    site: { latDeg: site.latDeg, lonDeg: site.lonDeg },
    samples,
    horizon: null,
    summary: {
      sunlitFraction: frac("sun"),
      earthVisibleFraction: frac("earth"),
      nextSunsetUtc: firstSet("sun"),
      nextEarthsetUtc: firstSet("earth"),
    },
  };
}
