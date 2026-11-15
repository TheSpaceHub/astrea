"use client";
/**
 * Lunar South Pole mission setup. Owner: W1.
 *
 * The launch vehicle is fixed to SLS Block 1 (read-only). Block 03 holds the landing
 * parameters the user tunes: battery, maximum slope, landing precision, comms outage and
 * roughness (lib/mission.ts). They are also the gates of the landing risk score.
 * The surface stay is the home "Lunar Stay" dates.
 *
 * <VehicleSelectorModal> is a full-screen selector. Without props it follows the app state
 * (vehicleModalOpen / launchVehicle), as mounted in the root layout; props override it.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import type { RocketId } from "@/data/rocketsData";
import { architectureById, lunarMargin } from "@/data/lunarArchitectures";
import { VEHICLES, fmt, twr, vehicleById, type Vehicle } from "@/data/vehicles";
import { useAppState, type LaunchVehicleConfig } from "@/lib/app-state";
import {
  MISSION_DEFAULT, MISSION_LIMITS, STAY_LIMITS, TRANSFER_LABEL, sanitizeMission, stayDaysOf, timelineFromLaunch,
  type MissionParams,
} from "@/lib/mission";
import { LaunchCalendar } from "./LaunchCalendar";
import { LaunchpadScene } from "./LaunchpadScene";
import { ROCKET_EXTENT, RocketDefs, RocketGraphic, useSvgPrefix } from "./RocketIllustrations";
import s from "./VehicleSelectorModal.module.css";

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");

/** "Mar 04 2027 · 03:00:36Z" from an ISO UTC instant (seconds only when non-zero). */
const fmtStamp = (utc: string) => {
  const d = new Date(utc);
  const day = d.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric", timeZone: "UTC" }).replace(",", "");
  const hms = utc.slice(11, 19);
  return `${day} · ${hms.endsWith(":00") ? hms.slice(0, 5) : hms}Z`;
};

/** Launch time in UTC: hour and minute fields, arrow keys step, wraps at the ends. */
function TimeField({ value, onChange }: { value: string; onChange(v: string): void }) {
  const [hh, mm] = value.split(":").map((x) => parseInt(x, 10) || 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  const set = (h: number, m: number) => onChange(`${pad(((h % 24) + 24) % 24)}:${pad(((m % 60) + 60) % 60)}`);
  const part = (label: string, v: number, max: number, apply: (n: number) => void, stepBig: number) => (
    <input
      type="text"
      inputMode="numeric"
      maxLength={2}
      className={s.timePart}
      value={pad(v)}
      aria-label={`Launch ${label} (UTC)`}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        const n = parseInt(e.target.value.replace(/\D/g, ""), 10);
        if (Number.isFinite(n) && n >= 0 && n <= max) apply(n);
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          apply(v + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? stepBig : 1));
        }
      }}
    />
  );
  return (
    <label className={s.controlInput}>
      {part("hour", hh, 23, (n) => set(n, mm), 6)}
      <span className={s.timeColon}>:</span>
      {part("minute", mm, 59, (n) => set(hh, n), 15)}
      <span className={s.unit}>UTC</span>
    </label>
  );
}

/** More than one vehicle shows the carousel arrows; SLS-only hides them. */
const MULTI = VEHICLES.length > 1;

/* ------------------------------------------------------------------------------------ */
/* Slider + numeric input (landing parameters)                                          */
/* ------------------------------------------------------------------------------------ */

