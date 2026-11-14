"use client";
/** Home: rotatable Moon, pick a site, see Sun/Earth metrics. Owner: W1 (page) + W2 (scene). */
import { useEffect, useState } from "react";
import { sites, siteById } from "@lunar/catalog";
import type { BodiesResponse, EphemerisResponse } from "@lunar/contracts";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { SpaceScene } from "@/components/scenes";
import { VehicleSelectorTrigger } from "@/components/VehicleSelectorModal";

const START = "2027-03-01T00:00:00Z";
const END = "2027-03-30T00:00:00Z";

export default function HomePage() {
  const { siteId, setSiteId, advanced } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const [bodies, setBodies] = useState<BodiesResponse | null>(null);
  const [eph, setEph] = useState<EphemerisResponse | null>(null);

  useEffect(() => {
    api.bodies({ utc: [START] }).then(setBodies).catch(console.error);
  }, []);
  useEffect(() => {
    setEph(null);
    api
      .ephemeris({ site: { latDeg: site.latDeg, lonDeg: site.lonDeg }, startUtc: START, endUtc: END, stepMinutes: 720 })
      .then(setEph)
      .catch(console.error);
  }, [site.latDeg, site.lonDeg]);

  const now = eph?.samples[0];
  return (
    <>
      <div className="stage">
        <SpaceScene bodies={bodies} sites={sites} selectedSiteId={site.id} onSelectSite={setSiteId} focus="moon" />
      </div>
      <aside className="panel">
        <VehicleSelectorTrigger />
        <h2>Landing site</h2>
        <select value={site.id} onChange={(e) => setSiteId(e.target.value)} style={{ width: "100%", marginBottom: 12 }}>
          {sites.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <dl>
          <dt>Latitude</dt><dd>{site.latDeg.toFixed(3)}°</dd>
          <dt>Longitude</dt><dd>{site.lonDeg.toFixed(3)}°</dd>
        </dl>
        <h2>Sun and Earth</h2>
        {eph && now ? (
          <dl>
            <dt>Sun elevation</dt><dd>{now.sun.elDeg.toFixed(1)}°</dd>
            <dt>Earth elevation</dt><dd>{now.earth.elDeg.toFixed(1)}°</dd>
            <dt>Sunlit</dt><dd>{(eph.summary.sunlitFraction * 100).toFixed(0)}%</dd>
            <dt>Earth in view</dt><dd>{(eph.summary.earthVisibleFraction * 100).toFixed(0)}%</dd>
            <dt>Next sunset</dt><dd>{eph.summary.nextSunsetUtc?.slice(0, 16).replace("T", " ") ?? "none in window"}</dd>
            <dt>Next Earthset</dt><dd>{eph.summary.nextEarthsetUtc?.slice(0, 16).replace("T", " ") ?? "none in window"}</dd>
            {advanced && (<><dt>Sun azimuth</dt><dd>{now.sun.azDeg.toFixed(1)}°</dd><dt>Earth azimuth</dt><dd>{now.earth.azDeg.toFixed(1)}°</dd><dt>Samples</dt><dd>{eph.samples.length}</dd></>)}
          </dl>
        ) : (
          <p>Loading…</p>
        )}
      </aside>
    </>
  );
}
