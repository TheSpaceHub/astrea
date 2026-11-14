/**
 * Moon state at any time, interpolated from a /bodies response (the API's DE440 samples).
 * No physics model here: positions use cubic Hermite interpolation with finite-difference
 * velocities, the orientation quaternion is sign-aligned and renormalised. With hourly samples
 * the position error is at the metre level. Times outside the samples clamp to the nearest end.
 */
import type { Vec3 } from "./conventions";
import type { BodiesResponse } from "./schemas";

export interface MoonState {
  moonPosKm: Vec3;
  moonVelKmS: Vec3;
  moonQuat: [number, number, number, number];
}

export interface BodiesTrack {
  tMs: number[];
  samples: BodiesResponse["samples"];
}

/** Sort and index a /bodies response for interpolation (null if it has no samples). */
export function bodiesTrack(bodies: BodiesResponse | null | undefined): BodiesTrack | null {
  if (!bodies || bodies.samples.length === 0) return null;
  const samples = [...bodies.samples].sort((a, b) => Date.parse(a.utc) - Date.parse(b.utc));
  return { tMs: samples.map((s) => Date.parse(s.utc)), samples };
}

function velocityAt(track: BodiesTrack, i: number): Vec3 {
  const n = track.samples.length;
  if (n < 2) return [0, 0, 0];
  const a = Math.max(0, i - 1);
  const b = Math.min(n - 1, i + 1);
  const dt = (track.tMs[b] - track.tMs[a]) / 1000;
  const pa = track.samples[a].moonPosKm;
  const pb = track.samples[b].moonPosKm;
  return [(pb[0] - pa[0]) / dt, (pb[1] - pa[1]) / dt, (pb[2] - pa[2]) / dt];
}

/** Moon position (km), velocity (km/s) and MOON_ME -> J2000 quaternion at `tMs`. */
export function moonAtUtcMs(track: BodiesTrack, tMs: number): MoonState {
  const { tMs: ts, samples } = track;
  const n = samples.length;
  if (n === 1 || tMs <= ts[0] || tMs >= ts[n - 1]) {
    const i = n === 1 || tMs <= ts[0] ? 0 : n - 1;
    const s = samples[i];
    return { moonPosKm: [...s.moonPosKm] as Vec3, moonVelKmS: velocityAt(track, i), moonQuat: [...s.moonQuat] as MoonState["moonQuat"] };
  }
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= tMs) lo = mid;
    else hi = mid;
  }
  const h = (ts[hi] - ts[lo]) / 1000;
  const u = (tMs - ts[lo]) / (ts[hi] - ts[lo]);
  const p0 = samples[lo].moonPosKm;
  const p1 = samples[hi].moonPosKm;
  const m0 = velocityAt(track, lo);
  const m1 = velocityAt(track, hi);
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  const d00 = (6 * u2 - 6 * u) / h;
  const d10 = 3 * u2 - 4 * u + 1;
  const d01 = (-6 * u2 + 6 * u) / h;
  const d11 = 3 * u2 - 2 * u;
  const pos = [0, 1, 2].map((k) => h00 * p0[k] + h10 * h * m0[k] + h01 * p1[k] + h11 * h * m1[k]) as Vec3;
  const vel = [0, 1, 2].map((k) => d00 * p0[k] + d10 * m0[k] + d01 * p1[k] + d11 * m1[k]) as Vec3;
  const q0 = samples[lo].moonQuat;
  let q1 = samples[hi].moonQuat;
  if (q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2] + q0[3] * q1[3] < 0) q1 = [-q1[0], -q1[1], -q1[2], -q1[3]];
  const q = [0, 1, 2, 3].map((k) => (1 - u) * q0[k] + u * q1[k]);
  const qn = Math.hypot(...q);
  return { moonPosKm: pos, moonVelKmS: vel, moonQuat: [q[0] / qn, q[1] / qn, q[2] / qn, q[3] / qn] };
}

/** UTC times for a /bodies request covering [startUtc - padH, endUtc + padH] every `stepMin` minutes. */
export function bodiesTrackUtcs(startUtc: string, endUtc: string, stepMin = 60, padH = 6): string[] {
  const t0 = Date.parse(startUtc) - padH * 3_600_000;
  const t1 = Date.parse(endUtc) + padH * 3_600_000;
  const out: string[] = [];
  for (let t = t0; t <= t1; t += stepMin * 60_000) out.push(new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z"));
  return out;
}
