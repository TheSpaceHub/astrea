"use client";
/**
 * Side elevation of a launch complex at true scale (metres), with the selected vehicle
 * on the mount. Pure SVG: works offline, no external images.
 *
 * Coordinate system: x in metres (vehicle centreline at x = 100), y in metres downwards,
 * natural ground at y = GROUND, launch-mount deck at y = DECK.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { RocketId } from "@/data/rocketsData";
import { ROCKET_EXTENT, RocketDefs, RocketGraphic, useSvgPrefix } from "./RocketIllustrations";

const CX = 100;
const GROUND = 236;
const HARDSTAND = 228; // top of the pad berm

interface Arm {
  /** Height above the vehicle base, m. */
  h: number;
  /** Vehicle radius the arm reaches at that height, m. */
  r: number;
  kind?: "umbilical" | "crew" | "chopstick";
}

interface PadConfig {
  /** Height of the launch mount above the hardstand, m. */
  mountH: number;
  towerH: number;
  towerW: number;
  arms: Arm[];
}

const PADS: Record<RocketId, PadConfig> = {
  "mercury-redstone": {
    mountH: 2.6,
    towerH: 31,
    towerW: 5,
    arms: [
      { h: 9, r: 0.89 },
      { h: 20.2, r: 0.75, kind: "crew" },
    ],
  },
  "saturn-v": {
    mountH: 7.5,
    towerH: 122,
    towerW: 12,
    arms: [
      { h: 20, r: 5 },
      { h: 44, r: 5 },
      { h: 62, r: 5 },
      { h: 78, r: 3.3 },
      { h: 86, r: 3.3 },
      { h: 99.4, r: 1.95, kind: "crew" },
    ],
  },
  "sls-block-1": {
    mountH: 7.5,
    towerH: 108,
    towerW: 12,
    arms: [
      { h: 58, r: 4.2 },
      { h: 71, r: 3.0 },
      { h: 84.6, r: 2.3, kind: "crew" },
    ],
  },
  "falcon-9": {
    mountH: 4.5,
    towerH: 81,
    towerW: 10,
    arms: [
      { h: 50, r: 1.85 },
      { h: 60, r: 2.6 },
    ],
  },
  "falcon-9-clps": {
    mountH: 4.5,
    towerH: 81,
    towerW: 10,
    arms: [
      { h: 50, r: 1.85 },
      { h: 60, r: 2.6 },
    ],
  },
  "vulcan-vc6": {
    mountH: 7,
    towerH: 54,
    towerW: 9,
    arms: [
      { h: 30, r: 2.7 },
      { h: 41, r: 2.7 },
    ],
  },
  "new-glenn": {
    mountH: 8,
    towerH: 92,
    towerW: 11,
    arms: [
      { h: 55, r: 3.5 },
      { h: 70, r: 3.5 },
    ],
  },
  "starship-hls": {
    mountH: 9,
    towerH: 146,
    towerW: 11,
    arms: [
      { h: 66, r: 4.5, kind: "chopstick" },
      { h: 95, r: 4.5 },
    ],
  },
  "custom-vehicle": {
    mountH: 6,
    towerH: 80,
    towerW: 10,
    arms: [
      { h: 40, r: 2.75 },
      { h: 56, r: 2.75 },
    ],
  },
  starship: {
    mountH: 9,
    towerH: 146,
    towerW: 11,
    arms: [
      { h: 66, r: 4.5, kind: "chopstick" },
      { h: 95, r: 4.5 },
    ],
  },
};

