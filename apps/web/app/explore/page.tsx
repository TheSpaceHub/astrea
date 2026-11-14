"use client";
/** Surface view; shared site + time window + slider with Home. */
import { useEffect, useMemo, useRef, useState } from "react";
import { sites, siteById } from "@lunar/catalog";
import type { EphemerisResponse } from "@lunar/contracts";
import { createDeviceOrientationSource, createPointerSource, Starfield, type PoseSource } from "@lunar/firstperson";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { clampStepMinutes } from "@/lib/time-range";
import { FirstPersonView, SurfaceWorld } from "@/components/scenes";
import { TimeSlider } from "@/components/TimeSlider";
import { TimeRangeControls } from "@/components/TimeRangeControls";

export default function ExplorePage() {
  const { siteId, timeIndex, setTimeIndex, startUtc, endUtc, stepMinutes } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const stage = useRef<HTMLDivElement>(null);
  const [eph, setEph] = useState<EphemerisResponse | null>(null);
  const [source, setSource] = useState<PoseSource | null>(null);
  const [apollo17Elevations, setApollo17Elevations] = useState<Float32Array | null>(null);
  const [apollo17OuterElevations, setApollo17OuterElevations] = useState<Float32Array | null>(null);
  const [error, setError] = useState<string | null>(null);

  const step = clampStepMinutes(startUtc, endUtc, stepMinutes);

  useEffect(() => {
    api
      .ephemeris({
        site: { latDeg: site.latDeg, lonDeg: site.lonDeg },
        startUtc,
        endUtc,
        stepMinutes: step,
        useTerrain: !api.mock,
      })
      .then(setEph)
      .catch(console.error);
  }, [site.latDeg, site.lonDeg, startUtc, endUtc, step]);
  useEffect(() => () => source?.stop(), [source]);
  useEffect(() => {
    if (site.id !== "apollo-17") {
      setApollo17Elevations(null);
      setApollo17OuterElevations(null);
      return;
    }
    let cancelled = false;
    Promise.all([
      fetch("/textures/apollo17/apollo17-dem-4km.f32"),
      fetch("/textures/apollo17/apollo17-dem-outer-50km.f32"),
    ])
      .then(async ([near, far]) => {
        if (!near.ok || !far.ok) throw new Error("Apollo 17 terrain tiles failed to load");
        return Promise.all([near.arrayBuffer(), far.arrayBuffer()]);
      })
      .then(([near, far]) => {
        if (!cancelled) {
          setApollo17Elevations(new Float32Array(near));
          setApollo17OuterElevations(new Float32Array(far));
        }
      })
      .catch(console.error);
    return () => { cancelled = true; };
  }, [site.id]);

  const n = eph?.samples.length ?? 0;
  const i = n ? Math.min(timeIndex, n - 1) : 0;
  const sample = eph?.samples[i] ?? null;
  const isTouch = useMemo(() => typeof window !== "undefined" && "ontouchstart" in window, []);

  async function start() {
    const s = isTouch ? createDeviceOrientationSource() : createPointerSource(() => stage.current);
    try {
      await s.start();
      setSource(s);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="stage" ref={stage} style={{ position: "relative" }}>
      {source ? (
        <>
          <FirstPersonView source={source}>
            <Starfield />
            <SurfaceWorld sample={sample} siteId={site.id} siteLatDeg={site.latDeg} siteLonDeg={site.lonDeg} apollo17Elevations={apollo17Elevations} apollo17OuterElevations={apollo17OuterElevations} />
          </FirstPersonView>
          <div
            style={{
              position: "absolute",
              left: 12,
              right: 12,
              bottom: 12,
              padding: "10px 12px",
              background: "rgba(0,0,0,0.75)",
              color: "#eee",
              fontSize: 13,
              lineHeight: 1.45,
              borderRadius: 6,
              maxHeight: "45%",
              overflow: "auto",
            }}
          >
            <TimeSlider index={i} count={n} utc={sample?.utc} onChange={setTimeIndex} />
            {sample && (
              <>
                <div><strong>{site.name}</strong></div>
                <div>Sun az {sample.sun.azDeg.toFixed(1)}° · el {sample.sun.elDeg.toFixed(1)}° {sample.sun.visible ? "(up)" : "(down)"}</div>
                <div>Earth az {sample.earth.azDeg.toFixed(1)}° · el {sample.earth.elDeg.toFixed(1)}° {sample.earth.visible ? "(up)" : "(down)"}</div>
              </>
            )}
          </div>
        </>
      ) : (
        <div style={{ padding: 24, maxWidth: 520 }}>
          <h2>{site.name}</h2>
          <TimeRangeControls />
          <TimeSlider index={i} count={n} utc={sample?.utc} onChange={setTimeIndex} />
          <p>
            {isTouch ? "Hold your phone up and turn around." : "Drag to look around."} Same site/window as Home.
          </p>
          <button onClick={start}>Start</button>
          {error && <p>{error}</p>}
          {api.mock && (
            <p style={{ fontSize: 12, opacity: 0.75 }}>
              Mock fixtures are one Apollo-11 month. For other sites or 10 years, run the API and set NEXT_PUBLIC_API_URL.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
