"use client";
/**
 * Launch vehicle selector ("NAVE"). Owner: W1.
 *
 * - <RocketSelectorModal>   the full-screen console; controlled through props.
 * - <RocketSelectorTrigger> summary + "NAVE" button for the main screen; wires the modal
 *                           to the app state (and through it to localStorage).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  MASS_RANGE,
  ROCKETS,
  fmt,
  liftoffAccel,
  liftoffTWR,
  massStep,
  rocketById,
  type RocketId,
  type RocketSpec,
} from "@/data/rocketsData";
import { useAppState, type LaunchVehicleConfig } from "@/lib/app-state";
import { LaunchpadScene } from "./LaunchpadScene";
import { ROCKET_EXTENT, RocketDefs, RocketGraphic, RocketIllustration, useSvgPrefix } from "./RocketIllustrations";
import { SpecSheet } from "./SpecSheet";
import s from "./RocketSelectorModal.module.css";

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");

/** Common height for the comparative scale strip, metres. */
const STRIP_SCALE_M = 125;
/** Upper end of the TWR gauge. */
const TWR_GAUGE_MAX = 2.5;

function nominalMasses(): Record<RocketId, number> {
  return Object.fromEntries(ROCKETS.map((r) => [r.id, r.massT])) as Record<RocketId, number>;
}

function clampMass(r: RocketSpec, m: number) {
  const lo = r.massT * MASS_RANGE.min;
  const hi = r.massT * MASS_RANGE.max;
  return Math.min(hi, Math.max(lo, m));
}

function roundToStep(m: number, step: number) {
  return Math.round(m / step) * step;
}

function decimalsFor(step: number) {
  return step < 1 ? 1 : 0;
}

/* ------------------------------------------------------------------------------------ */
/* Technical drawing with dimension lines                                               */
/* ------------------------------------------------------------------------------------ */

function Blueprint({ rocket }: { rocket: RocketSpec }) {
  const p = useSvgPrefix("bp");
  const ext = ROCKET_EXTENT[rocket.id];
  const H = ext.heightM;
  const R = ext.halfWidthM;
  const D = rocket.diameterM;
  const u = H / 100; // drawing unit: 1 % of the vehicle height
  const cotaX = R + 9 * u;
  const cotaY = H + 6 * u;
  const vb = { x: -R - 26 * u, y: -4 * u, w: 2 * R + 64 * u, h: H + 17 * u };
  const font = 3.3 * u;
  const tick = 1.6 * u;
  const L = ({ x1, y1, x2, y2, o = 1 }: { x1: number; y1: number; x2: number; y2: number; o?: number }) => (
    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#8A94A6" strokeOpacity={o} strokeWidth={1} vectorEffect="non-scaling-stroke" />
  );

  return (
    <svg viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={`Plano lateral de ${rocket.name}`}>
      <RocketDefs p={p} />
      {/* Centreline (dash-dot) */}
      <line x1={0} y1={-3 * u} x2={0} y2={H + 2 * u} stroke="#3B82F6" strokeOpacity={0.35} strokeWidth={1} strokeDasharray="10 3 2 3" vectorEffect="non-scaling-stroke" />
      {/* Ground reference */}
      <line x1={vb.x} y1={H} x2={vb.x + vb.w} y2={H} stroke="#2A303C" strokeWidth={1} vectorEffect="non-scaling-stroke" />

      <RocketGraphic id={rocket.id} p={p} />

      {/* Height dimension */}
      <g>
        <L x1={1.2 * u} y1={0} x2={cotaX + 2 * u} y2={0} o={0.5} />
        <L x1={R + 1.5 * u} y1={H} x2={cotaX + 2 * u} y2={H} o={0.5} />
        <L x1={cotaX} y1={0} x2={cotaX} y2={H} />
        <L x1={cotaX - tick} y1={tick} x2={cotaX + tick} y2={-tick} />
        <L x1={cotaX - tick} y1={H + tick} x2={cotaX + tick} y2={H - tick} />
      </g>
      <g fontFamily="'JetBrains Mono','Roboto Mono',Consolas,monospace" fontSize={font}>
        <text x={cotaX + 2.4 * u} y={H / 2 - 1.2 * u} fill="#F0F4F8">
          {rocket.heightLabel ?? fmt(rocket.heightM, 1)}
        </text>
        <text x={cotaX + 2.4 * u} y={H / 2 + 3.4 * u} fill="#8A94A6">
          m
        </text>
      </g>

      {/* Diameter dimension */}
      <g>
        <L x1={-D / 2} y1={H + 1 * u} x2={-D / 2} y2={cotaY + 1.6 * u} o={0.5} />
        <L x1={D / 2} y1={H + 1 * u} x2={D / 2} y2={cotaY + 1.6 * u} o={0.5} />
        <L x1={-D / 2 - 3 * u} y1={cotaY} x2={D / 2 + 3 * u} y2={cotaY} />
        <L x1={-D / 2 - tick} y1={cotaY + tick} x2={-D / 2 + tick} y2={cotaY - tick} />
        <L x1={D / 2 - tick} y1={cotaY + tick} x2={D / 2 + tick} y2={cotaY - tick} />
      </g>
      <text
        x={D / 2 + 4.5 * u}
        y={cotaY + 1.1 * u}
        fontFamily="'JetBrains Mono','Roboto Mono',Consolas,monospace"
        fontSize={font}
        fill="#F0F4F8"
      >
        Ø {fmt(D, 2)} m
      </text>
    </svg>
  );
}

