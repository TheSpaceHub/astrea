"use client";
/**
 * Landing check for the selected site over the home "Lunar Stay" (arrival → departure), with the
 * landing parameters set in the vehicle selector. Plain measurements, no verdict. Owner: W1.
 *
 * Landing precision turns the site into a footprint: /mission/site is asked at the centre and four
 * edge points (one parallel batch), and the least favourable point is shown. Slope is the landable
 * share of 60 m pixels in each point's 1 km cell (from the same responses); the global slope
 * texture is only a fallback when that is missing.
 */
import { useEffect, useState } from "react";
import { MISSION_WINDOW_MAX_DAYS, type LatLon, type MissionSiteResponse } from "@lunar/contracts";
import { api } from "@/lib/api";
import { InfoHotspot, StatusDot } from "@/components/InfoHotspot";
import { useAppState } from "@/lib/app-state";
import { MISSION_DEFAULT, footprintPoints, maxSlopeInFootprint, worstLight, type LightStats } from "@/lib/mission";
import s from "./MissionCheck.module.css";

/** Landable % at a slope limit, interpolated between the tabulated limits (clamped at the ends). */
export function landablePctAt(table: { maxSlopeDeg: number; landablePct: number }[], limitDeg: number): number | null {
  const t = [...table].sort((a, b) => a.maxSlopeDeg - b.maxSlopeDeg);
  if (t.length === 0) return null;
  if (limitDeg <= t[0].maxSlopeDeg) return t[0].landablePct;
  for (let k = 1; k < t.length; k++) {
    if (limitDeg <= t[k].maxSlopeDeg) {
      const a = t[k - 1];
      const b = t[k];
      return a.landablePct + ((limitDeg - a.maxSlopeDeg) / (b.maxSlopeDeg - a.maxSlopeDeg)) * (b.landablePct - a.landablePct);
    }
  }
  return t[t.length - 1].landablePct;
}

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

/** A measurement with a bar; `limitAt` marks the limit (bar spans 0-125 % of it so overshoot shows). */
function Gauge({ label, value, ratio, limitAt, hint }: {
  label: string; value: string; ratio: number; limitAt?: boolean; hint?: string;
}) {
  const span = limitAt ? 1.25 : 1;
  const pct = Math.max(0, Math.min(1, ratio / span)) * 100;
  return (
    <div className={s.metric} title={hint}>
      <div className={s.metricTop}>
        <span className={s.metricLabel}>{label}</span>
        <span className={s.metricVal}>{value}</span>
      </div>
      <div className={`${s.track} ${s.lvlInfo}`}>
        <div className={s.fill} style={{ width: `${pct}%` }} />
        {limitAt && <span className={`${s.tick} ${s.tickLimit}`} style={{ left: `${(1 / span) * 100}%` }} title="Limit" />}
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
  /** Least landable share (%) of the footprint's cells at the slope limit; null when not served. */
  const [landablePct, setLandablePct] = useState<number | null>(null);
  /** Fallback only: worst slope from the global texture. */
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
      let res: MissionSiteResponse[] | null = null;
      try {
        res = await Promise.all(pts.map((p) => api.missionSite({ site: p, startUtc, days })));
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
      }
      if (cancelled) return;
      setLight(res ? worstLight(res.map(siteLight)) : null);
      const pcts = (res ?? [])
        .map((r) => (r.landable ? landablePctAt(r.landable, mission.maxSlopeDeg) : null))
        .filter((x): x is number => x !== null);
      const pct = res && pcts.length === res.length ? Math.min(...pcts) : null;
      setLandablePct(pct);
      if (pct === null) {
        const worst = await maxSlopeInFootprint(site, mission.precisionM).catch(() => -1);
        if (cancelled) return;
        setSlope(worst >= 0 ? worst : null);
      } else {
        setSlope(null);
      }
      setPoints(pts.length);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [site.latDeg, site.lonDeg, startUtc, endUtc, mission.precisionM, mission.maxSlopeDeg]); // eslint-disable-line react-hooks/exhaustive-deps

  const footHint =
    `Footprint ±${fmtPrecision(mission.precisionM)} · least favourable of ${points} point${points > 1 ? "s" : ""} (/mission/site)` +
    (landablePct !== null
      ? ` · landable: share of 60 m pixels at or below ${mission.maxSlopeDeg}° in the 1 km cell`
      : " · slope: global 4k map (~2.7 km/px), fallback") +
    (api.mock ? " · mock data" : "");

  return (
    <section className={`hud-section ${s.card}`} aria-label="Landing check" aria-busy={loading}>
      <div className="hud-title-row">
        <h3 className="hud-title">
          Landing check
          <InfoHotspot label="How the landing check works" title="Landing check">
            <span className="info-tip-row"><span>Stay</span><span>{fmtDate(startUtc)} → {fmtDate(endUtc)}</span></span>
            {siteName && <span className="info-tip-row"><span>Site</span><span>{siteName}</span></span>}
            <span>{footHint}</span>
          </InfoHotspot>
          {error && <StatusDot kind="error" title="Ephemeris API unreachable" />}
        </h3>
      </div>

      {!loading && (
        <div className={s.metrics}>
          {light && (
            <Gauge
              label="Longest shadow"
              value={fmtH(light.longestDarkH)}
              ratio={light.longestDarkH / mission.batteryH}
              limitAt
              hint={`Longest shadow against the ${mission.batteryH} h battery`}
            />
          )}
          {landablePct !== null ? (
            <Gauge
              label="Landable area"
              value={`${Math.round(landablePct)}%`}
              ratio={landablePct / 100}
              hint={`Share of 60 m pixels at or below ${mission.maxSlopeDeg}° slope`}
            />
          ) : (
            <Gauge
              label="Worst slope"
              value={slope === null ? "—" : `${slope.toFixed(1)}°`}
              ratio={slope === null ? 0 : slope / Math.max(0.1, mission.maxSlopeDeg)}
              limitAt
              hint={`Worst slope in footprint against the ${mission.maxSlopeDeg}° limit (coarse global map)`}
            />
          )}
          {light && (
            <>
              <Gauge
                label="Sunlit"
                value={`${Math.round(light.sunlitFraction * 100)}%`}
                ratio={light.sunlitFraction}
                hint={`Sunlit fraction · sunset in ${fmtH(light.hoursToSunset)}`}
              />
              <Gauge
                label="Earth in view"
                value={`${Math.round(light.earthVisibleFraction * 100)}%`}
                ratio={light.earthVisibleFraction}
                hint={`Earth in view · Earthset in ${fmtH(light.hoursToEarthset)}`}
              />
            </>
          )}
        </div>
      )}

    </section>
  );
}
