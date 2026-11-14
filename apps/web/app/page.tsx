"use client";
/** Home: any catalog site + date window (up to ~10y with API); slider moves space + surface. */
import { useEffect, useMemo, useState } from "react";
import { sites, siteById } from "@lunar/catalog";
import type { BodiesResponse, EphemerisResponse } from "@lunar/contracts";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { clampStepMinutes } from "@/lib/time-range";
import { SpaceScene } from "@/components/scenes";
import { TimeSlider } from "@/components/TimeSlider";
import { TimeRangeControls } from "@/components/TimeRangeControls";
import { VehicleSelectorTrigger } from "@/components/VehicleSelectorModal";

function moonRangeKm(moonPosKm: [number, number, number]) {
  return Math.hypot(moonPosKm[0], moonPosKm[1], moonPosKm[2]);
}

export default function HomePage() {
  const {
    siteId, setSiteId, advanced, timeIndex, setTimeIndex, startUtc, endUtc, stepMinutes,
  } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const [bodies, setBodies] = useState<BodiesResponse | null>(null);
  const [eph, setEph] = useState<EphemerisResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const step = clampStepMinutes(startUtc, endUtc, stepMinutes);

  useEffect(() => {
    setEph(null);
    setBodies(null);
    setTimeIndex(0);
    setError(null);
    setLoading(true);
    let cancelled = false;
    (async () => {
      try {
        const e = await api.ephemeris({
          site: { latDeg: site.latDeg, lonDeg: site.lonDeg },
          startUtc,
          endUtc,
          stepMinutes: step,
          useTerrain: !api.mock,
        });
        if (cancelled) return;
        setEph(e);
        const utc = e.samples.map((s) => s.utc);
        const b = await api.bodies({ utc: utc.length ? utc : [startUtc] });
        if (!cancelled) setBodies(b);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [site.latDeg, site.lonDeg, startUtc, endUtc, step, setTimeIndex]);

  const n = Math.min(eph?.samples.length ?? 0, bodies?.samples.length ?? 0);
  const i = n ? Math.min(timeIndex, n - 1) : 0;
  const now = eph?.samples[i];
  const bodySample = bodies?.samples[i];

  const check = useMemo(() => {
    if (!now || !bodySample) return null;
    return {
      moonRange: moonRangeKm(bodySample.moonPosKm),
      sunUp: now.sun.elDeg > 0,
      earthUp: now.earth.elDeg > 0,
    };
  }, [now, bodySample]);

  return (
    <>
      <div className="stage">
        <SpaceScene
          bodies={bodies}
          timeIndex={i}
          sites={sites}
          selectedSiteId={site.id}
          onSelectSite={setSiteId}
          focus="moon"
        />
      </div>
      <aside className="panel">
        <VehicleSelectorTrigger />
        <h2>Landing site</h2>
        <select value={site.id} onChange={(e) => setSiteId(e.target.value)} style={{ width: "100%", marginBottom: 12 }}>
          {sites.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>

        <h2>Time window</h2>
        <TimeRangeControls />
        <TimeSlider index={i} count={n} utc={now?.utc} onChange={setTimeIndex} />
        {loading && <p>Loading samples…</p>}
        {error && <p style={{ color: "#f66" }}>{error}</p>}

        <dl>
          <dt>Latitude</dt><dd>{site.latDeg.toFixed(3)}°</dd>
          <dt>Longitude</dt><dd>{site.lonDeg.toFixed(3)}°</dd>
        </dl>

        <h2>Space (bodies)</h2>
        {bodySample ? (
          <dl>
            <dt>Moon distance</dt>
            <dd>{(moonRangeKm(bodySample.moonPosKm) / 1000).toFixed(0)} ×10³ km</dd>
            <dt>Yellow / grey / blue</dt>
            <dd>Sun dir · Moon · Earth</dd>
          </dl>
        ) : (
          !loading && <p>No bodies samples.</p>
        )}

        <h2>Surface (ephemeris)</h2>
        {now ? (
          <dl>
            <dt>Sun az / el</dt>
            <dd>{now.sun.azDeg.toFixed(1)}° / {now.sun.elDeg.toFixed(1)}° {now.sun.visible ? "✓" : "✗"}</dd>
            <dt>Earth az / el</dt>
            <dd>{now.earth.azDeg.toFixed(1)}° / {now.earth.elDeg.toFixed(1)}° {now.earth.visible ? "✓" : "✗"}</dd>
            <dt>Earth range</dt><dd>{(now.earth.rangeKm / 1000).toFixed(0)} ×10³ km</dd>
            {check && (
              <>
                <dt>Check</dt>
                <dd>
                  {check.earthUp ? "Earth up" : "Earth down"} · {check.sunUp ? "Sun up" : "Sun down"}
                </dd>
              </>
            )}
            {advanced && eph && (
              <>
                <dt>Sunlit window</dt><dd>{(eph.summary.sunlitFraction * 100).toFixed(0)}%</dd>
                <dt>Earth in view</dt><dd>{(eph.summary.earthVisibleFraction * 100).toFixed(0)}%</dd>
              </>
            )}
          </dl>
        ) : (
          !loading && <p>No ephemeris samples.</p>
        )}
        <p style={{ fontSize: 12, opacity: 0.75 }}>
          {api.mock
            ? "Mock: one fixed Apollo-11 month in fixtures. Set NEXT_PUBLIC_API_URL for any site and 1y/10y windows."
            : "Live API: changing site or window refetches DE440 samples (10y @ 1 day ≈ 3.6k points)."}
        </p>
      </aside>
    </>
  );
}