/* ------------------------------------------------------------------------------------ */
/* Comparative scale strip                                                              */
/* ------------------------------------------------------------------------------------ */

function ScaleStrip({ activeId, onPick }: { activeId: RocketId; onPick(id: RocketId): void }) {
  const ticks = [0, 25, 50, 75, 100, 125];
  return (
    <div className={s.strip}>
      <div className={s.stripHead}>
        <span className={s.label}>Escala comparativa</span>
        <span className={s.mono} style={{ fontSize: 10, color: "#5b6475" }}>
          ALTURA · m
        </span>
      </div>
      <div className={s.stripBody}>
        <div className={s.stripRuler}>
          {ticks.map((t) => (
            <div key={t} className={s.stripTick} style={{ bottom: `${(t / STRIP_SCALE_M) * 100}%` }}>
              <span>{t}</span>
            </div>
          ))}
        </div>
        {ticks.slice(1).map((t) => (
          <div key={t} className={s.stripGrid} style={{ bottom: `${(t / STRIP_SCALE_M) * 100}%` }} />
        ))}
        <div className={s.stripCols}>
          {ROCKETS.map((r) => (
            <button
              key={r.id}
              type="button"
              className={cx(s.stripCol, r.id === activeId && s.stripColActive)}
              onClick={() => onPick(r.id)}
              aria-label={`Seleccionar ${r.name}`}
              aria-pressed={r.id === activeId}
            >
              <RocketIllustration
                id={r.id}
                padM={0}
                style={{ height: `${(ROCKET_EXTENT[r.id].heightM / STRIP_SCALE_M) * 100}%` }}
                title={r.name}
              />
            </button>
          ))}
        </div>
      </div>
      <div className={s.stripCodes}>
        {ROCKETS.map((r) => (
          <span key={r.id} className={cx(s.stripCode, r.id === activeId && s.stripCodeActive)}>
            {r.code}
          </span>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------ */
/* Mass customiser                                                                       */
/* ------------------------------------------------------------------------------------ */

function MassCustomizer({ rocket, mass, onMass }: { rocket: RocketSpec; mass: number; onMass(m: number): void }) {
  const step = massStep(rocket.massT);
  const dec = decimalsFor(step);
  const lo = roundToStep(rocket.massT * MASS_RANGE.min, step);
  const hi = roundToStep(rocket.massT * MASS_RANGE.max, step);
  const [text, setText] = useState(() => mass.toFixed(dec));
  const editing = useRef(false);

  // Keep the field in sync with the slider unless the user is typing.
  useEffect(() => {
    if (!editing.current) setText(mass.toFixed(dec).replace(".", ","));
  }, [mass, dec]);

  const commitText = () => {
    editing.current = false;
    const v = parseFloat(text.replace(/\s| /g, "").replace(",", "."));
    const next = Number.isFinite(v) ? clampMass(rocket, roundToStep(v, step)) : mass;
    onMass(next);
    setText(next.toFixed(dec).replace(".", ","));
  };

  const onText = (e: ChangeEvent<HTMLInputElement>) => {
    editing.current = true;
    setText(e.target.value);
    const v = parseFloat(e.target.value.replace(/\s| /g, "").replace(",", "."));
    if (Number.isFinite(v) && v >= lo && v <= hi) onMass(v);
  };

  const onFieldKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      commitText();
      (e.target as HTMLInputElement).blur();
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const k = (e.shiftKey ? 10 : 1) * step * (e.key === "ArrowUp" ? 1 : -1);
      editing.current = false;
      onMass(clampMass(rocket, roundToStep(mass + k, step)));
    }
  };

  const dM = mass - rocket.massT;
  const dPct = (dM / rocket.massT) * 100;
  const twr = liftoffTWR(rocket.thrustKN, mass);
  const twrNominal = liftoffTWR(rocket.thrustKN, rocket.massT);
  const a0 = liftoffAccel(rocket.thrustKN, mass);
  const lifts = twr > 1;
  const modified = Math.abs(dPct) >= 0.05;
  const fillPct = ((mass - lo) / (hi - lo)) * 100;
  const nominalPct = ((rocket.massT - lo) / (hi - lo)) * 100;
  const scaleTicks = Array.from({ length: 17 }, (_, i) => i / 16);

  return (
    <section>
      <div className={s.sectionHead}>
        <span className={s.label}>Masa al despegue · configuración</span>
        <span className={s.sectionRule} />
        <span className={cx(s.status, !lifts ? s.statusCaution : modified && s.statusModified)}>
          {!lifts ? "EMPUJE INSUFICIENTE" : modified ? "MODIFICADA" : "NOMINAL"}
        </span>
      </div>
      <div className={s.massPanel}>
        <div className={s.massTop}>
          <div className={s.sliderWrap}>
            <input
              className={s.slider}
              type="range"
              min={lo}
              max={hi}
              step={step}
              value={mass}
              onChange={(e) => {
                editing.current = false;
                onMass(parseFloat(e.target.value));
              }}
              style={{ "--fill": `${fillPct}%` } as CSSProperties}
              aria-label="Masa al despegue en toneladas"
              aria-valuetext={`${fmt(mass, dec)} toneladas`}
            />
            <div className={s.scale}>
              {scaleTicks.map((t, i) => (
                <span key={i} className={cx(s.scaleTick, i % 4 === 0 && s.scaleTickMajor)} style={{ left: `${t * 100}%` }} />
              ))}
              <span className={s.scaleNominal} style={{ left: `${nominalPct}%` }} title="Masa nominal" />
              <span className={cx(s.scaleLabel, s.scaleLabelStart)} style={{ left: 0 }}>
                {fmt(lo, dec)}
              </span>
              <span className={s.scaleLabel} style={{ left: `${nominalPct}%` }}>
                NOM {fmt(rocket.massT, dec)}
              </span>
              <span className={cx(s.scaleLabel, s.scaleLabelEnd)} style={{ left: "100%" }}>
                {fmt(hi, dec)}
              </span>
            </div>
          </div>
          <label className={s.massInput}>
            <input
              type="text"
              inputMode="decimal"
              value={text}
              onChange={onText}
              onBlur={commitText}
              onKeyDown={onFieldKey}
              aria-label="Masa al despegue (t)"
            />
            <span className={s.unit}>t</span>
          </label>
        </div>

        <div className={s.readouts}>
          <div className={s.readout}>
            <span className={s.label}>Δ Masa</span>
            <span className={s.readoutValue}>
              {fmt(dM, dec, true)}
              <span className={s.unit}>t</span>
            </span>
          </div>
          <div className={s.readout}>
            <span className={s.label}>Δ %</span>
            <span className={s.readoutValue}>
              {fmt(dPct, 2, true)}
              <span className={s.unit}>%</span>
            </span>
          </div>
          <div className={s.readout}>
            <span className={s.label}>TWR despegue</span>
            <span className={cx(s.readoutValue, !lifts ? s.caution : s.accent)}>{fmt(twr, 2)}</span>
          </div>
          <div className={s.readout}>
            <span className={s.label}>
              Acel. inicial <span style={{ textTransform: "none" }}>a₀</span>
            </span>
            <span className={cx(s.readoutValue, !lifts && s.caution)}>
              {fmt(a0, 2, true)}
              <span className={s.unit}>m/s²</span>
            </span>
          </div>
        </div>

        <div className={s.twrBar}>
          <div className={s.twrHead}>
            <span className={s.label}>
              Relación empuje-peso · <span style={{ textTransform: "none" }}>F / (m·g₀)</span>
            </span>
            <span className={cx(s.mono, s.label)} style={{ textTransform: "none" }}>
              NOM {fmt(twrNominal, 2)} · F {rocket.thrustLabel ?? fmt(rocket.thrustKN)} kN
            </span>
          </div>
          <div className={s.twrTrack}>
            <div
              className={cx(s.twrFill, !lifts && s.twrFillCaution)}
              style={{ width: `${Math.min(100, (twr / TWR_GAUGE_MAX) * 100)}%` }}
            />
            <div className={s.twrUnity} style={{ left: `${(1 / TWR_GAUGE_MAX) * 100}%` }} />
          </div>
          <div className={s.twrMarks}>
            {[0, 0.5, 1, 1.5, 2, 2.5].map((v) => (
              <span key={v} className={s.twrMark} style={{ left: `${(v / TWR_GAUGE_MAX) * 100}%` }}>
                {fmt(v, 1)}
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------------------------ */
/* Modal                                                                                */
/* ------------------------------------------------------------------------------------ */

export interface RocketSelectorModalProps {
  open: boolean;
  /** Vehicle and mass to start from; defaults to the first vehicle at nominal mass. */
  initial?: LaunchVehicleConfig | null;
  onClose(): void;
  onConfirm(config: LaunchVehicleConfig): void;
}

export function RocketSelectorModal({ open, initial, onClose, onConfirm }: RocketSelectorModalProps) {
  const [mounted, setMounted] = useState(false);
  const [idx, setIdx] = useState(0);
  const [masses, setMasses] = useState<Record<RocketId, number>>(nominalMasses);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => setMounted(true), []);

  // Reset the draft every time the console opens.
  useEffect(() => {
    if (!open) return;
    const base = nominalMasses();
    const start = initial && rocketById(initial.id) ? initial : null;
    if (start) base[start.id] = start.massT;
    setMasses(base);
    setIdx(Math.max(0, ROCKETS.findIndex((r) => r.id === start?.id)));
    dialogRef.current?.focus();
  }, [open, initial]);

  const rocket = ROCKETS[idx];
  const mass = masses[rocket.id];

  const go = useCallback((delta: number) => setIdx((i) => (i + delta + ROCKETS.length) % ROCKETS.length), []);
  const pick = useCallback((id: RocketId) => setIdx(ROCKETS.findIndex((r) => r.id === id)), []);
  const setMass = useCallback((m: number) => setMasses((prev) => ({ ...prev, [rocket.id]: m })), [rocket.id]);
  const confirm = useCallback(() => onConfirm({ id: rocket.id, massT: mass }), [onConfirm, rocket.id, mass]);

  // Keyboard: Esc closes, ←/→ change vehicle (not while typing in a field or moving the slider).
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
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose, go]);

  const site = rocket.launchSite;
  const coords = useMemo(
    () =>
      `${Math.abs(site.latDeg).toFixed(3)}° ${site.latDeg >= 0 ? "N" : "S"} · ${Math.abs(site.lonDeg).toFixed(3)}° ${site.lonDeg >= 0 ? "E" : "W"}`,
    [site.latDeg, site.lonDeg],
  );

  if (!open || !mounted) return null;

  return createPortal(
    <div className={s.root} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialogRef} className={s.dialog} role="dialog" aria-modal="true" aria-labelledby="veh-sel-title" tabIndex={-1}>
        <header className={s.header}>
          <span id="veh-sel-title" className={s.headerTitle}>
            Configuración de vehículo de lanzamiento
          </span>
          <span className={s.headerSys}>SYS/VEH-CFG</span>
          <span className={s.headerSpacer} />
          <button type="button" className={s.btnGhost} onClick={onClose}>
            Cerrar <span className={s.kbd}>ESC</span>
          </button>
        </header>

        <div className={s.split}>
          {/* Left: launch pad elevation */}
          <div className={s.padCol}>
            <LaunchpadScene rocketId={rocket.id} className={s.padScene} />
            <div className={s.padOverlayTop}>
              <div className={s.padLabel}>
                <span className={s.label}>Plataforma</span>
                <span className={s.mono} style={{ fontSize: 13 }}>
                  {site.name}
                </span>
                <span className={s.mono} style={{ fontSize: 11, color: "#8A94A6" }}>
                  {coords}
                </span>
              </div>
            </div>
            <div className={s.padOverlayBottom}>
              <span className={s.label}>Elevación lateral · escala real</span>
              <span className={cx(s.mono, s.label)}>{rocket.code}</span>
            </div>
          </div>

          {/* Right: viewer + telemetry */}
          <div className={s.dataCol}>
            <div className={s.idBar}>
              <div className={s.idCell}>
                <span className={s.label}>Vehículo</span>
                <span className={s.value}>
                  {String(idx + 1).padStart(2, "0")}/{String(ROCKETS.length).padStart(2, "0")}
                </span>
              </div>
              <div className={s.idCell}>
                <span className={s.label}>Código</span>
                <span className={s.value}>{rocket.code}</span>
              </div>
              <div className={s.idCell} style={{ minWidth: 0 }}>
                <span className={s.label}>Designación</span>
                <span className={s.idName}>{rocket.name}</span>
              </div>
              <div className={s.idCell}>
                <span className={s.label}>Agencia</span>
                <span className={s.agency}>{rocket.agency}</span>
              </div>
            </div>

            <div className={s.viewer}>
              <div className={s.stage}>
                <button type="button" className={s.arrow} onClick={() => go(-1)} aria-label="Vehículo anterior">
                  ←
                </button>
                <div className={s.blueprint}>
                  <Blueprint rocket={rocket} />
                </div>
                <button type="button" className={s.arrow} onClick={() => go(1)} aria-label="Vehículo siguiente">
                  →
                </button>
                <span className={s.stageIndex}>PLANO LATERAL</span>
                <span className={s.stageScale}>COTAS EN m</span>
              </div>
              <ScaleStrip activeId={rocket.id} onPick={pick} />
            </div>

            <div className={s.data}>
              <SpecSheet rocket={rocket} />

              <MassCustomizer key={rocket.id} rocket={rocket} mass={mass} onMass={setMass} />
            </div>

            <footer className={s.footer}>
              <button type="button" className={s.btnGhost} onClick={() => setMass(rocket.massT)}>
                Restablecer nominal
              </button>
              <span className={s.footerHint}>← → cambiar vehículo · ESC cerrar</span>
              <button type="button" className={s.btnPrimary} onClick={confirm}>
                Confirmar vehículo
              </button>
            </footer>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------------------------ */
/* Main-screen trigger                                                                   */
/* ------------------------------------------------------------------------------------ */

/** Active vehicle summary and the "NAVE" button. Drop it anywhere inside <AppStateProvider>. */
export function RocketSelectorTrigger() {
  const { launchVehicle, setLaunchVehicle } = useAppState();
  const [open, setOpen] = useState(false);
  const active = launchVehicle ? rocketById(launchVehicle.id) : undefined;
  const close = useCallback(() => setOpen(false), []);
  const confirm = useCallback(
    (cfg: LaunchVehicleConfig) => {
      setLaunchVehicle(cfg);
      setOpen(false);
    },
    [setLaunchVehicle],
  );

  return (
    <div className={s.trigger}>
      <div className={s.triggerRow}>
        <span>Vehículo de lanzamiento</span>
        <b>{active ? active.code : "SIN CONFIGURAR"}</b>
      </div>
      {active && launchVehicle && (
        <>
          <div className={s.triggerRow}>
            <span>{active.name}</span>
            <b>{fmt(launchVehicle.massT, launchVehicle.massT < 100 ? 1 : 0)} t</b>
          </div>
          <div className={s.triggerRow}>
            <span>TWR despegue</span>
            <b>{fmt(liftoffTWR(active.thrustKN, launchVehicle.massT), 2)}</b>
          </div>
        </>
      )}
      <button type="button" className={s.triggerBtn} onClick={() => setOpen(true)}>
        NAVE <span>CONFIGURAR VEHÍCULO →</span>
      </button>
      <RocketSelectorModal open={open} initial={launchVehicle} onClose={close} onConfirm={confirm} />
    </div>
  );
}
