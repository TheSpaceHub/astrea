"use client";
/**
 * Go / marginal / no-go for the selected site over the home "Lunar Stay" (arrival → departure),
 * with the landing parameters set in the vehicle selector. Owner: W1.
 *
 * Landing precision turns the site into a footprint: light is checked at the centre and four
 * edge points (live API only), slope over every texture pixel the footprint touches, and the
 * worst value wins.
 */
import { useEffect, useState } from "react";
import type { LatLon } from "@lunar/contracts";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import {
  MARGIN, MISSION_DEFAULT, clipToStay, evaluate, footprintPoints, lightStats, maxSlopeInFootprint, worstLight,
  type LightStats, type Level,
} from "@/lib/mission";
import { clampStepMinutes } from "@/lib/time-range";
import s from "./MissionCheck.module.css";

const LABEL: Record<Level, string> = { go: "GO", marginal: "MARGINAL", "no-go": "NO-GO" };
const CARD: Record<Level, string> = { go: s.go, marginal: s.marginal, "no-go": s.nogo };
const LVL: Record<Level, string> = { go: s.lvlGo, marginal: s.lvlMarginal, "no-go": s.lvlNogo };
/** Finest sampling asked from the API; long stays get coarser steps (≤ 4000 samples). */
const BASE_STEP_MIN = 30;

