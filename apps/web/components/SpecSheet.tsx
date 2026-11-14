"use client";
/**
 * Encyclopaedia-style technical sheet: the vehicle drawing with labelled leader lines on
 * the left, one data box per component on the right. Owner: W1.
 */
import type { RocketSpec } from "@/data/rocketsData";
import { SHEETS, type Callout } from "@/data/rocketSheets";
import { ROCKET_EXTENT, RocketDefs, RocketGraphic, useSvgPrefix } from "./RocketIllustrations";
import s from "./SpecSheet.module.css";

const TINT_CLASS = {
  beige: s.tintBeige,
  orange: s.tintOrange,
  lavender: s.tintLavender,
  steel: s.tintSteel,
  gray: s.tintGray,
} as const;

interface PlacedLabel extends Callout {
  side: "L" | "R";
  ty: number; // target y (svg)
  ly: number; // label baseline y (svg)
}

/** Spread labels vertically so they never overlap, keeping each close to its target. */
function spread(items: PlacedLabel[], gap: number, top: number, bottom: number) {
  const sorted = [...items].sort((a, b) => a.ty - b.ty);
  for (let i = 0; i < sorted.length; i++) {
    sorted[i].ly = Math.max(sorted[i].ty, i > 0 ? sorted[i - 1].ly + gap : top);
  }
  // Push back up if the stack ran past the bottom edge.
  for (let i = sorted.length - 1; i >= 0; i--) {
    const limit = i === sorted.length - 1 ? bottom : sorted[i + 1].ly - gap;
    sorted[i].ly = Math.min(sorted[i].ly, limit);
  }
  return sorted;
}

function AnnotatedDrawing({ rocket }: { rocket: RocketSpec }) {
  const p = useSvgPrefix("sheet");
  const ext = ROCKET_EXTENT[rocket.id];
  const H = ext.heightM;
  const R = ext.halfWidthM;
  const u = H / 100;
  const font = 3.3 * u;
  const gap = 5.6 * u;
  const colGap = 9 * u;

  const raw: PlacedLabel[] = (SHEETS[rocket.id]?.callouts ?? []).map((c) => ({
    ...c,
    side: c.x < 0 ? "L" : "R",
    ty: H - c.h,
    ly: 0,
  }));
  const left = spread(raw.filter((c) => c.side === "L"), gap, font, H + 2 * u);
  const right = spread(raw.filter((c) => c.side === "R"), gap, font, H + 2 * u);

  // Rough text width so the viewBox fits the longest label on either side.
  const textW = (t: string) => t.length * font * 0.54;
  const maxW = Math.max(0, ...raw.map((c) => textW(c.label)));
  const xL = -R - colGap;
  const xR = R + colGap;
  const half = R + colGap + maxW + 2 * u;
  const vb = `${-half} ${-4 * u} ${2 * half} ${H + 10 * u}`;

  const leader = (c: PlacedLabel) => {
    const sx = c.side === "L" ? xL + 1 * u : xR - 1 * u;
    const kx = c.side === "L" ? xL + 3.5 * u : xR - 3.5 * u;
    const ly = c.ly - font * 0.32;
    return (
      <g key={`${c.label}-l`}>
        <polyline
          points={`${sx},${ly} ${kx},${ly} ${c.x},${c.ty}`}
          fill="none"
          stroke="#2b2b2b"
          strokeWidth={0.9}
          vectorEffect="non-scaling-stroke"
        />
        <circle cx={c.x} cy={c.ty} r={0.55 * u} fill="#2b2b2b" />
      </g>
    );
  };

  return (
    <svg viewBox={vb} preserveAspectRatio="xMidYMid meet" className={s.drawing} role="img" aria-label={`Configuración del ${rocket.name}`}>
      <RocketDefs p={p} />
      <line x1={-R - 4 * u} y1={H} x2={R + 4 * u} y2={H} stroke="#9b9585" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <RocketGraphic id={rocket.id} p={p} />
      {[...left, ...right].map(leader)}
      <g fontFamily="Helvetica, Arial, sans-serif" fontSize={font} fill="#1b1b1b">
        {left.map((c) => (
          <text key={c.label} x={xL} y={c.ly} textAnchor="end">
            {c.label}
          </text>
        ))}
        {right.map((c) => (
          <text key={c.label} x={xR} y={c.ly}>
            {c.label}
          </text>
        ))}
      </g>
    </svg>
  );
}

export function SpecSheet({ rocket }: { rocket: RocketSpec }) {
  const sheet = SHEETS[rocket.id];
  if (!sheet) return null;
  return (
    <article className={s.sheet}>
      <h3 className={s.title}>Configuración del {rocket.name}</h3>
      <div className={s.body}>
        <div className={s.figure}>
          <AnnotatedDrawing rocket={rocket} />
        </div>
        <div className={s.boxes}>
          {sheet.boxes.map((b) => (
            <section key={b.title} className={`${s.box} ${TINT_CLASS[b.tint]}`}>
              <h4 className={s.boxTitle}>{b.title}</h4>
              <dl className={s.rows}>
                {b.rows.map(([k, v]) => (
                  <div key={k} className={s.row}>
                    <dt>{k}:</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
      <p className={s.caption}>
        <b>Misión.</b> {rocket.role} {rocket.missionProfile}
      </p>
    </article>
  );
}
