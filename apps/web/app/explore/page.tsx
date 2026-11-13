"use client";
/** Phone view: look around from the surface. Owner: W5. Scene content comes from W2's SurfaceWorld. */
import { useEffect, useMemo, useRef, useState } from "react";
import { sites, siteById } from "@lunar/catalog";
import type { EphemerisResponse } from "@lunar/contracts";
import { createDeviceOrientationSource, createPointerSource, type PoseSource } from "@lunar/firstperson";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { FirstPersonView, SurfaceWorld } from "@/components/scenes";

export default function ExplorePage() {
  const { siteId } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const stage = useRef<HTMLDivElement>(null);
  const [eph, setEph] = useState<EphemerisResponse | null>(null);
  const [source, setSource] = useState<PoseSource | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .ephemeris({ site: { latDeg: site.latDeg, lonDeg: site.lonDeg }, startUtc: "2027-03-01T00:00:00Z", endUtc: "2027-03-02T00:00:00Z", stepMinutes: 720 })
      .then(setEph)
      .catch(console.error);
  }, [site.latDeg, site.lonDeg]);
  useEffect(() => () => source?.stop(), [source]);

  const isTouch = useMemo(() => typeof window !== "undefined" && "ontouchstart" in window, []);

  async function start() {
    const s = isTouch ? createDeviceOrientationSource() : createPointerSource(() => stage.current);
    try {
      await s.start(); // must run inside this tap: browsers only grant sensors on a user gesture
      setSource(s);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="stage" ref={stage}>
      {source ? (
        <FirstPersonView source={source}>
          <SurfaceWorld sample={eph?.samples[0] ?? null} />
        </FirstPersonView>
      ) : (
        <div style={{ padding: 24 }}>
          <h2>{site.name}</h2>
          <p>{isTouch ? "Hold your phone up and turn around." : "Drag to look around. Open this page on a phone to use its motion sensors."}</p>
          <button onClick={start}>Start</button>
          {error && <p>{error}</p>}
        </div>
      )}
    </div>
  );
}