function NumberControl({
  label,
  unit,
  value,
  min,
  max,
  step,
  decimals = 0,
  onChange,
}: {
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  step: number;
  decimals?: number;
  onChange(v: number): void;
}) {
  const [text, setText] = useState(value.toFixed(decimals));
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setText(value.toFixed(decimals));
  }, [value, decimals]);
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));
  const commit = () => {
    editing.current = false;
    const v = parseFloat(text.replace(/,/g, ""));
    const next = Number.isFinite(v) ? clamp(v) : value;
    onChange(next);
    setText(next.toFixed(decimals));
  };
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      commit();
      (e.target as HTMLInputElement).blur();
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      editing.current = false;
      onChange(clamp(value + (e.shiftKey ? 10 : 1) * step * (e.key === "ArrowUp" ? 1 : -1)));
    }
  };
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <div className={s.control}>
      <div className={s.controlHead}>
        <span className={s.label}>{label}</span>
        <label className={s.controlInput}>
          <input
            type="text"
            inputMode="decimal"
            value={text}
            onChange={(e) => {
              editing.current = true;
              setText(e.target.value);
              const v = parseFloat(e.target.value.replace(/,/g, ""));
              if (Number.isFinite(v) && v >= min && v <= max) onChange(v);
            }}
            onBlur={commit}
            onKeyDown={onKey}
            aria-label={`${label} (${unit})`}
          />
          <span className={s.unit}>{unit}</span>
        </label>
      </div>
      <input
        className={s.slider}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => {
          editing.current = false;
          onChange(parseFloat(e.target.value));
        }}
        style={{ "--fill": `${fill}%` } as CSSProperties}
        aria-label={label}
      />
      <div className={s.scale}>
        {Array.from({ length: 11 }, (_, i) => (
          <span key={i} className={cx(s.scaleTick, i % 5 === 0 && s.scaleTickMajor)} style={{ left: `${i * 10}%` }} />
        ))}
        <span className={s.scaleLabel} style={{ left: 0 }}>
          {fmt(min)}
        </span>
        <span className={cx(s.scaleLabel, s.scaleLabelEnd)} style={{ left: "100%" }}>
          {fmt(max)}
        </span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------ */
/* Trajectory: low-poly rocket, smoke trail and three parameter nodes                   */
/* ------------------------------------------------------------------------------------ */

type Pt = [number, number];

/** Elevation of the mesh rocket at the end of the trajectory, degrees. */
const ROCKET_ELEVATION = 50;
/** Node positions as fractions of the travelled trail (0 = launch point, 1 = nozzle). */
const NODE_T = [0.22, 0.5, 0.8];
/** Progress along the trajectory for the first vehicle; the last one reaches 1. */
const PROGRESS_MIN = 0.48;
/** Motion: transition: all 0.45s cubic-bezier(0.22, 1, 0.36, 1). */
const MOTION_MS = 450;
const MOTION_EASE = cubicBezier(0.22, 1, 0.36, 1);

/** CSS-equivalent cubic-bezier timing function. */
function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sx = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sy = (t: number) => ((ay * t + by) * t + cy) * t;
  const dsx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = sx(t) - x;
      const d = dsx(t);
      if (Math.abs(err) < 1e-5 || Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    return sy(Math.min(1, Math.max(0, t)));
  };
}

/** Animate a number towards `target` with the motion curve; jumps when `instant`. */
function useTween(target: number, instant: boolean) {
  const [value, setValue] = useState(target);
  const fromRef = useRef(target);
  const valueRef = useRef(target);
  useEffect(() => {
    if (instant) {
      valueRef.current = target;
      setValue(target);
      return;
    }
    const from = valueRef.current;
    if (Math.abs(from - target) < 1e-6) return;
    fromRef.current = from;
    const start = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / MOTION_MS);
      const v = from + (target - from) * MOTION_EASE(k);
      valueRef.current = v;
      setValue(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, instant]);
  return value;
}

const lerpPt = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

function bezier(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]];
}

