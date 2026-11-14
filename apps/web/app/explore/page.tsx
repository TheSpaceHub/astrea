"use client";
/** Surface look-around; date slider shared with Home moves Sun/Earth discs. */
import { useEffect, useMemo, useRef, useState } from "react";
import { sites, siteById } from "@lunar/catalog";
import type { EphemerisResponse } from "@lunar/contracts";
import { createDeviceOrientationSource, createPointerSource, type PoseSource } from "@lunar/firstperson";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { FirstPersonView, SurfaceWorld } from "@/components/scenes";
import { TimeSlider } from "@/components/TimeSlider";

const START = "2027-03-01T00:00:00Z";
const END = "2027-03-30T00:00:00Z";
const STEP_MIN = 720;

export default function ExplorePage() {
  const { siteId, timeIndex, setTimeIndex } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const stage = useRef<HTMLDivElement>(null);
  const [eph, setEph] = useState<EphemerisResponse | null>(null);
  const [source, setSource] = useState<PoseSource | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .ephemeris({
        site: { latDeg: site.latDeg, lonDeg: site.lonDeg },
        startUtc: START,
        endUtc: END,
        stepMinutes: STEP_MIN,
        useTerrain: false,
      })
      .then(setEph)
      .catch(console.error);
  }, [site.latDeg, site.lonDeg]);
  useEffect(() => () => source?.stop(), [source]);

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
            <SurfaceWorld sample={sample} />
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
            }}
          >
            <TimeSlider index={i} count={n} utc={sample?.utc} onChange={setTimeIndex} />
            {sample && (
              <>
                <div><strong>{site.name}</strong></div>
                <div>Sun az {sample.sun.azDeg.toFixed(1)}° · el {sample.sun.elDeg.toFixed(1)}° {sample.sun.visible ? "(up)" : "(down)"}</div>
                <div>Earth az {sample.earth.azDeg.toFixed(1)}° · el {sample.earth.elDeg.toFixed(1)}° {sample.earth.visible ? "(up)" : "(down)"}</div>
                <div style={{ opacity: 0.75, marginTop: 4 }}>Green = north (az 0°). Red = east (az 90°). Yellow = Sun, blue = Earth.</div>
              </>
            )}
          </div>
        </>
      ) : (
        <div style={{ padding: 24, maxWidth: 480 }}>
          <h2>{site.name}</h2>
          <TimeSlider index={i} count={n} utc={sample?.utc} onChange={setTimeIndex} />
          <p>
            {isTouch ? "Hold your phone up and turn around." : "Drag to look around."} The date slider is shared with Home — scrub time, then Start.
          </p>
          <p style={{ fontSize: 13, opacity: 0.8 }}>
            Prefer <strong>Apollo 11</strong> in mock mode. Watch Sun/Earth rise and set as you move the slider.
          </p>
          <button onClick={start}>Start</button>
          {error && <p>{error}</p>}
        </div>
      )}
    </div>
  );
}
