"use client";
/** Home: rotatable Earth/Moon/Sun, pick a site, check relative positions. */
import { useEffect, useMemo, useState } from "react";
import { sites, siteById } from "@lunar/catalog";
import type { BodiesResponse, EphemerisResponse } from "@lunar/contracts";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { SpaceScene } from "@/components/scenes";

/** Must match packages/contracts/fixtures/ephemeris.request.json when running mock. */
const START = "2027-03-15T00:00:00Z";
const END = "2027-03-16T00:00:00Z";

function moonRangeKm(moonPosKm: [number, number, number]) {
  return Math.hypot(moonPosKm[0], moonPosKm[1], moonPosKm[2]);
}

export default function HomePage() {
  const { siteId, setSiteId, advanced } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const [bodies, setBodies] = useState<BodiesResponse | null>(null);
  const [eph, setEph] = useState<EphemerisResponse | null>(null);
  const [timeIndex, setTimeIndex] = useState(0);

  useEffect(() => {
    api.bodies({ utc: [START, "2027-03-15T12:00:00Z", END, "2027-03-18T00:00:00Z"] }).then(setBodies).catch(console.error);
  }, []);
  useEffect(() => {
    setEph(null);
    api
      .ephemeris({
        site: { latDeg: site.latDeg, lonDeg: site.lonDeg },
        startUtc: START,
        endUtc: END,
        stepMinutes: 120,
        useTerrain: false,
      })
      .then(setEph)
      .catch(console.error);
  }, [site.latDeg, site.lonDeg]);

  const bodySample = bodies?.samples[Math.min(timeIndex, (bodies?.samples.length ?? 1) - 1)];
  const now = eph?.samples[0];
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
          timeIndex={timeIndex}
          sites={sites}
          selectedSiteId={site.id}
          onSelectSite={setSiteId}
          focus="moon"
        />
      </div>
      <aside className="panel">
        <h2>Landing site</h2>
        <p style={{ fontSize: 13, opacity: 0.8, marginTop: 0 }}>
          Mock check: pick <strong>Apollo 11</strong> — fixture is near-side daytime so Earth stays high and the Sun is up.
        </p>
        <select value={site.id} onChange={(e) => setSiteId(e.target.value)} style={{ width: "100%", marginBottom: 12 }}>
          {sites.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <dl>
          <dt>Latitude</dt><dd>{site.latDeg.toFixed(3)}°</dd>
          <dt>Longitude</dt><dd>{site.lonDeg.toFixed(3)}°</dd>
        </dl>

        <h2>Space relative (bodies)</h2>
        {bodies && bodySample ? (
          <>
            <label style={{ display: "block", fontSize: 13, marginBottom: 8 }}>
              Instant {timeIndex + 1}/{bodies.samples.length}
              <input
                type="range"
                min={0}
                max={Math.max(0, bodies.samples.length - 1)}
                value={timeIndex}
                onChange={(e) => setTimeIndex(Number(e.target.value))}
                style={{ width: "100%" }}
              />
              <span style={{ opacity: 0.75 }}>{bodySample.utc.replace("T", " ").replace("Z", " UTC")}</span>
            </label>
            <dl>
              <dt>Moon distance</dt>
              <dd>{(moonRangeKm(bodySample.moonPosKm) / 1000).toFixed(0)} ×10³ km</dd>
              <dt>Yellow ball</dt>
              <dd>Sun direction (scaled)</dd>
              <dt>Grey ball</dt>
              <dd>Moon (real ECI)</dd>
              <dt>Blue ball</dt>
              <dd>Earth at origin</dd>
            </dl>
          </>
        ) : (
          <p>Loading…</p>
        )}

        <h2>From the surface (ephemeris)</h2>
        {eph && now ? (
          <dl>
            <dt>UTC</dt><dd>{now.utc.replace("T", " ").slice(0, 16)}</dd>
            <dt>Sun az / el</dt>
            <dd>{now.sun.azDeg.toFixed(1)}° / {now.sun.elDeg.toFixed(1)}° {now.sun.visible ? "✓" : "✗"}</dd>
            <dt>Earth az / el</dt>
            <dd>{now.earth.azDeg.toFixed(1)}° / {now.earth.elDeg.toFixed(1)}° {now.earth.visible ? "✓" : "✗"}</dd>
            <dt>Earth range</dt><dd>{(now.earth.rangeKm / 1000).toFixed(0)} ×10³ km</dd>
            {check && (
              <>
                <dt>Check</dt>
                <dd>
                  {check.earthUp ? "Earth above horizon" : "Earth below"} ·{" "}
                  {check.sunUp ? "Sun above horizon" : "Sun below"} · Moon~{(check.moonRange / 1000).toFixed(0)}k km
                </dd>
              </>
            )}
            {advanced && (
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
          Open <strong>Explore</strong> to look around: green axis = north (az 0°), red = east (az 90°). Match the discs to az/el.
        </p>
      </aside>
    </>
  );
}