function bezierTangent(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt {
  const u = 1 - t;
  return [
    3 * u * u * (p1[0] - p0[0]) + 6 * u * t * (p2[0] - p1[0]) + 3 * t * t * (p3[0] - p2[0]),
    3 * u * u * (p1[1] - p0[1]) + 6 * u * t * (p2[1] - p1[1]) + 3 * t * t * (p3[1] - p2[1]),
  ];
}

/** The part of the curve from 0 to t, as a cubic path (de Casteljau split). */
function subCurve(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): string {
  const q1 = lerpPt(p0, p1, t);
  const m = lerpPt(p1, p2, t);
  const q2 = lerpPt(q1, m, t);
  const q3 = bezier(p0, p1, p2, p3, t);
  return `M${p0[0]},${p0[1]} C${q1[0]},${q1[1]} ${q2[0]},${q2[1]} ${q3[0]},${q3[1]}`;
}

/** Engineering leader: 45° segment from the node, then straight to the anchor. */
function leader(n: Pt, a: Pt): string {
  const dx = a[0] - n[0];
  const dy = a[1] - n[1];
  const m = Math.min(Math.abs(dx), Math.abs(dy));
  const k: Pt = [n[0] + Math.sign(dx) * m, n[1] + Math.sign(dy) * m];
  return `M${n[0]},${n[1]} L${k[0]},${k[1]} L${a[0]},${a[1]}`;
}

/** Static layout of the trajectory area: the full planned curve and the block boxes. */
interface Geometry {
  w: number;
  h: number;
  curve: [Pt, Pt, Pt, Pt];
  /** Top-left of each block, px, relative to the trajectory area. */
  boxes: Pt[];
  sizes: Pt[];
  rocketLength: number;
}

function useTrajectoryGeometry(container: RefObject<HTMLDivElement | null>, blocks: RefObject<(HTMLElement | null)[]>, deps: unknown[]) {
  const [geo, setGeo] = useState<Geometry | null>(null);
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) return;
      const els = blocks.current ?? [];
      const sizes: Pt[] = [0, 1, 2].map((i) => [els[i]?.offsetWidth ?? 0, els[i]?.offsetHeight ?? 0]);
      const ang = (ROCKET_ELEVATION * Math.PI) / 180;
      const dir: Pt = [Math.cos(ang), -Math.sin(ang)];
      // Size the rocket so block 03 always fits between its exhaust plume and the bottom
      // edge: rocket rise (L·sin θ) + plume (0.25 L) + block 03 + margins ≤ height.
      const b3h = sizes[2][1];
      const fitL = (0.965 * h - b3h - 24) / (Math.sin(ang) + 0.25);
      const L = Math.max(60, Math.min(0.3 * h, 0.27 * w, fitL));
      const p3y = Math.max(L * Math.sin(ang) + 0.035 * h, Math.min(0.27 * h, h - b3h - 16 - 0.25 * L));
      const p3: Pt = [0.72 * w, p3y];
      const p0: Pt = [0.02 * w, 0.985 * h];
      const p1: Pt = [0.26 * w, 0.9 * h];
      const k = 0.32 * Math.min(w, h);
      const p2: Pt = [p3[0] - dir[0] * k, p3[1] - dir[1] * k];
      // Blocks are laid out once against the full trajectory so they never move or
      // clip; only the rocket, the smoke and the nodes travel.
      const ref = NODE_T.map((t) => bezier(p0, p1, p2, p3, t));
      const clampBox = (x: number, y: number, bw: number, bh: number): Pt => [
        Math.min(Math.max(8, x), Math.max(8, w - bw - 8)),
        Math.min(Math.max(8, y), Math.max(8, h - bh - 8)),
      ];
      // 01 below-right of the low node, 02 above-left of the middle node, 03 below-right
      // of the high node (under the rocket): the blocks alternate around the trail.
      const boxes: Pt[] = [
        clampBox(ref[0][0] + 90, ref[0][1] - 20, sizes[0][0], sizes[0][1]),
        clampBox(ref[1][0] - 60 - sizes[1][0], ref[1][1] + 10 - sizes[1][1], sizes[1][0], sizes[1][1]),
        clampBox(ref[2][0] + 50, Math.max(ref[2][1] - 10, p3[1] + 0.25 * L + 8), sizes[2][0], sizes[2][1]),
      ];
      setGeo({ w, h, curve: [p0, p1, p2, p3], boxes, sizes, rocketLength: L });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    (blocks.current ?? []).forEach((b) => b && ro.observe(b));
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return geo;
}

