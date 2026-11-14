"use client";
/** Phone view: look around from the surface and check Sun/Earth az-el. */
import { useEffect, useMemo, useRef, useState } from "react";
import { sites, siteById } from "@lunar/catalog";
import type { EphemerisResponse, EphemerisSample } from "@lunar/contracts";
import { createDeviceOrientationSource, createPointerSource, type PoseSource } from "@lunar/firstperson";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { FirstPersonView, SurfaceWorld } from "@/components/scenes";

function pickCheckSample(eph: EphemerisResponse | null): EphemerisSample | null {
  if (!eph?.samples.length) return null;
  return (
    eph.samples.find((s) => s.sun.visible && s.earth.visible) ??
    eph.samples.find((s) => s.earth.visible || s.sun.visible) ??
    eph.samples[0]
  );
}

export default function ExplorePage() {
  const { siteId } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const stage = useRef<HTMLDivElement>(null);
  const [eph, setEph] = useState<EphemerisResponse | null>(null);
  const [source, setSource] = useState<PoseSource | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .ephemeris({
        site: { latDeg: site.latDeg, lonDeg: site.lonDeg },
        startUtc: "2027-03-15T00:00:00Z",
        endUtc: "2027-03-16T00:00:00Z",
        stepMinutes: 120,
        useTerrain: false,
      })
      .then(setEph)
      .catch(console.error);
  }, [site.latDeg, site.lonDeg]);
  useEffect(() => () => source?.stop(), [source]);

  const sample = useMemo(() => pickCheckSample(eph), [eph]);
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
          {sample && (
            <div
              style={{
                position: "absolute",
                left: 12,
                bottom: 12,
                padding: "10px 12px",
                background: "rgba(0,0,0,0.72)",
                color: "#eee",
                fontSize: 13,
                lineHeight: 1.45,
                borderRadius: 6,
                maxWidth: 320,
              }}
            >
              <div><strong>{site.name}</strong> · {sample.utc.slice(0, 16).replace("T", " ")} UTC</div>
              <div>Sun az {sample.sun.azDeg.toFixed(1)}° · el {sample.sun.elDeg.toFixed(1)}° {sample.sun.visible ? "(up)" : "(down)"}</div>
              <div>Earth az {sample.earth.azDeg.toFixed(1)}° · el {sample.earth.elDeg.toFixed(1)}° {sample.earth.visible ? "(up)" : "(down)"}</div>
              <div style={{ opacity: 0.75, marginTop: 4 }}>Green stick = north (az 0°). Red = east (az 90°). Yellow disc = Sun, blue = Earth.</div>
            </div>
          )}
        </>
      ) : (
        <div style={{ padding: 24 }}>
          <h2>{site.name}</h2>
          <p>
            {isTouch ? "Hold your phone up and turn around." : "Drag to look around."} Use{" "}
            <strong>Apollo 11</strong> with the mock fixtures: Earth ~60° up, Sun also up on 2027-03-15.
          </p>
          <p style={{ fontSize: 13, opacity: 0.8 }}>
            Green axis = north, red = east. Match the yellow (Sun) and blue (Earth) discs to the az/el readout.
          </p>
          <button onClick={start}>Start</button>
          {error && <p>{error}</p>}
        </div>
      )}
    </div>
  );
}
