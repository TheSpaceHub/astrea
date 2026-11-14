"use client";
/**
 * Stylised rocket built from a triangulated mesh with faceted shading (CAD / low-poly
 * look). Drawn in local coordinates with the nozzle exit at (0, 0) and the nose at
 * (0, -length); place it with a transform. Owner: W1.
 */
import { useMemo } from "react";

interface Tri {
  pts: [number, number][];
  fill: string;
}

/** Deterministic pseudo-random generator so the mesh is identical on every render. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function mixHex(a: string, b: string, t: number) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `rgb(${pa.map((v, i) => Math.round(lerp(v, pb[i], t))).join(",")})`;
}

/** Faceted shade: 0 = dark steel blue, 0.5 = steel, 1 = near white. */
function shade(l: number) {
  const v = Math.max(0, Math.min(1, l));
  return v < 0.5 ? mixHex("#1f2b3d", "#6d7f96", v / 0.5) : mixHex("#6d7f96", "#eef2f6", (v - 0.5) / 0.5);
}

function buildMesh(L: number, seed: number): Tri[] {
  const rand = rng(seed);
  const tris: Tri[] = [];
  const fins: Tri[] = [];
  const R = 0.085 * L;

  // Radius profile from nozzle exit (s = 0) to nose tip (s = L).
  const radius = (s: number) => {
    if (s <= 0.07 * L) return lerp(0.072 * L, 0.046 * L, s / (0.07 * L));
    if (s <= 0.09 * L) return lerp(0.046 * L, R, (s - 0.07 * L) / (0.02 * L));
    if (s <= 0.64 * L) return R;
    const u = (s - 0.64 * L) / (0.36 * L);
    return R * Math.pow(Math.max(0, 1 - Math.pow(u, 1.7)), 0.62);
  };

  // Row stations: nozzle, body, nose.
  const rows: number[] = [0, 0.035, 0.07, 0.09];
  for (let i = 1; i <= 11; i++) rows.push(0.09 + (0.55 * i) / 11);
  for (let i = 1; i <= 8; i++) rows.push(0.64 + (0.36 * i) / 8);
  const S = rows.map((f) => f * L);
  const M = 8; // columns across the visible half-circumference

  // Vertex grid with jitter on interior points (projected cylinder: x = -r cos θ).
  const grid: [number, number][][] = S.map((s, i) => {
    const r = radius(s);
    return Array.from({ length: M + 1 }, (_, j) => {
      const th = (Math.PI * j) / M;
      let x = -r * Math.cos(th);
      let y = -s;
      const interiorRow = i > 0 && i < S.length - 1;
      const interiorCol = j > 0 && j < M;
      if (interiorRow && interiorCol) {
        x += (rand() - 0.5) * (r / M) * 0.5;
        y += (rand() - 0.5) * ((S[i + 1] - S[i - 1]) / 2) * 0.35;
      }
      return [x, y];
    });
  });

  for (let i = 0; i < S.length - 1; i++) {
    const sMid = (S[i] + S[i + 1]) / 2;
    const isNozzle = sMid < 0.09 * L;
    const isBand = sMid > 0.38 * L && sMid < 0.43 * L;
    const isNose = sMid > 0.64 * L;
    for (let j = 0; j < M; j++) {
      const a = grid[i][j];
      const b = grid[i][j + 1];
      const c = grid[i + 1][j + 1];
      const d = grid[i + 1][j];
      const quads: [number, number][][] = (i + j) % 2 === 0 ? [[a, b, c], [a, c, d]] : [[a, b, d], [b, c, d]];
      for (const q of quads) {
        const cx = (q[0][0] + q[1][0] + q[2][0]) / 3;
        const r = Math.max(1e-6, radius(sMid));
        const nx = cx / r; // -1 (lit side) .. 1 (shadow side)
        let l = 0.66 - 0.42 * nx + (rand() - 0.5) * 0.12;
        if (isNose) l += 0.06;
        if (isNozzle) l = 0.22 - 0.18 * nx + (rand() - 0.5) * 0.08;
        if (isBand) l -= 0.32;
        tris.push({ pts: q, fill: shade(l) });
      }
    }
  }

  // Fins: subdivided fans, left lit, right in shadow.
  const finRoot0 = 0.1 * L;
  const finRoot1 = 0.3 * L;
  const span = 0.11 * L;
  for (const side of [-1, 1]) {
    const root0: [number, number] = [side * R, -finRoot0];
    const root1: [number, number] = [side * R, -finRoot1];
    const tip0: [number, number] = [side * (R + span), -0.04 * L];
    const tip1: [number, number] = [side * (R + span * 0.9), -0.13 * L];
    const mid: [number, number] = [side * (R + span * 0.45), -0.13 * L];
    const fan: [number, number][][] = [
      [root0, tip0, mid],
      [tip0, tip1, mid],
      [tip1, root1, mid],
      [root1, root0, mid],
    ];
    fan.forEach((t, k) => fins.push({ pts: t, fill: shade((side < 0 ? 0.62 : 0.3) + (k % 2 ? 0.06 : -0.04)) }));
  }
  // Fins sit behind the body.
  return [...fins, ...tris];
}

export function MeshRocket({ length, seed = 11 }: { length: number; seed?: number }) {
  const tris = useMemo(() => buildMesh(length, seed), [length, seed]);
  return (
    <g>
      {tris.map((t, i) => (
        <polygon
          key={i}
          points={t.pts.map((p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`).join(" ")}
          fill={t.fill}
          stroke="rgba(235,242,250,0.22)"
          strokeWidth={0.5}
          strokeLinejoin="round"
        />
      ))}
    </g>
  );
}