function TrajectoryArt({ geo, progress, rocketId }: { geo: Geometry; progress: number; rocketId: RocketId }) {
  const { w, h, curve, boxes, sizes, rocketLength } = geo;
  const pid = useSvgPrefix("traj");
  const rocketH = ROCKET_EXTENT[rocketId].heightM;
  const [p0, p1, p2, p3] = curve;
  const tip = bezier(p0, p1, p2, p3, progress);
  const tan = bezierTangent(p0, p1, p2, p3, progress);
  const heading = (Math.atan2(tan[1], tan[0]) * 180) / Math.PI; // screen angle of travel
  const trail = subCurve(p0, p1, p2, p3, progress);
  const planned = `M${p0[0]},${p0[1]} C${p1[0]},${p1[1]} ${p2[0]},${p2[1]} ${p3[0]},${p3[1]}`;
  const nodes = NODE_T.map((f) => bezier(p0, p1, p2, p3, f * progress));

  // Obstacles for the leaders: the other blocks and the rocket body.
  const tanLen = Math.hypot(tan[0], tan[1]) || 1;
  const axis: Pt = [tan[0] / tanLen, tan[1] / tanLen];
  const rocketEnd: Pt = [tip[0] + axis[0] * rocketLength, tip[1] + axis[1] * rocketLength];
  const nearRocket = (p: Pt) => {
    const vx = rocketEnd[0] - tip[0];
    const vy = rocketEnd[1] - tip[1];
    const t = Math.max(0, Math.min(1, ((p[0] - tip[0]) * vx + (p[1] - tip[1]) * vy) / (vx * vx + vy * vy)));
    return Math.hypot(p[0] - (tip[0] + vx * t), p[1] - (tip[1] + vy * t)) < 0.2 * rocketLength + 6;
  };
  const inBox = (p: Pt, j: number) => {
    const [bx, by] = boxes[j];
    const [bw, bh] = sizes[j];
    return p[0] > bx - 4 && p[0] < bx + bw + 4 && p[1] > by - 4 && p[1] < by + bh + 4;
  };
  const hits = (pts: Pt[], own: number) => {
    let n = 0;
    for (let k = 0; k < pts.length - 1; k++) {
      const len = Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]);
      const steps = Math.max(1, Math.ceil(len / 4));
      for (let q = 1; q < steps; q++) {
        const p = lerpPt(pts[k], pts[k + 1], q / steps);
        if (nearRocket(p)) n++;
        for (let j = 0; j < boxes.length; j++) if (j !== own && inBox(p, j)) n++;
      }
    }
    return n;
  };

  // Each leader tries several 45° elbows and keeps the first one that crosses nothing.
  const anchors: Pt[] = nodes.map((n, i) => {
    const [bx, by] = boxes[i];
    const [bw, bh] = sizes[i];
    if (n[0] >= bx && n[0] <= bx + bw) return [n[0], n[1] < by ? by : by + bh];
    const x = n[0] < bx ? bx : bx + bw;
    const preferred = i === 1 ? -24 : 24;
    const offsets = [preferred, -preferred, preferred / 2, -preferred / 2, 0, preferred * 2, -preferred * 2, preferred * 3, -preferred * 3];
    let best: Pt = [x, Math.min(Math.max(n[1] + preferred, by + 14), by + bh - 14)];
    let bestHits = Infinity;
    for (const off of offsets) {
      const a: Pt = [x, Math.min(Math.max(n[1] + off, by + 14), by + bh - 14)];
      const dx = a[0] - n[0];
      const dy = a[1] - n[1];
      const m = Math.min(Math.abs(dx), Math.abs(dy));
      const elbow: Pt = [n[0] + Math.sign(dx) * m, n[1] + Math.sign(dy) * m];
      const hCount = hits([n, elbow, a], i);
      if (hCount < bestHits) {
        best = a;
        bestHits = hCount;
        if (hCount === 0) break;
      }
    }
    return best;
  });
  const font = '"Helvetica Neue", Helvetica, Arial, sans-serif';
  return (
    <svg className={s.trajArt} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="trail-grad" gradientUnits="userSpaceOnUse" x1={p0[0]} y1={p0[1]} x2={tip[0]} y2={tip[1]}>
          <stop offset="0" stopColor="#dfe6ee" stopOpacity="0" />
          <stop offset="0.3" stopColor="#dfe6ee" stopOpacity="0.45" />
          <stop offset="0.85" stopColor="#f4f7fa" stopOpacity="0.9" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="1" />
        </linearGradient>
        <filter id="trail-smoke" x="-20%" y="-20%" width="140%" height="140%">
          <feTurbulence type="fractalNoise" baseFrequency="0.018" numOctaves="3" seed="4" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="22" xChannelSelector="R" yChannelSelector="G" result="d" />
          <feGaussianBlur in="d" stdDeviation="7" />
        </filter>
        <filter id="trail-soft" x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation="2.4" />
        </filter>
        <filter id="node-halo" x="-100%" y="-100%" width="300%" height="300%">
          <feGaussianBlur stdDeviation="3" />
        </filter>
        <radialGradient id="plume" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.85" />
          <stop offset="0.45" stopColor="#dfe6ee" stopOpacity="0.25" />
          <stop offset="1" stopColor="#dfe6ee" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Planned trajectory ahead of the vehicle */}
      <path d={planned} fill="none" stroke="rgba(240,244,248,0.16)" strokeWidth={1} strokeDasharray="3 6" />

      {/* Smoke / exhaust trail behind the vehicle: billowing outer layer, soft body, bright core */}
      <path d={trail} fill="none" stroke="url(#trail-grad)" strokeWidth={46} strokeLinecap="round" opacity={0.2} filter="url(#trail-smoke)" />
      <path d={trail} fill="none" stroke="url(#trail-grad)" strokeWidth={14} strokeLinecap="round" opacity={0.32} filter="url(#trail-soft)" />
      <path d={trail} fill="none" stroke="url(#trail-grad)" strokeWidth={1.6} strokeLinecap="round" />

      {/* Leaders from nodes to blocks */}
      {nodes.map((n, i) => (
        <g key={`l${i}`}>
          <path d={leader(n, anchors[i])} fill="none" stroke="rgba(240,244,248,0.6)" strokeWidth={1} />
          <circle cx={anchors[i][0]} cy={anchors[i][1]} r={2} fill="#f0f4f8" />
        </g>
      ))}

      {/* Nodes on the trail */}
      {nodes.map((n, i) => (
        <g key={`n${i}`}>
          <circle cx={n[0]} cy={n[1]} r={9} fill="#ffffff" opacity={0.35} filter="url(#node-halo)" />
          <circle cx={n[0]} cy={n[1]} r={7} fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth={1} />
          <circle cx={n[0]} cy={n[1]} r={3.2} fill="#ffffff" />
          <text
            x={n[0] + (i === 1 ? 12 : -12)}
            y={n[1] + (i === 1 ? 16 : -10)}
            textAnchor={i === 1 ? "start" : "end"}
            fontSize={10.5}
            fill="#8a94a6"
            fontFamily={font}
            letterSpacing="0.08em"
            style={{ fontVariantNumeric: "tabular-nums" }}
          >
            {`0${i + 1}`}
          </text>
        </g>
      ))}

      {/* Exhaust plume and the vehicle (true-proportion drawing), aligned with the direction of travel.
          RocketGraphic has the nose at y = 0 and the base at y = height; shift it so the base sits on the trail. */}
      <RocketDefs p={pid} />
      <g transform={`translate(${tip[0]} ${tip[1]}) rotate(${heading + 90})`}>
        <ellipse cx={0} cy={rocketLength * 0.09} rx={rocketLength * 0.07} ry={rocketLength * 0.16} fill="url(#plume)" />
        <g transform={`translate(0 ${-rocketLength}) scale(${rocketLength / rocketH})`}>
          <RocketGraphic id={rocketId} p={pid} />
        </g>
      </g>
    </svg>
  );
}