const fmtH = (h: number | null) => (h === null ? "none" : h >= 48 ? `${(h / 24).toFixed(1)} d` : `${h.toFixed(1)} h`);
const fmtPrecision = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(m % 1000 ? 2 : 0)} km` : `${m} m`);
const fmtDate = (utc: string) => utc.slice(5, 10).replace("-", "/");

/** Level of a value measured against a limit, with the same margin rule as evaluate(). */
function levelOf(value: number, limit: number): Level {
  return value > limit ? "no-go" : value > MARGIN * limit ? "marginal" : "go";
}

function Gauge({
  label, value, sub, ratio, level, ticks = false,
}: {
  label: string; value: string; sub?: string; ratio: number; level: Level | "info"; ticks?: boolean;
}) {
  // Limit gauges span 0–125 % of the limit so overshoot stays visible.
  const span = ticks ? 1.25 : 1;
  const pct = Math.max(0, Math.min(1, ratio / span)) * 100;
  return (
    <div className={s.metric}>
      <div className={s.metricTop}>
        <span className={s.metricLabel}>{label}</span>
        <span className={s.metricVal}>
          {value}
          {sub && <small>{sub}</small>}
        </span>
      </div>
      <div className={`${s.track} ${level === "info" ? s.lvlInfo : LVL[level]}`}>
        <div className={s.fill} style={{ width: `${pct}%` }} />
        {ticks && (
          <>
            <span className={s.tick} style={{ left: `${(MARGIN / span) * 100}%` }} title="Marginal threshold" />
            <span className={`${s.tick} ${s.tickLimit}`} style={{ left: `${(1 / span) * 100}%` }} title="Limit" />
          </>
        )}
      </div>
    </div>
  );
}

export interface MissionCheckProps {
  site: LatLon;
  siteName?: string;
  /** Surface arrival (landing), ISO UTC. */
  startUtc: string;
  /** Surface departure, ISO UTC. */
  endUtc: string;
}

export function MissionCheck({ site, siteName, startUtc, endUtc }: MissionCheckProps) {
  const { launchVehicle } = useAppState();
  const mission = launchVehicle?.mission ?? MISSION_DEFAULT;
  const [light, setLight] = useState<LightStats | null>(null);
  const [slope, setSlope] = useState<number | null>(null);
  const [step, setStep] = useState<number | null>(null);
  const [points, setPoints] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stayH = Math.max(0, (Date.parse(endUtc) - Date.parse(startUtc)) / 3_600_000);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    let stepMin = clampStepMinutes(startUtc, endUtc, BASE_STEP_MIN);
    // Fixtures answer the same month for any point, so mock mode checks the centre only.
    const pts = api.mock ? [site] : footprintPoints(site, mission.precisionM);
    (async () => {
      const [lightRes, slopeRes] = await Promise.allSettled([
        Promise.all(
          pts.map((p) =>
            api.ephemeris({ site: p, startUtc, endUtc, stepMinutes: stepMin, useTerrain: !api.mock }),
          ),
        ),
        maxSlopeInFootprint(site, mission.precisionM),
      ]);
      if (cancelled) return;
      if (lightRes.status === "fulfilled") {
        const stats = lightRes.value
          .map((e) => lightStats(clipToStay(e.samples, startUtc, endUtc)))
          .filter((x): x is LightStats => x !== null);
        setLight(worstLight(stats));
        // Report the spacing actually received (fixtures ignore the requested step).
        const smp = lightRes.value[0]?.samples ?? [];
        if (smp.length > 1) stepMin = Math.round((Date.parse(smp[smp.length - 1].utc) - Date.parse(smp[0].utc)) / 60_000 / (smp.length - 1));
      } else {
        setLight(null);
        setError(lightRes.reason instanceof Error ? lightRes.reason.message : String(lightRes.reason));
      }
      setSlope(slopeRes.status === "fulfilled" && slopeRes.value >= 0 ? slopeRes.value : null);
      setStep(stepMin);
      setPoints(pts.length);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [site.latDeg, site.lonDeg, startUtc, endUtc, mission.precisionM]); // eslint-disable-line react-hooks/exhaustive-deps

  const verdict = loading ? null : evaluate(mission, light, slope, stayH);
  const earthLevel: Level = !light ? "marginal" : light.earthVisibleFraction === 0 ? "no-go" : light.earthVisibleFraction < 0.5 ? "marginal" : "go";

  return (
    <section className={`sidebar-section ${s.card} ${verdict ? CARD[verdict.level] : ""}`} aria-label="Landing check" aria-busy={loading}>
      <div className={s.head}>
        <span className={s.title}>Landing check</span>
        <span className={s.sub}>
          {siteName ? `${siteName} · ` : ""}
          {fmtDate(startUtc)} → {fmtDate(endUtc)}
        </span>
        <span className={`${s.badge} ${verdict ? "" : s.pending}`} aria-live="polite">
          <span className={s.badgeDot} />
          {verdict ? LABEL[verdict.level] : "CHECKING"}
        </span>
      </div>

      {error && <p className={s.error}>{error}</p>}

      {verdict && (
        <>
          <div className={s.metrics}>
            {light && (
              <Gauge
                label="Longest shadow"
                value={fmtH(light.longestDarkH)}
                sub={`/ ${mission.batteryH} h battery`}
                ratio={light.longestDarkH / mission.batteryH}
                level={levelOf(light.longestDarkH, mission.batteryH)}
                ticks
              />
            )}
            <Gauge
              label="Worst slope"
              value={slope === null ? "—" : `${slope.toFixed(1)}°`}
              sub={`/ ${mission.maxSlopeDeg}° limit`}
              ratio={slope === null ? 0 : slope / Math.max(0.1, mission.maxSlopeDeg)}
              level={slope === null ? "marginal" : levelOf(slope, mission.maxSlopeDeg)}
              ticks
            />
            {light && (
              <>
                <Gauge
                  label="Sunlit"
                  value={`${Math.round(light.sunlitFraction * 100)}%`}
                  sub={`sunset in ${fmtH(light.hoursToSunset)}`}
                  ratio={light.sunlitFraction}
                  level="info"
                />
                <Gauge
                  label="Earth in view"
                  value={`${Math.round(light.earthVisibleFraction * 100)}%`}
                  sub={`Earthset in ${fmtH(light.hoursToEarthset)}`}
                  ratio={light.earthVisibleFraction}
                  level={earthLevel}
                />
              </>
            )}
          </div>

          <ul className={s.findings}>
            {verdict.findings.map((f, k) => (
              <li key={k} className={`${s.finding} ${LVL[f.level]}`}>
                <span className={s.findingDot} />
                <span>{f.text}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      <p className={s.foot}>
        Footprint ±{fmtPrecision(mission.precisionM)} · light: worst of {points} point{points > 1 ? "s" : ""}
        {step ? `, every ${step >= 60 ? `${Math.round(step / 6) / 10} h` : `${step} min`}` : ""} · slope: global 4k map
        (~2.7 km/px), a coarse screen.{api.mock ? " Mock data: fixtures hold one Apollo-11 month, whatever the site." : ""}
      </p>
    </section>
  );
}
