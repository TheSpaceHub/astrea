/** Date-window helpers for the shared timeline (any site, up to ~10 years). */

export const MAX_SAMPLES = 4000; // under API cap (5000); keeps the UI responsive
export const MAX_SPAN_DAYS = 3652; // ~10 years

export function parseUtcMs(utc: string): number {
  return Date.parse(utc.replace(/Z$/, "+00:00"));
}

export function toUtcIso(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Increase step so (span / step) stays ≤ maxSamples. */
export function clampStepMinutes(startUtc: string, endUtc: string, stepMinutes: number, maxSamples = MAX_SAMPLES): number {
  const spanMin = Math.max(1, (parseUtcMs(endUtc) - parseUtcMs(startUtc)) / 60_000);
  const need = Math.ceil(spanMin / Math.max(1, maxSamples));
  return Math.max(stepMinutes, need);
}

export function estimateSamples(startUtc: string, endUtc: string, stepMinutes: number): number {
  const spanMin = Math.max(0, (parseUtcMs(endUtc) - parseUtcMs(startUtc)) / 60_000);
  return Math.floor(spanMin / Math.max(1, stepMinutes)) + 1;
}