function Block({
  index,
  title,
  locked,
  className,
  blockRef,
  at,
  children,
}: {
  index: string;
  title: string;
  locked?: boolean;
  className: string;
  blockRef(el: HTMLElement | null): void;
  at?: Pt;
  children: ReactNode;
}) {
  return (
    <section
      className={cx(s.block, className)}
      ref={blockRef}
      style={at ? { left: at[0], top: at[1] } : { visibility: "hidden" }}
    >
      <div className={s.blockHead}>
        <span className={s.blockIndex}>{index}</span>
        <span className={s.blockTitle}>{title}</span>
        {locked && <span className={s.lock}>READ-ONLY</span>}
      </div>
      {children}
    </section>
  );
}

/* ------------------------------------------------------------------------------------ */
/* Modal                                                                                */
/* ------------------------------------------------------------------------------------ */

export interface VehicleSelectorModalProps {
  open?: boolean;
  initial?: LaunchVehicleConfig | null;
  onClose?(): void;
  onConfirm?(config: LaunchVehicleConfig): void;
}

export function VehicleSelectorModal(props: VehicleSelectorModalProps) {
  const app = useAppState();
  const open = props.open ?? app.vehicleModalOpen;
  const initial = props.initial !== undefined ? props.initial : app.launchVehicle;
  const { setVehicleModalOpen, setLaunchVehicle, setEarliestLaunchUtc, setStayDays: setAppStayDays, earliestLaunchUtc: launchUtc, stayDays: appStayDays } = app;
  const propClose = props.onClose;
  const propConfirm = props.onConfirm;
  const onClose = useCallback(() => (propClose ? propClose() : setVehicleModalOpen(false)), [propClose, setVehicleModalOpen]);
  const onConfirm = useCallback(
    (cfg: LaunchVehicleConfig) => {
      if (propConfirm) propConfirm(cfg);
      else {
        setLaunchVehicle(cfg);
        setVehicleModalOpen(false);
      }
    },
    [propConfirm, setLaunchVehicle, setVehicleModalOpen],
  );

  const [mounted, setMounted] = useState(false);
  const [idx, setIdx] = useState(0);
  const [mission, setMission] = useState<MissionParams>(MISSION_DEFAULT);
  const [launchDate, setLaunchDate] = useState(() => launchUtc.slice(0, 10));
  const [launchTime, setLaunchTime] = useState(() => launchUtc.slice(11, 16));
  const [stayDays, setStayDays] = useState(() => appStayDays);
  const dialogRef = useRef<HTMLDivElement>(null);
  const trajRef = useRef<HTMLDivElement>(null);
  const blockRefs = useRef<(HTMLElement | null)[]>([]);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open) return;
    const v = initial ? vehicleById(initial.id) : undefined;
    setIdx(v ? VEHICLES.indexOf(v) : 0);
    setMission(sanitizeMission(initial?.mission));
    setLaunchDate(launchUtc.slice(0, 10));
    setLaunchTime(launchUtc.slice(11, 16));
    setStayDays(appStayDays);
    dialogRef.current?.focus();
    // Re-seed only when the dialog opens, not while the user edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial]);

  const vehicle: Vehicle = VEHICLES[idx];
  const editable = vehicle.editable;
  const massT = vehicle.massT;
  const thrustKN = vehicle.thrustKN;
  const setParam = (k: keyof MissionParams) => (v: number) => setMission((m) => ({ ...m, [k]: v }));
  const ratio = twr(thrustKN, massT);
  const lifts = ratio > 1;

  const go = useCallback((d: number) => setIdx((i) => (i + d + VEHICLES.length) % VEHICLES.length), []);
  const tl = timelineFromLaunch(`${launchDate}T${launchTime}:00Z`, stayDays);
  const confirm = () => {
    // The mission inputs: the launch is the first opportunity at or after this instant.
    setEarliestLaunchUtc(tl.launchUtc);
    setAppStayDays(tl.days);
    // Fields the home and /plan pages read (TWR, lunar payload, slope for the site ranking).
    const arch = architectureById(vehicle.id);
    const lm = arch ? lunarMargin(arch, massT) : null;
    onConfirm({
      id: vehicle.id,
      massT,
      lunar: {
        lunarMarginT: lm?.marginT ?? 0,
        lunarBasis: arch?.lunarBasisLabel ?? "TLI",
        surfacePayloadT: lm?.surfaceT ?? null,
        maxSlopeDeg: mission.maxSlopeDeg,
        liftoffTWR: ratio,
      },
      mission,
    });
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        go(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        go(1);
      }
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose, go]);

  const geo = useTrajectoryGeometry(trajRef, blockRefs, [open, mounted, idx, editable]);
  // Rocket advances along the trajectory with the vehicle's position in the carousel
  // (and in the scale comparison): first vehicle mid-way, last one at the end.
  const progress = useTween(MULTI ? PROGRESS_MIN + ((1 - PROGRESS_MIN) * idx) / (VEHICLES.length - 1) : 1, !open);

  if (!open || !mounted) return null;

  const setBlock = (i: number) => (el: HTMLElement | null) => {
    blockRefs.current[i] = el;
  };

  return createPortal(
    <div className={s.root} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialogRef} className={s.dialog} role="dialog" aria-modal="true" aria-labelledby="veh-sel-title" tabIndex={-1}>
        <header className={s.header}>
          <span id="veh-sel-title" className={s.headerTitle}>
            Mission setup
          </span>
          <span className={s.spacer} />
          <button type="button" className={s.btnGhost} onClick={onClose}>
            Close <span className={s.kbd}>ESC</span>
          </button>
        </header>

        <div className={s.split}>
          {/* Left: close-up of the vehicle on the pad */}
          <div className={s.padCol}>
            <LaunchpadScene rocketId={vehicle.id} className={s.padScene} lang="en" framing="vehicle" ambience="ksc-night" />
            <div className={s.padChip}>
              <span className={s.label}>On pad</span>
              <span className={s.padChipName}>{vehicle.name}</span>
            </div>
            <div className={s.padFoot}>
              <span className={s.label}>Close-up · true scale</span>
              <span className={cx(s.label, s.mono)} style={{ textTransform: "none" }}>
                H {vehicle.heightLabel ?? fmt(vehicle.heightM, 1)} m
              </span>
            </div>
          </div>

          {/* Right: deep-space panel */}
          <div className={s.spaceCol}>
            <div className={s.idBar}>
              {MULTI && (<>
              <div className={s.nav}>
                <button type="button" className={s.arrow} onClick={() => go(-1)} aria-label="Previous vehicle">
                  ←
                </button>
                <span className={s.position} aria-live="polite">
                  {idx + 1}
                  <span> / {VEHICLES.length}</span>
                </span>
                <button type="button" className={s.arrow} onClick={() => go(1)} aria-label="Next vehicle">
                  →
                </button>
              </div>
              <span className={s.divider} />
              </>)}
              <div className={s.nameBlock}>
                <span className={s.name}>{vehicle.name}</span>
                <span className={s.agency}>{vehicle.agency}</span>
              </div>
            </div>

            <div className={s.trajWrap}>
              <div className={s.traj} ref={trajRef}>
                {geo && <TrajectoryArt geo={geo} progress={progress} rocketId={vehicle.id} />}

                <Block index="01" title="Dimensions" className={s.pos1} blockRef={setBlock(0)} at={geo?.boxes[0]}>
                  <dl className={s.rows}>
                    <div className={s.row}>
                      <dt>Height</dt>
                      <dd>
                        {vehicle.heightLabel ?? fmt(vehicle.heightM, 1)}
                        <span className={s.unit}>m</span>
                      </dd>
                    </div>
                    <div className={s.row}>
                      <dt>Diameter</dt>
                      <dd>
                        {fmt(vehicle.diameterM, 1)}
                        <span className={s.unit}>m</span>
                      </dd>
                    </div>
                  </dl>
                </Block>

                <Block index="02" title="Mass and thrust" locked={!editable} className={s.pos2} blockRef={setBlock(1)} at={geo?.boxes[1]}>
                  <dl className={s.rows}>
                    <div className={s.row}>
                      <dt>Lift-off mass</dt>
                      <dd>
                        {fmt(massT)}
                        <span className={s.unit}>t</span>
                      </dd>
                    </div>
                    <div className={s.row}>
                      <dt>Lift-off thrust</dt>
                      <dd>
                        {fmt(thrustKN)}
                        <span className={s.unit}>kN</span>
                      </dd>
                    </div>
                    <div className={s.row}>
                      <dt>Lift-off TWR</dt>
                      <dd className={cx(!lifts && s.caution)}>
                        {fmt(ratio, 2)}
                        {!lifts && <span className={s.note}>insufficient thrust</span>}
                      </dd>
                    </div>
                  </dl>
                </Block>

                <Block index="03" title="Mission parameters" className={s.pos3} blockRef={setBlock(2)} at={geo?.boxes[2]}>
                  <div className={s.control}>
                    <div className={s.controlHead}>
                      <span className={s.label}>Earliest launch date</span>
                      <LaunchCalendar
                        value={launchDate}
                        onChange={setLaunchDate}
                        landDate={tl.arrivalUtc.slice(0, 10)}
                        liftoffDate={tl.liftoffUtc.slice(0, 10)}
                        transferLabel={TRANSFER_LABEL}
                        stayDays={stayDays}
                      />
                    </div>
                  </div>
                  <div className={s.control}>
                    <div className={s.controlHead}>
                      <span className={s.label}>Earliest launch time</span>
                      <TimeField value={launchTime} onChange={setLaunchTime} />
                    </div>
                  </div>
                  <NumberControl
                    label="Days on the Moon"
                    unit="d"
                    value={stayDays}
                    {...STAY_LIMITS}
                    onChange={setStayDays}
                  />
                  <p className={s.timeline}>
                    <span>Launch {fmtStamp(tl.launchUtc)}</span>
                    <span className={s.timelineSep}>→ {TRANSFER_LABEL} →</span>
                    <span>Land {fmtStamp(tl.arrivalUtc)}</span>
                    <span className={s.timelineSep}>→ {tl.days} d →</span>
                    <span>Lift-off {fmtStamp(tl.liftoffUtc)}</span>
                  </p>
                  <NumberControl
                    label="Battery (no sunlight)"
                    unit="h"
                    value={mission.batteryH}
                    {...MISSION_LIMITS.batteryH}
                    onChange={setParam("batteryH")}
                  />
                  <NumberControl
                    label="Max. landing slope"
                    unit="°"
                    value={mission.maxSlopeDeg}
                    decimals={1}
                    {...MISSION_LIMITS.maxSlopeDeg}
                    onChange={setParam("maxSlopeDeg")}
                  />
                  <NumberControl
                    label="Landing precision (radius)"
                    unit="m"
                    value={mission.precisionM}
                    {...MISSION_LIMITS.precisionM}
                    onChange={setParam("precisionM")}
                  />
                  <NumberControl
                    label="Max. comms outage (no Earth)"
                    unit="h"
                    value={mission.maxCommsOutageH}
                    {...MISSION_LIMITS.maxCommsOutageH}
                    onChange={setParam("maxCommsOutageH")}
                  />
                  <NumberControl
                    label="Max. surface roughness"
                    unit="m"
                    value={mission.maxRoughnessM}
                    decimals={2}
                    {...MISSION_LIMITS.maxRoughnessM}
                    onChange={setParam("maxRoughnessM")}
                  />
                </Block>
              </div>
            </div>

            <footer className={s.footer}>
              <span className={s.footerHint}>{MULTI ? "← → change vehicle · " : ""}ESC close</span>
              <button type="button" className={s.btnPrimary} onClick={confirm}>
                Confirm mission
              </button>
            </footer>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

