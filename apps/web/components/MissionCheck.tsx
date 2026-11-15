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
import { MISSION_WINDOW_MAX_DAYS, type LatLon, type MissionSiteResponse } from "@lunar/contracts";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import {
  MARGIN, MISSION_DEFAULT, evaluate, footprintPoints, maxSlopeInFootprint, worstLight,
  type LightStats, type Level,
} from "@/lib/mission";
import s from "./MissionCheck.module.css";

const LABEL: Record<Level, string> = { go: "GO", marginal: "MARGINAL", "no-go": "NO-GO" };
const CARD: Record<Level, string> = { go: s.go, marginal: s.marginal, "no-go": s.nogo };
const LVL: Record<Level, string> = { go: s.lvlGo, marginal: s.lvlMarginal, "no-go": s.lvlNogo };
/** Light stats of one point from /mission/site (sun/earth windows over the stay). */
function siteLight(r: MissionSiteResponse): LightStats {
  const t0 = Date.parse(r.startUtc);
  const firstSet = (events: MissionSiteResponse["sun"]["events"]) => {
    const e = events.find((x) => x.kind === "set");
    return e ? (Date.parse(e.utc) - t0) / 3_600_000 : null;
  };
  const sunEv = r.sun.events;
  return {
    coveredH: (Date.parse(r.endUtc) - t0) / 3_600_000,
    sunlitFraction: r.sun.visibleFraction,
    earthVisibleFraction: r.earth.visibleFraction,
    longestDarkH: r.sun.longestHiddenHours,
    longestNoEarthH: r.earth.longestHiddenHours,
    landsInDark: sunEv.length ? sunEv[0].kind === "rise" : r.sun.visibleFraction === 0,
    hoursToSunset: firstSet(sunEv),
    hoursToEarthset: firstSet(r.earth.events),
  };
}

const fmtH = (h: number | null) => (h === null ? "none" : h >= 48 ? `${(h / 24).toFixed(1)} d` : `${h.toFixed(1)} h`);
const fmtPrecision = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(m % 1000 ? 2 : 0)} km` : `${m} m`);
const fmtDate = (utc: string) => utc.slice(5, 10).replace("-", "/");

/** Level of a value measured against a limit, with the same margin rule as evaluate(). */
function levelOf(value: number, limit: number): Level {
  return value > limit ? "no-go" : value > MARGIN * limit ? "marginal" : "go";
}

function Gauge({
  label, value, ratio, level, ticks = false, hint,
}: {
  label: string; value: string; ratio: number; level: Level | "info"; ticks?: boolean; hint?: string;
}) {
  // Limit gauges span 0–125 % of the limit so overshoot stays visible.
  const span = ticks ? 1.25 : 1;
  const pct = Math.max(0, Math.min(1, ratio / span)) * 100;
  return (
    <div className={s.metric} title={hint}>
      <div className={s.metricTop}>
        <span className={s.metricLabel}>{label}</span>
        <span className={s.metricVal}>
          {value}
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
  const [points, setPoints] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stayH = Math.max(0, (Date.parse(endUtc) - Date.parse(startUtc)) / 3_600_000);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const days = Math.min(MISSION_WINDOW_MAX_DAYS, Math.max(1 / 24, stayH / 24));
    // Mock answers are synthetic, so mock mode checks the centre only.
    const pts = api.mock ? [site] : footprintPoints(site, mission.precisionM);
    (async () => {
      const [lightRes, slopeRes] = await Promise.allSettled([
        Promise.all(pts.map((p) => api.missionSite({ site: p, startUtc, days }))),
        maxSlopeInFootprint(site, mission.precisionM),
      ]);
      if (cancelled) return;
      if (lightRes.status === "fulfilled") {
        setLight(worstLight(lightRes.value.map(siteLight)));
      } else {
        setLight(null);
        setError(lightRes.reason instanceof Error ? lightRes.reason.message : String(lightRes.reason));
      }
      setSlope(slopeRes.status === "fulfilled" && slopeRes.value >= 0 ? slopeRes.value : null);
      setPoints(pts.length);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [site.latDeg, site.lonDeg, startUtc, endUtc, mission.precisionM]); // eslint-disable-line react-hooks/exhaustive-deps

  const verdict = loading ? null : evaluate(mission, light, slope, stayH);
  const earthLevel: Level = !light ? "marginal" : light.earthVisibleFraction === 0 ? "no-go" : light.earthVisibleFraction < 0.5 ? "marginal" : "go";

  // Passing findings repeat the gauges; only warnings get a line.
  const alerts = verdict ? verdict.findings.filter((f) => f.level !== "go") : [];
  const footHint =
    `Footprint ±${fmtPrecision(mission.precisionM)} · light: worst of ${points} point${points > 1 ? "s" : ""} (/mission/site)` +
    " · slope: global 4k map (~2.7 km/px), a coarse screen." +
    (api.mock ? " Mock data." : "");

  return (
    <section className={`hud-section ${s.card} ${verdict ? CARD[verdict.level] : ""}`} aria-label="Landing check" aria-busy={loading}>
      <div className="hud-title-row">
        <h3 className="hud-title">
          Landing check
          <span className="hud-title-meta" title={siteName}>
            {fmtDate(startUtc)}→{fmtDate(endUtc)}
          </span>
        </h3>
        {verdict && (
          <span className={s.badge} aria-live="polite">
            {LABEL[verdict.level]}
          </span>
        )}
      </div>

      {error && <p className="hud-error" title={error}>{error}</p>}

      {verdict && (
        <div className={s.metrics}>
          {light && (
            <Gauge
              label="Longest shadow"
              value={fmtH(light.longestDarkH)}
              ratio={light.longestDarkH / mission.batteryH}
              level={levelOf(light.longestDarkH, mission.batteryH)}
              hint="Longest shadow / battery autonomy"
              ticks
            />
          )}
          <Gauge
            label="Worst slope"
            value={slope === null ? "—" : `${slope.toFixed(1)}°`}
            ratio={slope === null ? 0 : slope / Math.max(0.1, mission.maxSlopeDeg)}
            level={slope === null ? "marginal" : levelOf(slope, mission.maxSlopeDeg)}
            hint="Worst slope in footprint / limit"
            ticks
          />
          {light && (
            <>
              <Gauge
                label="Sunlit"
                value={`${Math.round(light.sunlitFraction * 100)}%`}
                ratio={light.sunlitFraction}
                level="info"
                hint={`Sunlit fraction · sunset in ${fmtH(light.hoursToSunset)}`}
              />
              <Gauge
                label="Earth in view"
                value={`${Math.round(light.earthVisibleFraction * 100)}%`}
                ratio={light.earthVisibleFraction}
                level={earthLevel}
                hint={`Earth in view · Earthset in ${fmtH(light.hoursToEarthset)}`}
              />
            </>
          )}
        </div>
      )}

      {alerts.length > 0 && (
        <ul className={s.findings}>
          {alerts.map((f, k) => (
            <li key={k} className={`${s.finding} ${LVL[f.level]}`} title={f.text}>
              <span className={s.findingDot} />
              <span>{f.text}</span>
            </li>
          ))}
        </ul>
      )}

      <p className={s.foot} title={footHint}>
        <span>Footprint ±{fmtPrecision(mission.precisionM)}</span>
        <span>{points} {points > 1 ? "points" : "point"}</span>
        {api.mock && <span>mock data</span>}
      </p>
    </section>
  );
}
