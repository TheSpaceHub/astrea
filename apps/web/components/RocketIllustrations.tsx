"use client";
/**
 * Technical side-elevation drawings of the five launch vehicles, in true metres.
 *
 * Every drawing uses the same coordinate system: x = 0 is the vehicle centreline,
 * y = 0 is the tip and y = heightM is the base (SVG y grows downwards). Because all
 * five share real units, they can be placed side by side or on the launch pad at the
 * correct relative scale.
 *
 * - <RocketGraphic>      bare <g> in metres, for embedding in another SVG (launch pad).
 * - <RocketIllustration> standalone transparent <svg>, cropped to the vehicle.
 * - <RocketDefs>         the metallic materials; render once per <svg>.
 */
import { useId, type CSSProperties, type ReactNode } from "react";
import type { RocketId } from "@/data/rocketsData";

/* ------------------------------------------------------------------------------------ */
/* Extents                                                                              */
/* ------------------------------------------------------------------------------------ */

/** Overall height and half-width (fins, boosters, grid fins included), metres. */
export const ROCKET_EXTENT: Record<RocketId, { heightM: number; halfWidthM: number; bodyDiameterM: number }> = {
  "mercury-redstone": { heightM: 25.4, halfWidthM: 1.98, bodyDiameterM: 1.78 },
  "saturn-v": { heightM: 110.6, halfWidthM: 9.4, bodyDiameterM: 10 },
  "sls-block-1": { heightM: 98, halfWidthM: 9.0, bodyDiameterM: 8.4 },
  "falcon-9": { heightM: 70, halfWidthM: 2.95, bodyDiameterM: 3.7 },
  starship: { heightM: 123, halfWidthM: 7.4, bodyDiameterM: 9 },
  "falcon-9-clps": { heightM: 70, halfWidthM: 2.95, bodyDiameterM: 3.7 },
  "vulcan-vc6": { heightM: 61.6, halfWidthM: 4.4, bodyDiameterM: 5.4 },
  "new-glenn": { heightM: 98, halfWidthM: 5.2, bodyDiameterM: 7 },
  "starship-hls": { heightM: 123, halfWidthM: 7.4, bodyDiameterM: 9 },
  "custom-vehicle": { heightM: 75, halfWidthM: 2.85, bodyDiameterM: 5.5 },
};

/* ------------------------------------------------------------------------------------ */
/* Materials                                                                            */
/* ------------------------------------------------------------------------------------ */

type Mat =
  | "white"
  | "black"
  | "orange"
  | "steel"
  | "steelDark"
  | "silver"
  | "engine"
  | "carbon"
  | "tile"
  | "escape";

/** Horizontal cylinder shading: light from the upper left, soft terminator on the right. */
const MATERIALS: Record<Mat, [number, string][]> = {
  white: [[0, "#5f6670"], [0.1, "#9aa1aa"], [0.3, "#e4e8ec"], [0.42, "#f3f5f7"], [0.62, "#cdd2d8"], [0.86, "#8d949d"], [1, "#59606a"]],
  black: [[0, "#060708"], [0.12, "#17191c"], [0.34, "#3a3e44"], [0.46, "#2d3035"], [0.7, "#17191c"], [1, "#050506"]],
  orange: [[0, "#4b230a"], [0.12, "#8a4517"], [0.32, "#c9733a"], [0.44, "#d98a50"], [0.64, "#b2602a"], [0.88, "#723812"], [1, "#46200a"]],
  steel: [[0, "#43484f"], [0.1, "#6f767e"], [0.28, "#c4c9ce"], [0.4, "#e3e6e9"], [0.5, "#b9bec4"], [0.66, "#8e959c"], [0.86, "#6a7178"], [1, "#3f444a"]],
  steelDark: [[0, "#2a2e33"], [0.25, "#5b6168"], [0.42, "#7d848b"], [0.7, "#4a5056"], [1, "#25282c"]],
  silver: [[0, "#5a5f66"], [0.16, "#8f969e"], [0.36, "#d6dadf"], [0.5, "#aeb4bb"], [0.74, "#80868e"], [1, "#4d5258"]],
  engine: [[0, "#121315"], [0.2, "#3c3f44"], [0.4, "#6c7077"], [0.55, "#45484e"], [0.8, "#222428"], [1, "#0e0f10"]],
  carbon: [[0, "#050506"], [0.2, "#141517"], [0.4, "#2a2c30"], [0.55, "#1d1f22"], [1, "#050506"]],
  tile: [[0, "#060607"], [0.3, "#1a1b1e"], [0.5, "#26282c"], [0.75, "#141517"], [1, "#060607"]],
  escape: [[0, "#4a1708"], [0.25, "#8f3414"], [0.45, "#b94a20"], [0.7, "#7c2a10"], [1, "#3e1306"]],
};

function safeId(raw: string) {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "");
}

