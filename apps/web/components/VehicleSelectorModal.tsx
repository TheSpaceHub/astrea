"use client";
/**
 * Launch vehicle selector, English edition with reference-sheet styling. Owner: W1.
 *
 * - <VehicleSelectorModal>   full-screen selector; controlled through props.
 * - <VehicleSelectorTrigger> summary box + "Vehicle" button for the main screen; wires
 *                            the modal to the app state (and through it to localStorage).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { MASS_RANGE, liftoffAccel, liftoffTWR, massStep, type RocketId, type RocketSpec } from "@/data/rocketsData";
import { ROCKETS_EN, enRange, fmtEn, rocketByIdEn } from "@/data/rocketsDataEn";
import { useAppState, type LaunchVehicleConfig } from "@/lib/app-state";
import { LaunchpadScene } from "./LaunchpadScene";
import { ROCKET_EXTENT, RocketDefs, RocketGraphic, RocketIllustration, useSvgPrefix } from "./RocketIllustrations";
import s from "./VehicleSelectorModal.module.css";

const ROCKETS = ROCKETS_EN;
const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");

/** Common height for the comparative scale strip, metres. */
const STRIP_SCALE_M = 125;
/** Upper end of the TWR gauge. */
const TWR_GAUGE_MAX = 2.5;

function nominalMasses(): Record<RocketId, number> {
  return Object.fromEntries(ROCKETS.map((r) => [r.id, r.massT])) as Record<RocketId, number>;
}
function clampMass(r: RocketSpec, m: number) {
  return Math.min(r.massT * MASS_RANGE.max, Math.max(r.massT * MASS_RANGE.min, m));
}
function roundToStep(m: number, step: number) {
  return Math.round(m / step) * step;
}
function parseNum(t: string) {
  return parseFloat(t.replace(/[\s, ]/g, ""));
}

/* ------------------------------------------------------------------------------------ */
/* Side drawing with dimension lines                                                    */
/* ------------------------------------------------------------------------------------ */

