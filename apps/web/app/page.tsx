"use client";
/** Home: Earth/Moon/Sun + date slider that moves space and surface samples together. */
import { useEffect, useMemo, useState } from "react";
import { sites, siteById } from "@lunar/catalog";
import type { BodiesResponse, EphemerisResponse } from "@lunar/contracts";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { SpaceScene } from "@/components/scenes";
import { TimeSlider } from "@/components/TimeSlider";

/** Aligned with packages/contracts/fixtures/ephemeris.request.json for mock mode. */
const START = "2027-03-01T00:00:00Z";
const END = "2027-03-30T00:00:00Z";
const STEP_MIN = 720;

function moonRangeKm(moonPosKm: [number, number, number]) {
  return Math.hypot(moonPosKm[0], moonPosKm[1], moonPosKm[2]);
}

export default function HomePage() {
  const { siteId, setSiteId, advanced, timeIndex, setTimeIndex } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const [bodies, setBodies] = useState<BodiesResponse | null>(null);
  const [eph, setEph] = useState<EphemerisResponse | null>(null);

  useEffect(() => {
    setEph(null);
    setTimeIndex(0);
    let cancelled = false;
    (async () => {
      try {
        const e = await api.ephemeris({
          site: { latDeg: site.latDeg, lonDeg: site.lonDeg },
          startUtc: START,
          endUtc: END,
          stepMinutes: STEP_MIN,
          useTerrain: false,
        });
        if (cancelled) return;
        setEph(e);
        const utc = e.samples.map((s) => s.utc);
        const b = await api.bodies({ utc: utc.length ? utc : [START] });
        if (!cancelled) setBodies(b);
      } catch (err) {
        console.error(err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [site.latDeg, site.lonDeg, setTimeIndex]);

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
        <h2>Landing site</h2>
        <p style={{ fontSize: 13, opacity: 0.8, marginTop: 0 }}>
          Mock check: <strong>Apollo 11</strong> matches the fixtures. Drag the date slider — Moon, Sun direction and surface az/el all move together.
        </p>
        <select value={site.id} onChange={(e) => setSiteId(e.target.value)} style={{ width: "100%", marginBottom: 12 }}>
          {sites.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>

        <TimeSlider
          index={i}
          count={n}
          utc={now?.utc}
          onChange={setTimeIndex}
        />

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
          <p>Loading…</p>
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
          <p>Loading…</p>
        )}
        <p style={{ fontSize: 12, opacity: 0.75 }}>
          <strong>Explore</strong> uses the same date slider (shared). Green = north, red = east.
        </p>
      </aside>
    </>
  );
}