/** Gradient + pattern definitions. `p` is the id prefix shared with the graphics. */
export function RocketDefs({ p }: { p: string }) {
  return (
    <defs>
      {(Object.keys(MATERIALS) as Mat[]).map((m) => (
        <linearGradient key={m} id={`${p}-${m}`} x1="0" y1="0" x2="1" y2="0">
          {MATERIALS[m].map(([o, c]) => (
            <stop key={o} offset={o} stopColor={c} />
          ))}
        </linearGradient>
      ))}
      {/* Vertical fade for engine bells: darker towards the exit plane. */}
      <linearGradient id={`${p}-bellShade`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#000" stopOpacity="0" />
        <stop offset="1" stopColor="#000" stopOpacity="0.45" />
      </linearGradient>
      {/* Hexagonal thermal-protection tiles, 0.6 m pitch. */}
      <pattern id={`${p}-hex`} width="0.6" height="1.04" patternUnits="userSpaceOnUse">
        <path
          d="M0.15 0 L0.45 0 L0.6 0.26 L0.45 0.52 L0.15 0.52 L0 0.26 Z M0.45 0.52 L0.6 0.78 L0.45 1.04 M0.15 0.52 L0 0.78 L0.15 1.04"
          fill="none"
          stroke="#3a3d42"
          strokeWidth="0.03"
        />
      </pattern>
    </defs>
  );
}

/* ------------------------------------------------------------------------------------ */
/* Drawing primitives (metres; h = height above the base)                              */
/* ------------------------------------------------------------------------------------ */

const EDGE = "rgba(0,0,0,0.55)";
const SEAM = "rgba(0,0,0,0.26)";

interface Ctx {
  p: string;
  H: number;
}

const fill = (c: Ctx, m: Mat) => `url(#${c.p}-${m})`;
const Y = (c: Ctx, h: number) => c.H - h;

/** Vertical cylinder section between heights h0 < h1. */
function Cyl({ c, h0, h1, d, m, x = 0, edge = true }: { c: Ctx; h0: number; h1: number; d: number; m: Mat; x?: number; edge?: boolean }) {
  return (
    <rect
      x={x - d / 2}
      y={Y(c, h1)}
      width={d}
      height={h1 - h0}
      fill={fill(c, m)}
      stroke={edge ? EDGE : "none"}
      strokeWidth={0.6}
      vectorEffect="non-scaling-stroke"
    />
  );
}

/** Conical frustum from diameter d0 at h0 to d1 at h1. */
function Frustum({ c, h0, d0, h1, d1, m, x = 0 }: { c: Ctx; h0: number; d0: number; h1: number; d1: number; m: Mat; x?: number }) {
  const pts = [
    [x - d0 / 2, Y(c, h0)],
    [x - d1 / 2, Y(c, h1)],
    [x + d1 / 2, Y(c, h1)],
    [x + d0 / 2, Y(c, h0)],
  ]
    .map((q) => q.join(","))
    .join(" ");
  return <polygon points={pts} fill={fill(c, m)} stroke={EDGE} strokeWidth={0.6} vectorEffect="non-scaling-stroke" />;
}

/** Tangent-ogive radius at distance s (0..L) above the ogive base. */
function ogiveR(r0: number, L: number, s: number) {
  const rho = (r0 * r0 + L * L) / (2 * r0);
  const v = rho * rho - s * s;
  return Math.max(0, Math.sqrt(Math.max(0, v)) + r0 - rho);
}

function ogivePathD(c: Ctx, h0: number, r0: number, L: number, x = 0, bluntR = 0) {
  const n = 28;
  const left: string[] = [];
  const right: string[] = [];
  for (let i = 0; i <= n; i++) {
    const s = (L * i) / n;
    const r = Math.max(ogiveR(r0, L, s), i === n ? bluntR : 0);
    left.push(`${(x - r).toFixed(3)},${Y(c, h0 + s).toFixed(3)}`);
    right.unshift(`${(x + r).toFixed(3)},${Y(c, h0 + s).toFixed(3)}`);
  }
  return `M${left.join(" L")} L${right.join(" L")} Z`;
}

function Ogive({ c, h0, r0, L, m, x = 0, blunt = 0 }: { c: Ctx; h0: number; r0: number; L: number; m: Mat; x?: number; blunt?: number }) {
  return <path d={ogivePathD(c, h0, r0, L, x, blunt)} fill={fill(c, m)} stroke={EDGE} strokeWidth={0.6} vectorEffect="non-scaling-stroke" />;
}

/** Engine nozzle: throat diameter dt at hTop, exit diameter de at hBot (hBot < hTop). */
function Bell({ c, x, hTop, hBot, dt, de, m = "engine" }: { c: Ctx; x: number; hTop: number; hBot: number; dt: number; de: number; m?: Mat }) {
  const yt = Y(c, hTop);
  const yb = Y(c, hBot);
  const len = yb - yt;
  const d = `M${x - dt / 2},${yt} C${x - dt / 2},${yt + len * 0.45} ${x - de / 2 + de * 0.04},${yb - len * 0.25} ${x - de / 2},${yb}
    L${x + de / 2},${yb} C${x + de / 2 - de * 0.04},${yb - len * 0.25} ${x + dt / 2},${yt + len * 0.45} ${x + dt / 2},${yt} Z`;
  return (
    <g>
      <path d={d} fill={fill(c, m)} stroke={EDGE} strokeWidth={0.6} vectorEffect="non-scaling-stroke" />
      <path d={d} fill={`url(#${c.p}-bellShade)`} />
      <line x1={x - de / 2} y1={yb} x2={x + de / 2} y2={yb} stroke="#000" strokeOpacity={0.8} strokeWidth={1} vectorEffect="non-scaling-stroke" />
    </g>
  );
}

/** Horizontal weld / panel seam across a body of diameter d. */
function Seam({ c, h, d, x = 0, o = SEAM }: { c: Ctx; h: number; d: number; x?: number; o?: string }) {
  return <line x1={x - d / 2} y1={Y(c, h)} x2={x + d / 2} y2={Y(c, h)} stroke={o} strokeWidth={0.6} vectorEffect="non-scaling-stroke" />;
}

/** Vertical stringer / corrugation lines over a band. */
function Corrugation({ c, h0, h1, d, pitch, x = 0, o = "rgba(0,0,0,0.16)" }: { c: Ctx; h0: number; h1: number; d: number; pitch: number; x?: number; o?: string }) {
  const lines: ReactNode[] = [];
  const r = d / 2;
  // Project evenly spaced circumferential stringers onto the side view.
  const n = Math.max(4, Math.round((Math.PI * d) / pitch / 2));
  for (let i = 1; i < n; i++) {
    const xi = x - r * Math.cos((Math.PI * i) / n);
    lines.push(<line key={i} x1={xi} y1={Y(c, h0)} x2={xi} y2={Y(c, h1)} stroke={o} strokeWidth={0.5} vectorEffect="non-scaling-stroke" />);
  }
  return <g>{lines}</g>;
}

/** Rectangle band clipped to part of the body width (roll-pattern paint, raceways…). */
function Band({ c, h0, h1, x0, x1, m }: { c: Ctx; h0: number; h1: number; x0: number; x1: number; m: Mat }) {
  return <rect x={x0} y={Y(c, h1)} width={x1 - x0} height={h1 - h0} fill={fill(c, m)} />;
}

/** Open lattice truss (escape towers): two legs with X bracing. */
function Lattice({ c, h0, w0, h1, w1, bays, m, sw }: { c: Ctx; h0: number; w0: number; h1: number; w1: number; bays: number; m: Mat; sw: number }) {
  const els: ReactNode[] = [];
  const at = (t: number) => ({ h: h0 + (h1 - h0) * t, w: w0 + (w1 - w0) * t });
  const col = m === "escape" ? "#a3401b" : m === "steelDark" ? "#5b6168" : "#3a3e44";
  els.push(<line key="l" x1={-w0 / 2} y1={Y(c, h0)} x2={-w1 / 2} y2={Y(c, h1)} stroke={col} strokeWidth={sw} />);
  els.push(<line key="r" x1={w0 / 2} y1={Y(c, h0)} x2={w1 / 2} y2={Y(c, h1)} stroke={col} strokeWidth={sw} />);
  for (let i = 0; i < bays; i++) {
    const a = at(i / bays);
    const b = at((i + 1) / bays);
    els.push(<line key={`a${i}`} x1={-a.w / 2} y1={Y(c, a.h)} x2={b.w / 2} y2={Y(c, b.h)} stroke={col} strokeWidth={sw * 0.6} />);
    els.push(<line key={`b${i}`} x1={a.w / 2} y1={Y(c, a.h)} x2={-b.w / 2} y2={Y(c, b.h)} stroke={col} strokeWidth={sw * 0.6} />);
    els.push(<line key={`h${i}`} x1={-b.w / 2} y1={Y(c, b.h)} x2={b.w / 2} y2={Y(c, b.h)} stroke={col} strokeWidth={sw * 0.7} />);
  }
  return <g>{els}</g>;
}

/** Grid fin seen face-on: frame plus diagonal lattice. */
function GridFin({ c, x0, x1, h0, h1, cells = 6 }: { c: Ctx; x0: number; x1: number; h0: number; h1: number; cells?: number }) {
  const w = x1 - x0;
  const hgt = h1 - h0;
  const step = Math.max(w, hgt) / cells;
  const lines: ReactNode[] = [];
  for (let k = -cells * 2; k <= cells * 2; k++) {
    const off = k * step;
    lines.push(<line key={`p${k}`} x1={x0 + off} y1={Y(c, h0)} x2={x0 + off + hgt} y2={Y(c, h1)} />);
    lines.push(<line key={`n${k}`} x1={x0 + off} y1={Y(c, h1)} x2={x0 + off + hgt} y2={Y(c, h0)} />);
  }
  const clipId = `${c.p}-gf-${Math.round(x0 * 100)}-${Math.round(h0 * 100)}`;
  return (
    <g>
      <clipPath id={clipId}>
        <rect x={x0} y={Y(c, h1)} width={w} height={hgt} />
      </clipPath>
      <rect x={x0} y={Y(c, h1)} width={w} height={hgt} fill="#1b1d20" fillOpacity={0.55} />
      <g clipPath={`url(#${clipId})`} stroke="#8a9098" strokeWidth={0.6} vectorEffect="non-scaling-stroke">
        {lines}
      </g>
      <rect x={x0} y={Y(c, h1)} width={w} height={hgt} fill="none" stroke="#5f656c" strokeWidth={Math.min(w, hgt) * 0.07} />
    </g>
  );
}

/** Fin with a straight root on the body and a swept tip. Points as [x, h]. */
function Fin({ c, pts, m }: { c: Ctx; pts: [number, number][]; m: Mat }) {
  const d = pts.map(([x, h]) => `${x},${Y(c, h)}`).join(" ");
  return <polygon points={d} fill={fill(c, m)} stroke={EDGE} strokeWidth={0.6} vectorEffect="non-scaling-stroke" />;
}

/* ------------------------------------------------------------------------------------ */
/* Vehicles                                                                             */
/* ------------------------------------------------------------------------------------ */

function MercuryRedstone({ p }: { p: string }) {
  const c: Ctx = { p, H: 25.4 };
  const d = 1.78;
  const r = d / 2;
  return (
    <g>
      {/* Jet vane / nozzle */}
      <Bell c={c} x={0} hTop={0.75} hBot={0} dt={0.45} de={0.82} />
      {/* Side fins (left/right) and the edge-on front fin */}
      <Fin c={c} m="black" pts={[[-r, 0.45], [-r - 1.08, 0.3], [-r - 1.08, 1.2], [-r, 2.75]]} />
      <Fin c={c} m="black" pts={[[r, 0.45], [r + 1.08, 0.3], [r + 1.08, 1.2], [r, 2.75]]} />
      {/* Booster body */}
      <Cyl c={c} h0={0.6} h1={17.6} d={d} m="white" />
      {/* Tail unit roll pattern and forward band */}
      <Band c={c} h0={0.6} h1={4.1} x0={-r} x1={0} m="black" />
      <Band c={c} h0={15.3} h1={15.9} x0={-r} x1={r} m="black" />
      <Rect0 c={c} h0={0.3} h1={2.75} x0={-0.07} x1={0.07} m="black" />
      {[2.0, 4.1, 7.2, 10.6, 13.2, 15.3, 15.9].map((h) => (
        <Seam key={h} c={c} h={h} d={d} />
      ))}
      <Corrugation c={c} h0={0.6} h1={4.1} d={d} pitch={0.25} />
      {/* Instrument compartment and spacecraft adapter */}
      <Cyl c={c} h0={17.6} h1={18.6} d={d} m="silver" />
      <Seam c={c} h={18.1} d={d} />
      {/* Mercury capsule: heat shield, shingled conical afterbody, recovery section */}
      <Cyl c={c} h0={18.6} h1={18.76} d={1.89} m="carbon" />
      <Frustum c={c} h0={18.76} d0={1.86} h1={20.75} d1={0.74} m="black" />
      {Array.from({ length: 14 }, (_, i) => {
        const h = 18.9 + i * 0.135;
        const dd = 1.86 - ((h - 18.76) / (20.75 - 18.76)) * (1.86 - 0.74);
        return <Seam key={i} c={c} h={h} d={dd} o="rgba(255,255,255,0.06)" />;
      })}
      <Frustum c={c} h0={20.75} d0={0.74} h1={21.6} d1={0.62} m="black" />
      {/* Launch escape system */}
      <Lattice c={c} h0={21.6} w0={0.6} h1={24.25} w1={0.3} bays={4} m="escape" sw={0.045} />
      <Cyl c={c} h0={24.25} h1={25.0} d={0.3} m="escape" />
      <Frustum c={c} h0={25.0} d0={0.3} h1={25.4} d1={0.05} m="escape" />
    </g>
  );
}

/** Plain rectangle helper (edge-on fins, raceways). */
function Rect0({ c, h0, h1, x0, x1, m }: { c: Ctx; h0: number; h1: number; x0: number; x1: number; m: Mat }) {
  return <rect x={x0} y={Y(c, h1)} width={x1 - x0} height={h1 - h0} fill={fill(c, m)} stroke={EDGE} strokeWidth={0.5} vectorEffect="non-scaling-stroke" />;
}

function SaturnV({ p }: { p: string }) {
  const c: Ctx = { p, H: 110.6 };
  const D = 10;
  const R = 5;
  const d3 = 6.6;
  return (
    <g>
      {/* F-1 engines: centre engine behind, two outboard engines in front */}
      <Bell c={c} x={0} hTop={4.4} hBot={0.5} dt={1.3} de={3.6} />
      <Bell c={c} x={-3.05} hTop={4.4} hBot={0} dt={1.3} de={3.7} />
      <Bell c={c} x={3.05} hTop={4.4} hBot={0} dt={1.3} de={3.7} />
      {/* Fins mounted on the engine fairings */}
      <Fin c={c} m="white" pts={[[-5.9, 2.6], [-9.4, 1.4], [-9.4, 4.6], [-5.6, 9.2]]} />
      <Fin c={c} m="white" pts={[[5.9, 2.6], [9.4, 1.4], [9.4, 4.6], [5.6, 9.2]]} />
      {/* S-IC first stage */}
      <Cyl c={c} h0={4.0} h1={42.1} d={D} m="white" />
      <Band c={c} h0={4.0} h1={12.2} x0={-R} x1={0} m="black" />
      <Band c={c} h0={22.6} h1={26.4} x0={0} x1={R} m="black" />
      <Band c={c} h0={38.9} h1={42.1} x0={-R} x1={0} m="black" />
      <Corrugation c={c} h0={4.0} h1={12.2} d={D} pitch={0.9} />
      <Corrugation c={c} h0={22.6} h1={26.4} d={D} pitch={0.9} />
      <Corrugation c={c} h0={38.9} h1={42.1} d={D} pitch={0.9} />
      {[12.2, 22.6, 26.4, 38.9].map((h) => (
        <Seam key={h} c={c} h={h} d={D} o={EDGE} />
      ))}
      {/* Outboard engine fairings (in front of the stage) */}
      <Frustum c={c} h0={3.6} d0={3.3} h1={10.8} d1={1.4} m="white" x={-4.85} />
      <Frustum c={c} h0={3.6} d0={3.3} h1={10.8} d1={1.4} m="white" x={4.85} />
      {/* S-IC / S-II interstage */}
      <Cyl c={c} h0={42.1} h1={47.6} d={D} m="white" />
      <Corrugation c={c} h0={42.1} h1={47.6} d={D} pitch={0.9} />
      <Seam c={c} h={42.1} d={D} o={EDGE} />
      {/* S-II second stage */}
      <Cyl c={c} h0={47.6} h1={66.9} d={D} m="white" />
      {[47.6, 49.2, 53.0, 57.0, 61.0, 64.8].map((h) => (
        <Seam key={h} c={c} h={h} d={D} />
      ))}
      <Corrugation c={c} h0={64.8} h1={66.9} d={D} pitch={0.9} />
      {/* Tapered S-II / S-IVB interstage */}
      <Frustum c={c} h0={66.9} d0={D} h1={72.0} d1={d3} m="white" />
      {/* S-IVB third stage with aft roll pattern */}
      <Cyl c={c} h0={72.0} h1={84.7} d={d3} m="white" />
      <Band c={c} h0={72.0} h1={75.6} x0={-d3 / 2} x1={0} m="black" />
      <Corrugation c={c} h0={72.0} h1={75.6} d={d3} pitch={0.7} />
      {[75.6, 82.6].map((h) => (
        <Seam key={h} c={c} h={h} d={d3} o={EDGE} />
      ))}
      {/* Instrument unit */}
      <Cyl c={c} h0={84.7} h1={85.6} d={d3} m="silver" />
      {/* Spacecraft–LM adapter */}
      <Frustum c={c} h0={85.6} d0={d3} h1={94.1} d1={3.9} m="white" />
      <line x1={0} y1={Y(c, 85.6)} x2={0} y2={Y(c, 94.1)} stroke={SEAM} strokeWidth={0.6} vectorEffect="non-scaling-stroke" />
      {/* Service module */}
      <Cyl c={c} h0={94.1} h1={98.0} d={3.9} m="silver" />
      <Corrugation c={c} h0={94.6} h1={97.6} d={3.9} pitch={1.1} o="rgba(0,0,0,0.22)" />
      {/* Command module under the boost protective cover */}
      <Frustum c={c} h0={98.0} d0={3.9} h1={101.2} d1={0.95} m="white" />
      {/* Launch escape system */}
      <Lattice c={c} h0={101.2} w0={1.5} h1={104.6} w1={0.75} bays={3} m="steelDark" sw={0.09} />
      <Cyl c={c} h0={104.6} h1={108.6} d={0.68} m="white" />
      <Band c={c} h0={104.6} h1={105.1} x0={-0.34} x1={0.34} m="black" />
      <Frustum c={c} h0={108.6} d0={0.68} h1={110.6} d1={0.08} m="black" />
    </g>
  );
}

function SLS({ p }: { p: string }) {
  const c: Ctx = { p, H: 98 };
  const D = 8.4;
  const sx = 6.4; // SRB centreline offset
  const sd = 3.71;
  const srb = (x: number, k: string) => (
    <g key={k}>
      <Bell c={c} x={x} hTop={3.2} hBot={0} dt={1.4} de={3.75} m="steelDark" />
      <Frustum c={c} h0={3.0} d0={5.3} h1={7.6} d1={sd} m="white" x={x} />
      <Cyl c={c} h0={7.6} h1={45.6} d={sd} m="white" x={x} />
      {[15.0, 22.5, 30.1, 37.7].map((h) => (
        <Band key={h} c={c} h0={h - 0.18} h1={h + 0.18} x0={x - sd / 2} x1={x + sd / 2} m="steelDark" />
      ))}
      <Band c={c} h0={44.6} h1={45.6} x0={x - sd / 2} x1={x + sd / 2} m="black" />
      <Cyl c={c} h0={45.6} h1={48.2} d={sd} m="white" x={x} />
      <Frustum c={c} h0={48.2} d0={sd} h1={53.4} d1={0.7} m="white" x={x} />
      <Frustum c={c} h0={53.4} d0={0.7} h1={54.2} d1={0.1} m="steelDark" x={x} />
    </g>
  );
  return (
    <g>
      {/* RS-25 engines */}
      <Bell c={c} x={-1.75} hTop={4.2} hBot={0.1} dt={0.9} de={2.35} />
      <Bell c={c} x={1.75} hTop={4.2} hBot={0.1} dt={0.9} de={2.35} />
      {/* Core stage */}
      <Frustum c={c} h0={3.9} d0={7.2} h1={5.2} d1={D} m="orange" />
      <Cyl c={c} h0={5.2} h1={65.0} d={D} m="orange" />
      <Corrugation c={c} h0={5.2} h1={11.0} d={D} pitch={0.8} o="rgba(40,15,0,0.28)" />
      <Corrugation c={c} h0={40.6} h1={47.4} d={D} pitch={0.8} o="rgba(40,15,0,0.28)" />
      {[11.0, 40.6, 47.4, 62.4].map((h) => (
        <Seam key={h} c={c} h={h} d={D} o="rgba(40,15,0,0.45)" />
      ))}
      {/* Launch vehicle stage adapter */}
      <Frustum c={c} h0={65.0} d0={D} h1={73.6} d1={5.0} m="white" />
      <Seam c={c} h={69.0} d={6.8} />
      {/* Orion stage adapter, spacecraft adapter fairings */}
      <Cyl c={c} h0={73.6} h1={75.0} d={5.0} m="silver" />
      <Cyl c={c} h0={75.0} h1={81.6} d={5.2} m="white" />
      <line x1={0} y1={Y(c, 75)} x2={0} y2={Y(c, 81.6)} stroke={SEAM} strokeWidth={0.6} vectorEffect="non-scaling-stroke" />
      {/* Ogive fairing over the Orion crew module */}
      <Frustum c={c} h0={81.6} d0={5.0} h1={88.4} d1={1.3} m="white" />
      {/* Launch abort system */}
      <Cyl c={c} h0={88.4} h1={94.4} d={1.0} m="white" />
      <Band c={c} h0={88.4} h1={89.0} x0={-0.5} x1={0.5} m="steelDark" />
      <Cyl c={c} h0={94.4} h1={95.6} d={1.15} m="steelDark" />
      <Cyl c={c} h0={95.6} h1={97.0} d={0.9} m="white" />
      <Frustum c={c} h0={97.0} d0={0.9} h1={98.0} d1={0.12} m="steelDark" />
      {/* Solid rocket boosters with forward/aft attach struts */}
      {srb(-sx, "L")}
      {srb(sx, "R")}
      {[-1, 1].map((s) => (
        <g key={s} stroke="#2a2d31" strokeWidth={0.22}>
          <line x1={s * (D / 2)} y1={Y(c, 8.4)} x2={s * (sx - sd / 2)} y2={Y(c, 8.4)} />
          <line x1={s * (D / 2)} y1={Y(c, 46.6)} x2={s * (sx - sd / 2)} y2={Y(c, 46.6)} />
        </g>
      ))}
    </g>
  );
}

function Falcon9({ p }: { p: string }) {
  const c: Ctx = { p, H: 70 };
  const D = 3.7;
  const R = D / 2;
  return (
    <g>
      {/* Merlin 1D engines (outer ring, front row) */}
      {[-1.25, 0, 1.25].map((x) => (
        <Bell key={x} c={c} x={x} hTop={1.8} hBot={0} dt={0.42} de={0.98} />
      ))}
      {/* Octaweb heat shield */}
      <Cyl c={c} h0={1.6} h1={2.4} d={D} m="steelDark" />
      {/* First stage */}
      <Cyl c={c} h0={2.4} h1={41.2} d={D} m="white" />
      {[9.0, 16.5, 24.0, 31.5, 38.9].map((h) => (
        <Seam key={h} c={c} h={h} d={D} />
      ))}
      {/* Folded landing legs: two at the limbs, one facing the viewer */}
      <Rect0 c={c} h0={1.0} h1={11.4} x0={-R - 0.22} x1={-R + 0.2} m="carbon" />
      <Rect0 c={c} h0={1.0} h1={11.4} x0={R - 0.2} x1={R + 0.22} m="carbon" />
      <Rect0 c={c} h0={1.0} h1={11.4} x0={-0.38} x1={0.38} m="carbon" />
      <Band c={c} h0={10.4} h1={11.0} x0={-0.3} x1={0.3} m="steelDark" />
      {/* Carbon-composite interstage */}
      <Cyl c={c} h0={41.2} h1={47.7} d={D} m="carbon" />
      {/* Grid fins (stowed) */}
      <GridFin c={c} x0={-R - 1.05} x1={-R} h0={45.9} h1={47.3} cells={4} />
      <GridFin c={c} x0={R} x1={R + 1.05} h0={45.9} h1={47.3} cells={4} />
      <GridFin c={c} x0={-0.62} x1={0.62} h0={45.85} h1={47.35} cells={4} />
      {/* Second stage */}
      <Cyl c={c} h0={47.7} h1={55.6} d={D} m="white" />
      <Seam c={c} h={51.8} d={D} />
      {/* Payload fairing */}
      <Frustum c={c} h0={55.6} d0={D} h1={56.9} d1={5.2} m="white" />
      <Cyl c={c} h0={56.9} h1={63.5} d={5.2} m="white" />
      <Ogive c={c} h0={63.5} r0={2.6} L={6.5} m="white" blunt={0.28} />
      <line x1={0} y1={Y(c, 55.6)} x2={0} y2={Y(c, 69.8)} stroke={SEAM} strokeWidth={0.7} vectorEffect="non-scaling-stroke" />
    </g>
  );
}

function Starship({ p }: { p: string }) {
  const c: Ctx = { p, H: 123 };
  const D = 9;
  const R = D / 2;
  const noseL = 19;
  const shipBase = 71;
  const noseBase = 104;
  const shipClip = `${p}-shipclip`;
  const rAt = (h: number) => (h <= noseBase ? R : ogiveR(R, noseL, h - noseBase));
  return (
    <g>
      {/* Raptor engines, outer ring front half */}
      {[-3.75, -2.5, -1.25, 0, 1.25, 2.5, 3.75].map((x) => (
        <Bell key={x} c={c} x={x} hTop={2.6} hBot={0} dt={0.55} de={1.28} />
      ))}
      {/* Super Heavy booster */}
      <Cyl c={c} h0={2.4} h1={7.0} d={D} m="steelDark" />
      <Cyl c={c} h0={7.0} h1={69.0} d={D} m="steel" />
      {Array.from({ length: 34 }, (_, i) => 7.0 + i * 1.83).map((h) => (
        <Seam key={h} c={c} h={h} d={D} o="rgba(0,0,0,0.13)" />
      ))}
      {/* Raceway conduit */}
      <Rect0 c={c} h0={7.5} h1={66.5} x0={2.3} x1={2.75} m="steelDark" />
      {/* Grid fins */}
      <GridFin c={c} x0={-R - 2.9} x1={-R} h0={63.6} h1={67.4} cells={6} />
      <GridFin c={c} x0={R} x1={R + 2.9} h0={63.6} h1={67.4} cells={6} />
      {/* Hot-staging ring */}
      <Cyl c={c} h0={69.0} h1={71.0} d={D} m="steel" />
      {Array.from({ length: 15 }, (_, i) => -R + 0.45 + i * 0.58).map((x) => (
        <rect key={x} x={x} y={Y(c, 70.75)} width={0.26} height={1.5} fill="#0b0c0d" />
      ))}
      {/* Ship: steel hull, then thermal-protection tiles on the windward half */}
      <clipPath id={shipClip}>
        <rect x={-R} y={Y(c, noseBase)} width={D} height={noseBase - shipBase} />
        <path d={ogivePathD(c, noseBase, R, noseL, 0, 0.6)} />
      </clipPath>
      <Cyl c={c} h0={shipBase} h1={noseBase} d={D} m="steel" />
      <Ogive c={c} h0={noseBase} r0={R} L={noseL} m="steel" blunt={0.6} />
      <g clipPath={`url(#${shipClip})`}>
        <rect x={-R} y={0} width={R - 0.35} height={Y(c, shipBase + 0.6)} fill={fill(c, "tile")} />
        <rect x={-R} y={0} width={R - 0.35} height={Y(c, shipBase + 0.6)} fill={`url(#${p}-hex)`} />
        {Array.from({ length: 18 }, (_, i) => shipBase + 1.83 * (i + 1)).map((h) => (
          <Seam key={h} c={c} h={h} d={D} o="rgba(0,0,0,0.12)" />
        ))}
      </g>
      <path d={ogivePathD(c, noseBase, R, noseL, 0, 0.6)} fill="none" stroke={EDGE} strokeWidth={0.6} vectorEffect="non-scaling-stroke" />
      {/* Aft flaps */}
      <Fin c={c} m="tile" pts={[[-R, 72.4], [-R - 2.2, 73.0], [-R - 2.2, 80.4], [-R, 84.6]]} />
      <Fin c={c} m="tile" pts={[[R, 72.4], [R + 2.2, 73.0], [R + 2.2, 80.4], [R, 84.6]]} />
      {/* Forward flaps follow the ogive */}
      <Fin c={c} m="tile" pts={[[-rAt(107), 107], [-rAt(107) - 1.6, 108.2], [-rAt(113) - 1.4, 113.4], [-rAt(115.5), 115.5]]} />
      <Fin c={c} m="tile" pts={[[rAt(107), 107], [rAt(107) + 1.6, 108.2], [rAt(113) + 1.4, 113.4], [rAt(115.5), 115.5]]} />
    </g>
  );
}


function VulcanVC6({ p }: { p: string }) {
  const c: Ctx = { p, H: 61.6 };
  const D = 5.4;
  const R = D / 2;
  const sd = 1.6; // GEM 63XL diameter
  const gem = (x: number, k: string) => (
    <g key={k}>
      <Bell c={c} x={x} hTop={1.2} hBot={0} dt={0.5} de={1.05} m="steelDark" />
      <Cyl c={c} h0={1.0} h1={20.4} d={sd} m="white" x={x} />
      {[6.5, 13.5].map((h) => (
        <Seam key={h} c={c} h={h} d={sd} x={x} />
      ))}
      <Band c={c} h0={18.9} h1={19.5} x0={x - sd / 2} x1={x + sd / 2} m="black" />
      <Frustum c={c} h0={20.4} d0={sd} h1={22.5} d1={0.18} m="white" x={x} />
    </g>
  );
  return (
    <g>
      {/* Outboard solid boosters behind the core */}
      {gem(-(R + 0.82), "lo")}
      {gem(R + 0.82, "ro")}
      {/* BE-4 engines */}
      <Bell c={c} x={-1.25} hTop={3.0} hBot={0} dt={0.8} de={1.9} />
      <Bell c={c} x={1.25} hTop={3.0} hBot={0} dt={0.8} de={1.9} />
      {/* Booster (core) stage */}
      <Cyl c={c} h0={2.6} h1={34.0} d={D} m="orange" />
      <Corrugation c={c} h0={2.6} h1={6.0} d={D} pitch={0.6} o="rgba(40,15,0,0.28)" />
      <Corrugation c={c} h0={18.8} h1={21.2} d={D} pitch={0.6} o="rgba(40,15,0,0.28)" />
      {[6.0, 18.8, 21.2, 32.2].map((h) => (
        <Seam key={h} c={c} h={h} d={D} o="rgba(40,15,0,0.45)" />
      ))}
      {/* Interstage */}
      <Cyl c={c} h0={34.0} h1={36.6} d={D} m="white" />
      <Corrugation c={c} h0={34.0} h1={36.6} d={D} pitch={0.6} />
      {/* Centaur V upper stage */}
      <Cyl c={c} h0={36.6} h1={45.4} d={D} m="silver" />
      {[39.4, 42.6].map((h) => (
        <Seam key={h} c={c} h={h} d={D} />
      ))}
      {/* Payload fairing */}
      <Cyl c={c} h0={45.4} h1={54.4} d={D} m="white" />
      <Ogive c={c} h0={54.4} r0={R} L={7.2} m="white" blunt={0.3} />
      <line x1={0} y1={Y(c, 45.4)} x2={0} y2={Y(c, 61.3)} stroke={SEAM} strokeWidth={0.7} vectorEffect="non-scaling-stroke" />
      {/* Front pair of solid boosters */}
      {gem(-1.45, "lf")}
      {gem(1.45, "rf")}
    </g>
  );
}

function NewGlenn({ p }: { p: string }) {
  const c: Ctx = { p, H: 98 };
  const D = 7;
  const R = D / 2;
  return (
    <g>
      {/* BE-4 engines (front row of seven) */}
      {[-2.6, -0.87, 0.87, 2.6].map((x) => (
        <Bell key={x} c={c} x={x} hTop={3.2} hBot={0} dt={0.75} de={1.7} />
      ))}
      {/* Aft strakes */}
      <Fin c={c} m="white" pts={[[-R, 6], [-R - 0.9, 7.2], [-R - 0.9, 20], [-R, 24]]} />
      <Fin c={c} m="white" pts={[[R, 6], [R + 0.9, 7.2], [R + 0.9, 20], [R, 24]]} />
      {/* First stage */}
      <Cyl c={c} h0={2.8} h1={57.5} d={D} m="white" />
      <Band c={c} h0={2.8} h1={4.2} x0={-R} x1={R} m="steelDark" />
      {[12, 24, 36, 48].map((h) => (
        <Seam key={h} c={c} h={h} d={D} />
      ))}
      {/* Folded landing legs */}
      <Rect0 c={c} h0={2.0} h1={10.5} x0={-R - 0.25} x1={-R + 0.25} m="carbon" />
      <Rect0 c={c} h0={2.0} h1={10.5} x0={R - 0.25} x1={R + 0.25} m="carbon" />
      <Rect0 c={c} h0={2.0} h1={10.5} x0={-0.45} x1={0.45} m="carbon" />
      {/* Forward fins */}
      <Fin c={c} m="steelDark" pts={[[-R, 52.4], [-R - 1.65, 53.4], [-R - 1.65, 56.2], [-R, 57.1]]} />
      <Fin c={c} m="steelDark" pts={[[R, 52.4], [R + 1.65, 53.4], [R + 1.65, 56.2], [R, 57.1]]} />
      {/* Second stage */}
      <Band c={c} h0={57.5} h1={58.3} x0={-R} x1={R} m="steelDark" />
      <Cyl c={c} h0={58.3} h1={76.0} d={D} m="white" />
      {[64, 70.5].map((h) => (
        <Seam key={h} c={c} h={h} d={D} />
      ))}
      {/* Payload fairing (7 m) */}
      <Cyl c={c} h0={76.0} h1={86.5} d={D} m="white" />
      <Ogive c={c} h0={86.5} r0={R} L={11.5} m="white" blunt={0.4} />
      <line x1={0} y1={Y(c, 76)} x2={0} y2={Y(c, 97.6)} stroke={SEAM} strokeWidth={0.7} vectorEffect="non-scaling-stroke" />
    </g>
  );
}

function StarshipHLS({ p }: { p: string }) {
  const c: Ctx = { p, H: 123 };
  const D = 9;
  const R = D / 2;
  const noseL = 19;
  const shipBase = 71;
  const noseBase = 104;
  const rAt = (h: number) => (h <= noseBase ? R : ogiveR(R, noseL, h - noseBase));
  return (
    <g>
      {/* Super Heavy booster (as on the standard stack) */}
      {[-3.75, -2.5, -1.25, 0, 1.25, 2.5, 3.75].map((x) => (
        <Bell key={x} c={c} x={x} hTop={2.6} hBot={0} dt={0.55} de={1.28} />
      ))}
      <Cyl c={c} h0={2.4} h1={7.0} d={D} m="steelDark" />
      <Cyl c={c} h0={7.0} h1={69.0} d={D} m="steel" />
      {Array.from({ length: 34 }, (_, i) => 7.0 + i * 1.83).map((h) => (
        <Seam key={h} c={c} h={h} d={D} o="rgba(0,0,0,0.13)" />
      ))}
      <Rect0 c={c} h0={7.5} h1={66.5} x0={2.3} x1={2.75} m="steelDark" />
      <GridFin c={c} x0={-R - 2.9} x1={-R} h0={63.6} h1={67.4} cells={6} />
      <GridFin c={c} x0={R} x1={R + 2.9} h0={63.6} h1={67.4} cells={6} />
      <Cyl c={c} h0={69.0} h1={71.0} d={D} m="steel" />
      {Array.from({ length: 15 }, (_, i) => -R + 0.45 + i * 0.58).map((x) => (
        <rect key={x} x={x} y={Y(c, 70.75)} width={0.26} height={1.5} fill="#0b0c0d" />
      ))}
      {/* Ship HLS: steel aft section, white crew/cargo section, no flaps or heat shield */}
      <Cyl c={c} h0={shipBase} h1={86} d={D} m="steel" />
      {Array.from({ length: 8 }, (_, i) => shipBase + 1.83 * (i + 1)).map((h) => (
        <Seam key={h} c={c} h={h} d={D} o="rgba(0,0,0,0.12)" />
      ))}
      <Cyl c={c} h0={86} h1={noseBase} d={D} m="white" />
      <Ogive c={c} h0={noseBase} r0={R} L={noseL} m="white" blunt={0.6} />
      {/* Body-mounted solar array band */}
      <Band c={c} h0={91.5} h1={95.5} x0={-R} x1={R} m="carbon" />
      <Corrugation c={c} h0={91.5} h1={95.5} d={D} pitch={0.55} o="rgba(120,140,170,0.35)" />
      {/* Landing thrusters ring */}
      <Band c={c} h0={99.8} h1={101.8} x0={-R} x1={R} m="silver" />
      {[-2.6, -0.85, 0.85, 2.6].map((x) => (
        <rect key={x} x={x - 0.36} y={Y(c, 101.5)} width={0.72} height={1.4} fill="#141517" />
      ))}
      <Fin c={c} m="steelDark" pts={[[-R, 100.1], [-R - 0.55, 100.3], [-R - 0.55, 101.3], [-R, 101.5]]} />
      <Fin c={c} m="steelDark" pts={[[R, 100.1], [R + 0.55, 100.3], [R + 0.55, 101.3], [R, 101.5]]} />
      {/* Crew cabin windows */}
      {[-1.5, -0.75, 0, 0.75, 1.5].map((x) => (
        <rect key={x} x={x - 0.2} y={Y(c, 110.6)} width={0.4} height={0.45} fill="#1b2430" stroke="#0b0c0d" strokeWidth={0.5} vectorEffect="non-scaling-stroke" />
      ))}
      {/* Airlock / elevator door */}
      <rect x={-rAt(96.5) + 0.6} y={Y(c, 90.5)} width={1.6} height={3.2} fill="none" stroke="rgba(0,0,0,0.35)" strokeWidth={0.6} vectorEffect="non-scaling-stroke" />
    </g>
  );
}


/** Generic two-stage launcher used for the user-defined vehicle (75 m × 5.5 m). */
function CustomVehicle({ p }: { p: string }) {
  const c: Ctx = { p, H: 75 };
  const D = 5.5;
  const R = D / 2;
  return (
    <g>
      {[-1.65, 0, 1.65].map((x) => (
        <Bell key={x} c={c} x={x} hTop={3.2} hBot={0} dt={0.6} de={1.45} />
      ))}
      <Cyl c={c} h0={2.9} h1={4.4} d={D} m="steelDark" />
      {/* First stage */}
      <Cyl c={c} h0={4.4} h1={47.0} d={D} m="white" />
      <Band c={c} h0={4.4} h1={12.0} x0={-R} x1={0} m="black" />
      <Corrugation c={c} h0={4.4} h1={12.0} d={D} pitch={0.55} />
      <Corrugation c={c} h0={27.2} h1={30.4} d={D} pitch={0.55} />
      {[12.0, 20.0, 27.2, 30.4, 38.5, 44.6].map((h) => (
        <Seam key={h} c={c} h={h} d={D} />
      ))}
      {/* Interstage and second stage */}
      <Cyl c={c} h0={47.0} h1={51.2} d={D} m="carbon" />
      <Cyl c={c} h0={51.2} h1={60.0} d={D} m="silver" />
      {[54.2, 57.2].map((h) => (
        <Seam key={h} c={c} h={h} d={D} />
      ))}
      {/* Payload fairing */}
      <Cyl c={c} h0={60.0} h1={66.4} d={D} m="white" />
      <Ogive c={c} h0={66.4} r0={R} L={8.6} m="white" blunt={0.3} />
      <line x1={0} y1={Y(c, 60)} x2={0} y2={Y(c, 74.7)} stroke={SEAM} strokeWidth={0.7} vectorEffect="non-scaling-stroke" />
    </g>
  );
}

/* ------------------------------------------------------------------------------------ */
/* Public components                                                                    */
/* ------------------------------------------------------------------------------------ */

/** The vehicle as a <g> in metres. Caller must render <RocketDefs p={p}/> in the same <svg>. */
export function RocketGraphic({ id, p }: { id: RocketId; p: string }) {
  switch (id) {
    case "mercury-redstone":
      return <MercuryRedstone p={p} />;
    case "saturn-v":
      return <SaturnV p={p} />;
    case "sls-block-1":
      return <SLS p={p} />;
    case "falcon-9":
      return <Falcon9 p={p} />;
    case "starship":
      return <Starship p={p} />;
    case "falcon-9-clps":
      return <Falcon9 p={p} />;
    case "vulcan-vc6":
      return <VulcanVC6 p={p} />;
    case "new-glenn":
      return <NewGlenn p={p} />;
    case "starship-hls":
      return <StarshipHLS p={p} />;
    case "custom-vehicle":
      return <CustomVehicle p={p} />;
  }
}

/** Hook returning a CSS-safe, per-instance id prefix for gradients and clip paths. */
export function useSvgPrefix(tag = "rk") {
  return `${tag}${safeId(useId())}`;
}

interface RocketIllustrationProps {
  id: RocketId;
  className?: string;
  style?: CSSProperties;
  /** Extra margin around the vehicle, metres. */
  padM?: number;
  /** Extra vertical room (metres) so several vehicles can share a common height. */
  frameHeightM?: number;
  title?: string;
}

/** Standalone transparent SVG of one vehicle, bottom-aligned. */
export function RocketIllustration({ id, className, style, padM, frameHeightM, title }: RocketIllustrationProps) {
  const p = useSvgPrefix();
  const ext = ROCKET_EXTENT[id];
  const pad = padM ?? ext.heightM * 0.01;
  const frameH = Math.max(frameHeightM ?? ext.heightM, ext.heightM);
  const vb = `${-ext.halfWidthM - pad} ${ext.heightM - frameH - pad} ${2 * (ext.halfWidthM + pad)} ${frameH + 2 * pad}`;
  return (
    <svg
      viewBox={vb}
      className={className}
      style={style}
      preserveAspectRatio="xMidYMax meet"
      role="img"
      aria-label={title ?? id}
      xmlns="http://www.w3.org/2000/svg"
    >
      <RocketDefs p={p} />
      <RocketGraphic id={id} p={p} />
    </svg>
  );
}
