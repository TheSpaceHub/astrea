/**
 * Colour scale for viability.
 * Gate-fail (score 0) = hard no-go; suitable scores use a clean ramp.
 */

export const UNSUITABLE_RGB = { r: 42, g: 18, b: 24 } as const;
export const MAP_BG_RGB = { r: 6, g: 8, b: 14 } as const;

/** v01 in (0, 1] for suitable; 0 = no-go. */
export function viabilityColor(v01: number, alpha = 1): string {
  const t = Math.max(0, Math.min(1, v01));
  if (t <= 0) {
    return `rgba(${UNSUITABLE_RGB.r},${UNSUITABLE_RGB.g},${UNSUITABLE_RGB.b},${alpha})`;
  }
  // soft coral → gold → mint (readable on dark UI)
  const stops = [
    { t: 0.02, r: 190, g: 72, b: 58 },
    { t: 0.35, r: 220, g: 150, b: 60 },
    { t: 0.65, r: 90, g: 180, b: 140 },
    { t: 1.0, r: 56, g: 196, b: 180 },
  ];
  let a = stops[0]!;
  let b = stops[stops.length - 1]!;
  for (let i = 0; i < stops.length - 1; i++) {
    if (t >= stops[i]!.t && t <= stops[i + 1]!.t) {
      a = stops[i]!;
      b = stops[i + 1]!;
      break;
    }
  }
  const u = (t - a.t) / (b.t - a.t || 1);
  const r = Math.round(a.r + (b.r - a.r) * u);
  const g = Math.round(a.g + (b.g - a.g) * u);
  const bl = Math.round(a.b + (b.b - a.b) * u);
  return `rgba(${r},${g},${bl},${alpha})`;
}

export function scoreToColor(score: number, valueMax = 100, alpha = 1): string {
  if (!(score > 0)) return viabilityColor(0, alpha);
  return viabilityColor(score / valueMax, alpha);
}

export function parseRgba(c: string): [number, number, number, number] {
  const m = c.match(/[\d.]+/g);
  if (!m || m.length < 3) return [0, 0, 0, 1];
  return [Number(m[0]), Number(m[1]), Number(m[2]), m[3] !== undefined ? Number(m[3]) : 1];
}

export function viabilityLegendStops(): { t: number; label: string; noGo?: boolean }[] {
  return [
    { t: 0, label: "no-go", noGo: true },
    { t: 0.35, label: "35" },
    { t: 0.65, label: "65" },
    { t: 1, label: "100" },
  ];
}