/** Deterministic pseudo-random sequence so the star field is identical on every render. */
function rand(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/** Stars in normalised view coordinates (0..1), so the field looks the same at any zoom. */
const STARS = (() => {
  const r = rand(42);
  return Array.from({ length: 110 }, () => ({ u: r(), v: r() * 0.62, rr: 0.4 + r() * 0.7, o: 0.2 + r() * 0.55 }));
})();

/** Track the rendered aspect ratio so the camera fills the column without cropping the vehicle. */
function useAspect(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [aspect, setAspect] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect;
      if (width > 0 && height > 0) setAspect(width / height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, aspect] as const;
}

const STEEL = "#4d535b";
const STEEL_DARK = "#30353b";
const HAIR = { strokeWidth: 0.6, vectorEffect: "non-scaling-stroke" as const };

/** Lattice tower: corner columns, floors every `bay` metres and X bracing. */
function Tower({ x0, w, h, deck, bay = 6 }: { x0: number; w: number; h: number; deck: number; bay?: number }) {
  const DECK = deck;
  const top = DECK - h;
  const els: ReactNode[] = [];
  const n = Math.max(1, Math.round(h / bay));
  const bh = h / n;
  for (let i = 0; i < n; i++) {
    const y0 = DECK - i * bh;
    const y1 = y0 - bh;
    els.push(
      <g key={i}>
        <line x1={x0} y1={y0} x2={x0 + w} y2={y1} stroke={STEEL} strokeWidth={0.22} />
        <line x1={x0 + w} y1={y0} x2={x0} y2={y1} stroke={STEEL} strokeWidth={0.22} />
        <line x1={x0 - 0.4} y1={y1} x2={x0 + w + 0.4} y2={y1} stroke="#5c636b" strokeWidth={0.45} />
      </g>,
    );
  }
  return (
    <g>
      {/* Elevator / stair core seen through the lattice */}
      <rect x={x0 + w * 0.3} y={top} width={w * 0.4} height={h} fill="#14171b" />
      {els}
      <rect x={x0 - 0.45} y={top} width={0.9} height={h} fill={STEEL} />
      <rect x={x0 + w - 0.45} y={top} width={0.9} height={h} fill={STEEL} />
      <rect x={x0 - 0.8} y={top - 1.2} width={w + 1.6} height={1.2} fill="#5c636b" />
    </g>
  );
}

/** Truss arm from the tower face to the vehicle skin. */
function ServiceArm({ xTower, xVehicle, y, kind = "umbilical" }: { xTower: number; xVehicle: number; y: number; kind?: Arm["kind"] }) {
  const depth = kind === "chopstick" ? 3.2 : kind === "crew" ? 2.6 : 1.8;
  const y0 = y - depth;
  const len = xTower - xVehicle;
  const panels = Math.max(2, Math.round(len / 2.2));
  const diag: ReactNode[] = [];
  for (let i = 0; i < panels; i++) {
    const a = xVehicle + (len * i) / panels;
    const b = xVehicle + (len * (i + 1)) / panels;
    diag.push(<line key={i} x1={a} y1={i % 2 ? y : y0} x2={b} y2={i % 2 ? y0 : y} stroke={STEEL} strokeWidth={0.18} />);
  }
  return (
    <g>
      <line x1={xVehicle} y1={y0} x2={xTower} y2={y0} stroke="#5c636b" strokeWidth={0.32} />
      <line x1={xVehicle} y1={y} x2={xTower} y2={y} stroke="#5c636b" strokeWidth={0.32} />
      {diag}
      {kind === "crew" && (
        <g>
          {/* White room at the hatch */}
          <rect x={xVehicle} y={y0 - 0.6} width={Math.min(4, len * 0.35)} height={depth + 0.6} fill="#c9ced4" stroke="#22262b" {...HAIR} />
          <rect x={xVehicle + 0.5} y={y0 - 0.1} width={Math.min(2.4, len * 0.2)} height={0.6} fill="#2a3038" />
        </g>
      )}
      {kind === "umbilical" && (
        // Propellant / electrical lines drooping to the vehicle
        <path
          d={`M${xTower} ${y + 0.3} Q${(xTower + xVehicle) / 2} ${y + 2.4} ${xVehicle + 0.2} ${y + 0.6}`}
          fill="none"
          stroke="#1c1f23"
          strokeWidth={0.32}
        />
      )}
    </g>
  );
}

function FloodlightPole({ x, h }: { x: number; h: number }) {
  return (
    <g>
      <rect x={x - 0.25} y={HARDSTAND - h} width={0.5} height={h} fill={STEEL_DARK} />
      <rect x={x - 1.4} y={HARDSTAND - h - 1.1} width={2.8} height={1.1} fill="#262a2f" />
      {[-1, 0, 1].map((i) => (
        <rect key={i} x={x + i * 0.85 - 0.3} y={HARDSTAND - h - 0.85} width={0.6} height={0.45} fill="#e9e4d4" opacity={0.85} />
      ))}
    </g>
  );
}

export interface LaunchpadSceneProps {
  rocketId: RocketId;
  className?: string;
  style?: CSSProperties;
  /** Language of the overlay text and number format. Default "es". */
  lang?: "es" | "en";
  /** "site": whole complex incl. tower top. "vehicle": close-up on the vehicle on the pad. */
  framing?: "site" | "vehicle";
}

export function LaunchpadScene({ rocketId, className, style, lang = "es", framing = "site" }: LaunchpadSceneProps) {
  const p = useSvgPrefix("pad");
  const [wrapRef, aspect] = useAspect(0.75);
  const DECK = HARDSTAND - PADS[rocketId].mountH;
  const ext = ROCKET_EXTENT[rocketId];
  const pad = PADS[rocketId];
  const H = ext.heightM;
  const bodyR = ext.bodyDiameterM / 2;
  const towerX0 = CX + Math.max(ext.halfWidthM, bodyR + 3) + 4;
  const mountW = Math.max(ext.halfWidthM * 2 + 2, ext.bodyDiameterM + 3);
  const mastTop = DECK - pad.towerH - Math.max(8, pad.towerH * 0.12);
  const trenchW = Math.max(ext.halfWidthM * 1.6, 4.5);

  // Camera: frame the taller of vehicle and tower with headroom, keep the ground strip.
  const close = framing === "vehicle";
  const contentTop = close ? DECK - H : Math.min(DECK - H, mastTop);
  const vbH = close ? Math.max(30, (HARDSTAND + 3 - contentTop) * 1.1) : Math.max(70, (GROUND - contentTop) * 1.28 + 12);
  const vbW = vbH * aspect;
  const vbY = close ? HARDSTAND + 3 - vbH : GROUND + 12 - vbH;
  const leftEdge = CX - ext.halfWidthM;
  const rightEdge = towerX0 + pad.towerW;
  const vbX = close
    ? CX - vbW * 0.42
    : (leftEdge + rightEdge) / 2 - vbW / 2 - vbW * 0.04;
  const VB = { x: vbX, y: vbY, w: vbW, h: vbH };
  const k = vbH / 252; // overlay scale relative to the reference framing
  const major = vbH > 170 ? 50 : vbH > 90 ? 25 : 10;
  const minor = major / 5;
  const rulerX = vbX + Math.max(vbW * 0.05, 4 * k);
    const ticks = Array.from({ length: Math.floor(Math.max(0, DECK - vbY - 14 * k) / minor) + 1 }, (_, i) => i * minor);

  return (
    <div ref={wrapRef} className={className} style={{ overflow: "hidden", ...style }}>
    <svg
      style={{ width: "100%", height: "100%", display: "block" }}
      viewBox={`${VB.x} ${VB.y} ${VB.w} ${VB.h}`}
      preserveAspectRatio="xMidYMax slice"
      role="img"
      aria-label={lang === "en" ? "Launch pad side elevation" : "Vista lateral de la plataforma de lanzamiento"}
      xmlns="http://www.w3.org/2000/svg"
    >
      <RocketDefs p={p} />
      <defs>
        <linearGradient id={`${p}-sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#06080c" />
          <stop offset="0.45" stopColor="#0c121b" />
          <stop offset="0.78" stopColor="#1a222d" />
          <stop offset="0.93" stopColor="#2f3640" />
          <stop offset="1" stopColor="#3d4148" />
        </linearGradient>
        <linearGradient id={`${p}-ground`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1b1e22" />
          <stop offset="1" stopColor="#0b0c0e" />
        </linearGradient>
        <linearGradient id={`${p}-concrete`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#6a6e73" />
          <stop offset="0.2" stopColor="#4d5156" />
          <stop offset="1" stopColor="#2c2f33" />
        </linearGradient>
        <linearGradient id={`${p}-berm`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3a3d41" />
          <stop offset="1" stopColor="#1e2023" />
        </linearGradient>
        <radialGradient id={`${p}-ao`} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#000" stopOpacity="0.55" />
          <stop offset="1" stopColor="#000" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Sky and stars */}
      <rect x={VB.x} y={VB.y} width={VB.w} height={GROUND - VB.y} fill={`url(#${p}-sky)`} />
      {STARS.map((s, i) => (
        <circle key={i} cx={VB.x + s.u * VB.w} cy={VB.y + s.v * VB.h} r={s.rr * 0.22 * k} fill="#dfe6ef" opacity={s.o} />
      ))}

      {/* Distant coastline: scrub line, an assembly building and a water tower (view-relative) */}
      <path
        d={`M${VB.x} ${GROUND - 2.2 * k} ${Array.from({ length: 60 }, (_, i) => {
          const x = VB.x + (i * VB.w) / 59;
          return `L${x.toFixed(2)} ${(GROUND - (2.2 + Math.abs(Math.sin(i * 1.7)) * 1.6) * k).toFixed(2)}`;
        }).join(" ")} L${VB.x + VB.w} ${GROUND} L${VB.x} ${GROUND} Z`}
        fill="#0e1115"
      />
      <g transform={`translate(${VB.x + VB.w * 0.12} ${GROUND}) scale(${k})`}>
        <rect x={0} y={-20} width={14} height={18} fill="#13171c" />
        <rect x={0} y={-20} width={14} height={0.6} fill="#1d2228" />
      </g>
      <g transform={`translate(${VB.x + VB.w * 0.86} ${GROUND}) scale(${k})`} fill="#12161b">
        <ellipse cx={0} cy={-22} rx={3.6} ry={2.8} />
        <rect x={-0.4} y={-20} width={0.8} height={18} />
        <line x1={-3} y1={-2} x2={-0.8} y2={-20} stroke="#12161b" strokeWidth={0.35} />
        <line x1={3} y1={-2} x2={0.8} y2={-20} stroke="#12161b" strokeWidth={0.35} />
      </g>

      {/* Ground */}
      <rect x={VB.x} y={GROUND} width={VB.w} height={Math.max(0, VB.y + VB.h - GROUND + 1)} fill={`url(#${p}-ground)`} />
      <line x1={VB.x} y1={GROUND} x2={VB.x + VB.w} y2={GROUND} stroke="#2a2e33" {...HAIR} />

      {/* Lightning-protection catenary from the tower mast */}
      <g stroke="#6d747c" strokeOpacity={0.16} fill="none" {...HAIR}>
        <path d={`M${towerX0 + pad.towerW / 2} ${mastTop} Q${(towerX0 + VB.x) / 2} ${mastTop + 50} ${VB.x + 4} ${GROUND - 4}`} />
        <path d={`M${towerX0 + pad.towerW / 2} ${mastTop} Q${(towerX0 + VB.x + VB.w) / 2 + 8} ${mastTop + 45} ${VB.x + VB.w - 2} ${GROUND - 4}`} />
      </g>

      {/* Pad berm and hardstand */}
      <polygon
        points={`${CX - 78},${GROUND} ${CX - 60},${HARDSTAND} ${CX + 72},${HARDSTAND} ${CX + 90},${GROUND}`}
        fill={`url(#${p}-berm)`}
      />
      <rect x={CX - 60} y={HARDSTAND - 0.8} width={132} height={1.6} fill={`url(#${p}-concrete)`} />

      {/* Flame trench and deflector */}
      <rect x={CX - trenchW / 2} y={HARDSTAND - 0.8} width={trenchW} height={GROUND - HARDSTAND + 0.8} fill="#050506" />
      <polygon
        points={`${CX - trenchW / 2 + 0.6},${GROUND} ${CX},${HARDSTAND + 2} ${CX + trenchW / 2 - 0.6},${GROUND}`}
        fill="#24272b"
        stroke="#3a3e43"
        {...HAIR}
      />

      {/* Launch mount: deck with exhaust opening, on two pedestals */}
      <rect x={CX - mountW / 2 - 2} y={DECK} width={3.2} height={HARDSTAND - DECK} fill="#3c4046" />
      <rect x={CX + mountW / 2 - 1.2} y={DECK} width={3.2} height={HARDSTAND - DECK} fill="#3c4046" />
      <rect x={CX - mountW / 2 - 2.6} y={DECK} width={mountW + 5.2} height={2.2} fill={`url(#${p}-concrete)`} stroke="#1c1f22" {...HAIR} />
      <rect x={CX - ext.bodyDiameterM / 2} y={DECK + 0.4} width={ext.bodyDiameterM} height={1.6} fill="#08090a" />

      {/* Tower, mast and service arms (behind the vehicle) */}
      <Tower x0={towerX0} w={pad.towerW} h={pad.towerH} deck={DECK} bay={pad.towerH < 40 ? 3.1 : 6} />
      <rect x={towerX0 + pad.towerW / 2 - 0.35} y={mastTop} width={0.7} height={DECK - pad.towerH - mastTop} fill={STEEL} />

      {/* Ambient occlusion where the vehicle meets the mount */}
      <ellipse cx={CX} cy={DECK} rx={ext.halfWidthM + 3} ry={1.4} fill={`url(#${p}-ao)`} />

      {/* Vehicle */}
      <g transform={`translate(${CX} ${DECK - H})`}>
        <RocketGraphic id={rocketId} p={p} />
      </g>

      {/* Arms are drawn after the vehicle so the white room meets the hatch */}
      {pad.arms
        .filter((a) => a.h < pad.towerH - 1)
        .map((a, i) => (
          <ServiceArm key={i} xTower={towerX0} xVehicle={CX + a.r} y={DECK - a.h} kind={a.kind} />
        ))}

      {/* Floodlights */}
      <FloodlightPole x={CX - 54} h={24} />
      <FloodlightPole x={CX + 66} h={24} />

      {/* Engineering overlay: height ruler (true metres above the deck) and vehicle height */}
      <g
        fontFamily='"Helvetica Neue", Helvetica, Arial, sans-serif'
        fontSize={3.1 * k}
        fill="#8A94A6"
        letterSpacing="0.04em"
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        <line x1={rulerX} y1={DECK} x2={rulerX} y2={DECK - ticks[ticks.length - 1]} stroke="#2A303C" {...HAIR} />
        {ticks.map((m) => {
          const isMajor = Math.abs(m / major - Math.round(m / major)) < 1e-6;
          return (
            <g key={m}>
              <line
                x1={rulerX}
                y1={DECK - m}
                x2={rulerX + (isMajor ? 3.5 : 2) * k}
                y2={DECK - m}
                stroke={isMajor ? "#8A94A6" : "#3a4250"}
                {...HAIR}
              />
              {isMajor && (
                <text x={rulerX + 4.5 * k} y={DECK - m + 1.1 * k}>
                  {m} m
                </text>
              )}
            </g>
          );
        })}
        <line
          x1={rulerX + 16 * k}
          y1={DECK - H}
          x2={CX - ext.halfWidthM - 1.5 * k}
          y2={DECK - H}
          stroke="#3B82F6"
          strokeOpacity={0.75}
          strokeDasharray="3 3"
          {...HAIR}
        />
        <text x={CX - ext.halfWidthM - 2 * k} y={DECK - H - 1.4 * k} fill="#F0F4F8" textAnchor="end">
          H {lang === "en" ? H.toFixed(1) : H.toFixed(1).replace(".", ",")} m
        </text>
      </g>
    </svg>
    </div>
  );
}