function Blueprint({ rocket }: { rocket: RocketSpec }) {
  const p = useSvgPrefix("bp");
  const ext = ROCKET_EXTENT[rocket.id];
  const H = ext.heightM;
  const R = ext.halfWidthM;
  const D = rocket.diameterM;
  const u = H / 100;
  const cotaX = R + 9 * u;
  const cotaY = H + 6 * u;
  const vb = { x: -R - 26 * u, y: -4 * u, w: 2 * R + 64 * u, h: H + 17 * u };
  const font = 4.3 * u;
  const tick = 1.6 * u;
  const L = ({ x1, y1, x2, y2, o = 1 }: { x1: number; y1: number; x2: number; y2: number; o?: number }) => (
    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#2b2b2b" strokeOpacity={o} strokeWidth={1} vectorEffect="non-scaling-stroke" />
  );

  return (
    <svg viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={`${rocket.name} side elevation`}>
      <RocketDefs p={p} />
      <line x1={0} y1={-3 * u} x2={0} y2={H + 2 * u} stroke="#4d4890" strokeOpacity={0.45} strokeWidth={1} strokeDasharray="10 3 2 3" vectorEffect="non-scaling-stroke" />
      <line x1={vb.x} y1={H} x2={vb.x + vb.w} y2={H} stroke="#9b9585" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <RocketGraphic id={rocket.id} p={p} />
      {/* Height */}
      <L x1={1.2 * u} y1={0} x2={cotaX + 2 * u} y2={0} o={0.45} />
      <L x1={R + 1.5 * u} y1={H} x2={cotaX + 2 * u} y2={H} o={0.45} />
      <L x1={cotaX} y1={0} x2={cotaX} y2={H} />
      <L x1={cotaX - tick} y1={tick} x2={cotaX + tick} y2={-tick} />
      <L x1={cotaX - tick} y1={H + tick} x2={cotaX + tick} y2={H - tick} />
      {/* Diameter */}
      <L x1={-D / 2} y1={H + 1 * u} x2={-D / 2} y2={cotaY + 1.6 * u} o={0.45} />
      <L x1={D / 2} y1={H + 1 * u} x2={D / 2} y2={cotaY + 1.6 * u} o={0.45} />
      <L x1={-D / 2 - 3 * u} y1={cotaY} x2={D / 2 + 3 * u} y2={cotaY} />
      <L x1={-D / 2 - tick} y1={cotaY + tick} x2={-D / 2 + tick} y2={cotaY - tick} />
      <L x1={D / 2 - tick} y1={cotaY + tick} x2={D / 2 + tick} y2={cotaY - tick} />
      <g fontFamily="Helvetica, Arial, sans-serif" fontSize={font} fill="#1b1b1b">
        <text x={cotaX + 2.4 * u} y={H / 2 + 1.2 * u}>
          {rocket.heightLabel ?? fmtEn(rocket.heightM, 1)} m
        </text>
        <text x={D / 2 + 4.5 * u} y={cotaY + 1.2 * u}>
          Ø {fmtEn(D, 2)} m
        </text>
      </g>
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
        <span>Scale comparison</span>
        <span>Height · m</span>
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
              aria-label={`Select ${r.name}`}
              aria-pressed={r.id === activeId}
            >
              <RocketIllustration id={r.id} padM={0} style={{ height: `${(ROCKET_EXTENT[r.id].heightM / STRIP_SCALE_M) * 100}%` }} title={r.name} />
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
/* Specification boxes                                                                   */
/* ------------------------------------------------------------------------------------ */

type Tint = "beige" | "orange" | "lavender" | "steel";
const TINT: Record<Tint, string> = { beige: s.tintBeige, orange: s.tintOrange, lavender: s.tintLavender, steel: s.tintSteel };

function SpecBoxes({ rocket }: { rocket: RocketSpec }) {
  const boxes: { title: string; tint: Tint; rows: [string, string, string?][] }[] = [
    {
      title: "Dimensions",
      tint: "beige",
      rows: [
        ["Height", `${rocket.heightLabel ?? fmtEn(rocket.heightM, 1)} m`],
        ["Diameter", `${fmtEn(rocket.diameterM, 2)} m`, rocket.diameterNote],
      ],
    },
    {
      title: "Mass and thrust",
      tint: "orange",
      rows: [
        ["Lift-off mass", `${fmtEn(rocket.massT)} t`, rocket.massNote ? `nominal · ${rocket.massNote}` : "nominal"],
        ["Lift-off thrust", `${rocket.thrustLabel ? enRange(rocket.thrustLabel) : fmtEn(rocket.thrustKN)} kN`],
      ],
    },
    {
      title: "Payload capacity",
      tint: "lavender",
      rows: [
        ["Low Earth orbit", rocket.leoLabel],
        ["Lunar", rocket.lunarLabel],
      ],
    },
    {
      title: "Configuration",
      tint: "steel",
      rows: [
        ["Stages", String(rocket.stageCount), rocket.stagesSummary],
        ["Reusability", rocket.reusable],
      ],
    },
  ];
  return (
    <div className={s.boxGrid}>
      {boxes.map((b) => (
        <section key={b.title} className={cx(s.box, TINT[b.tint])}>
          <h4 className={s.boxTitle}>{b.title}</h4>
          <dl className={s.rows}>
            {b.rows.map(([k, v, note]) => (
              <div key={k}>
                <dt>{k}:</dt>
                <dd>
                  {v}
                  {note && <span className={s.rowNote}> ({note})</span>}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------------------------ */
/* Mass customiser                                                                       */
/* ------------------------------------------------------------------------------------ */

function MassCustomizer({ rocket, mass, onMass }: { rocket: RocketSpec; mass: number; onMass(m: number): void }) {
  const step = massStep(rocket.massT);
  const dec = step < 1 ? 1 : 0;
  const lo = roundToStep(rocket.massT * MASS_RANGE.min, step);
  const hi = roundToStep(rocket.massT * MASS_RANGE.max, step);
  const [text, setText] = useState(() => mass.toFixed(dec));
  const editing = useRef(false);

  useEffect(() => {
    if (!editing.current) setText(mass.toFixed(dec));
  }, [mass, dec]);

  const commitText = () => {
    editing.current = false;
    const v = parseNum(text);
    const next = Number.isFinite(v) ? clampMass(rocket, roundToStep(v, step)) : mass;
    onMass(next);
    setText(next.toFixed(dec));
  };
  const onText = (e: ChangeEvent<HTMLInputElement>) => {
    editing.current = true;
    setText(e.target.value);
    const v = parseNum(e.target.value);
    if (Number.isFinite(v) && v >= lo && v <= hi) onMass(v);
  };
  const onFieldKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      commitText();
      (e.target as HTMLInputElement).blur();
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      editing.current = false;
      const k = (e.shiftKey ? 10 : 1) * step * (e.key === "ArrowUp" ? 1 : -1);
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

  return (
    <section className={s.massBox}>
      <div className={s.massHead}>
        <span>Lift-off mass</span>
        <span className={cx(s.status, !lifts ? s.statusCaution : modified && s.statusModified)}>
          {!lifts ? "Insufficient thrust" : modified ? "Modified" : "Nominal"}
        </span>
      </div>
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
            aria-label="Lift-off mass in tonnes"
            aria-valuetext={`${fmtEn(mass, dec)} tonnes`}
          />
          <div className={s.scale}>
            {Array.from({ length: 17 }, (_, i) => (
              <span key={i} className={cx(s.scaleTick, i % 4 === 0 && s.scaleTickMajor)} style={{ left: `${(i / 16) * 100}%` }} />
            ))}
            <span className={s.scaleNominal} style={{ left: `${nominalPct}%` }} title="Nominal mass" />
            <span className={cx(s.scaleLabel, s.scaleLabelStart)} style={{ left: 0 }}>
              {fmtEn(lo, dec)}
            </span>
            <span className={s.scaleLabel} style={{ left: `${nominalPct}%` }}>
              Nominal {fmtEn(rocket.massT, dec)}
            </span>
            <span className={cx(s.scaleLabel, s.scaleLabelEnd)} style={{ left: "100%" }}>
              {fmtEn(hi, dec)}
            </span>
          </div>
        </div>
        <label className={s.massInput}>
          <input type="text" inputMode="decimal" value={text} onChange={onText} onBlur={commitText} onKeyDown={onFieldKey} aria-label="Lift-off mass (t)" />
          <span className={s.massUnit}>t</span>
        </label>
      </div>

      <dl className={cx(s.readouts)} style={{ margin: 0 }}>
        <div className={s.readout}>
          <dt>Δ Mass</dt>
          <dd>
            {fmtEn(dM, dec, true)}
            <span className={s.readoutUnit}>t</span>
          </dd>
        </div>
        <div className={s.readout}>
          <dt>Δ %</dt>
          <dd>
            {fmtEn(dPct, 2, true)}
            <span className={s.readoutUnit}>%</span>
          </dd>
        </div>
        <div className={s.readout}>
          <dt>Lift-off TWR</dt>
          <dd className={cx(!lifts && s.caution)}>{fmtEn(twr, 2)}</dd>
        </div>
        <div className={s.readout}>
          <dt>Initial accel. a₀</dt>
          <dd className={cx(!lifts && s.caution)}>
            {fmtEn(a0, 2, true)}
            <span className={s.readoutUnit}>m/s²</span>
          </dd>
        </div>
      </dl>

      <div className={s.twrBar}>
        <div className={s.twrHead}>
          <b>Thrust-to-weight ratio · F / (m·g₀)</b>
          <span>
            Nominal {fmtEn(twrNominal, 2)} · F {rocket.thrustLabel ? enRange(rocket.thrustLabel) : fmtEn(rocket.thrustKN)} kN
          </span>
        </div>
        <div className={s.twrTrack}>
          <div className={cx(s.twrFill, !lifts && s.twrFillCaution)} style={{ width: `${Math.min(100, (twr / TWR_GAUGE_MAX) * 100)}%` }} />
          <div className={s.twrUnity} style={{ left: `${(1 / TWR_GAUGE_MAX) * 100}%` }} />
        </div>
        <div className={s.twrMarks}>
          {[0, 0.5, 1, 1.5, 2, 2.5].map((v) => (
            <span key={v} className={s.twrMark} style={{ left: `${(v / TWR_GAUGE_MAX) * 100}%` }}>
              {fmtEn(v, 1)}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------------------------ */
/* Modal                                                                                */
/* ------------------------------------------------------------------------------------ */

export interface VehicleSelectorModalProps {
  open: boolean;
  initial?: LaunchVehicleConfig | null;
  onClose(): void;
  onConfirm(config: LaunchVehicleConfig): void;
}

export function VehicleSelectorModal({ open, initial, onClose, onConfirm }: VehicleSelectorModalProps) {
  const [mounted, setMounted] = useState(false);
  const [idx, setIdx] = useState(0);
  const [masses, setMasses] = useState<Record<RocketId, number>>(nominalMasses);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open) return;
    const base = nominalMasses();
    const start = initial && rocketByIdEn(initial.id) ? initial : null;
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
      <div ref={dialogRef} className={s.dialog} role="dialog" aria-modal="true" aria-labelledby="veh-sel-title-en" tabIndex={-1}>
        <header className={s.header}>
          <span id="veh-sel-title-en" className={s.headerTitle}>
            Launch vehicle configuration
          </span>
          <span className={s.headerSub}>Select a vehicle and set its lift-off mass</span>
          <span className={s.spacer} />
          <button type="button" className={s.btnGhost} onClick={onClose}>
            Close<span className={s.kbd}>Esc</span>
          </button>
        </header>

        <div className={s.split}>
          <div className={s.padCol}>
            <LaunchpadScene rocketId={rocket.id} className={s.padScene} lang="en" />
            <div className={s.padChip}>
              <div className={s.padChipTitle}>Launch pad</div>
              <div className={s.padChipBody}>
                {site.name}
                <br />
                <span className={s.num} style={{ color: "#6b6558" }}>
                  {coords}
                </span>
              </div>
            </div>
            <div className={s.padFoot}>
              <span>Side elevation · true scale</span>
              <span>{rocket.code}</span>
            </div>
          </div>

          <div className={s.dataCol}>
            <div className={s.idBar}>
              <div className={s.idCell}>
                <span className={s.idLabel}>Vehicle</span>
                <span className={s.idValue}>
                  {idx + 1} of {ROCKETS.length}
                </span>
              </div>
              <div className={s.idCell}>
                <span className={s.idLabel}>Code</span>
                <span className={s.idValue}>{rocket.code}</span>
              </div>
              <div className={s.idCell}>
                <span className={s.idLabel}>Name</span>
                <span className={s.idName}>{rocket.name}</span>
              </div>
              <div className={s.idCell}>
                <span className={s.idLabel}>Agency</span>
                <span className={s.agency}>{rocket.agency === "SPACEX" ? "SpaceX" : "NASA"}</span>
              </div>
            </div>

            <div className={s.viewer}>
              <div className={s.stage}>
                <button type="button" className={s.arrow} onClick={() => go(-1)} aria-label="Previous vehicle">
                  ←
                </button>
                <div className={s.blueprint}>
                  <Blueprint rocket={rocket} />
                </div>
                <button type="button" className={s.arrow} onClick={() => go(1)} aria-label="Next vehicle">
                  →
                </button>
                <div className={s.stageCaption}>
                  <span>Side elevation</span>
                  <span>Dimensions in metres</span>
                </div>
              </div>
              <ScaleStrip activeId={rocket.id} onPick={pick} />
            </div>

            <div className={s.data}>
              <section>
                <h3 className={s.sectionTitle}>Specifications</h3>
                <SpecBoxes rocket={rocket} />
              </section>

              <MassCustomizer key={rocket.id} rocket={rocket} mass={mass} onMass={setMass} />

              <section>
                <h3 className={s.sectionTitle}>Propulsion</h3>
                <table className={s.table}>
                  <thead>
                    <tr>
                      <th>Stage</th>
                      <th>Engines</th>
                      <th>Propellant</th>
                      <th className={s.right}>Thrust</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rocket.stages.map((st) => (
                      <tr key={st.name}>
                        <td className={s.stageName}>{st.name}</td>
                        <td>
                          {st.engines}
                          {st.note && <span className={s.stageNote}>{st.note}</span>}
                        </td>
                        <td>{st.propellant}</td>
                        <td className={s.right}>
                          {st.thrustKN
                            ? `${rocket.thrustLabel && st.thrustKN === rocket.thrustKN ? enRange(rocket.thrustLabel) : fmtEn(st.thrustKN)} kN`
                            : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>

              <section>
                <h3 className={s.sectionTitle}>Mission profile</h3>
                <p className={s.mission}>
                  {rocket.role} {rocket.missionProfile}
                </p>
              </section>
            </div>

            <footer className={s.footer}>
              <button type="button" className={s.btnGhost} onClick={() => setMass(rocket.massT)}>
                Reset to nominal
              </button>
              <span className={s.footerHint}>← → change vehicle · Esc close</span>
              <button type="button" className={s.btnPrimary} onClick={confirm}>
                Confirm vehicle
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

export function VehicleSelectorTrigger() {
  const { launchVehicle, setLaunchVehicle } = useAppState();
  const [open, setOpen] = useState(false);
  const active = launchVehicle ? rocketByIdEn(launchVehicle.id) : undefined;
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
      <div className={s.triggerTitle}>Launch vehicle</div>
      <dl className={s.triggerRows}>
        {active && launchVehicle ? (
          <>
            <div>
              <dt>Vehicle:</dt>
              <dd>{active.name}</dd>
            </div>
            <div>
              <dt>Lift-off mass:</dt>
              <dd>{fmtEn(launchVehicle.massT, launchVehicle.massT < 100 ? 1 : 0)} t</dd>
            </div>
            <div>
              <dt>Lift-off TWR:</dt>
              <dd>{fmtEn(liftoffTWR(active.thrustKN, launchVehicle.massT), 2)}</dd>
            </div>
          </>
        ) : (
          <div>
            <dt>Vehicle:</dt>
            <dd>not configured</dd>
          </div>
        )}
      </dl>
      <button type="button" className={s.triggerBtn} onClick={() => setOpen(true)}>
        Vehicle · configure
      </button>
      <VehicleSelectorModal open={open} initial={launchVehicle} onClose={close} onConfirm={confirm} />
    </div>
  );
}
