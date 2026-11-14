"use client";
/**
 * Stand on the Moon: first-person view at the selected site.
 * Terrain = the repo's DEMs for that site; Sun/Earth = ephemeris samples for that site.
 * Arriving from Plan a launch plays the touchdown: a regolith cloud that clears in ~3 s.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sites, siteById } from "@lunar/catalog";
import type { EphemerisResponse } from "@lunar/contracts";
import type { SiteTerrain } from "@lunar/scene3d";
import { createDeviceOrientationSource, createPointerSource, Starfield, type PoseSource } from "@lunar/firstperson";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { clampStepMinutes } from "@/lib/time-range";
import { loadSiteTerrain } from "@/lib/lunar-terrain";
import { isForSite, modelEphemeris, nearestIndex } from "@/lib/surface-telemetry";
import { FirstPersonView, SurfaceWorld, TouchdownDust } from "@/components/scenes";
import { SurfaceTelemetry } from "@/components/SurfaceTelemetry";
import { TimeSlider } from "@/components/TimeSlider";
import { TimeRangeControls } from "@/components/TimeRangeControls";
import styles from "./explore.module.css";

type Landing = "none" | "waiting" | "dust";
const DUST_S = 3.2;

export default function ExplorePage() {
  const {
    siteId, timeIndex, setTimeIndex, startUtc, endUtc, stepMinutes, landingPending, setLandingPending, arrivalUtc,
  } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const viewport = useRef<HTMLDivElement>(null);
  const [rawEph, setRawEph] = useState<EphemerisResponse | null>(null);
  const [ephFailed, setEphFailed] = useState(false);
  const [terrain, setTerrain] = useState<SiteTerrain | null>(null);
  const [terrainError, setTerrainError] = useState<string | null>(null);
  const [source, setSource] = useState<PoseSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [landing, setLanding] = useState<Landing>("none");
  const [surveyMesh, setSurveyMesh] = useState(true);
  const [skyGuides, setSkyGuides] = useState(true);
  const arrivalApplied = useRef(false);

  const step = clampStepMinutes(startUtc, endUtc, stepMinutes);

  useEffect(() => {
    let cancelled = false;
    setRawEph(null);
    setEphFailed(false);
    api
      .ephemeris({ site: { latDeg: site.latDeg, lonDeg: site.lonDeg }, startUtc, endUtc, stepMinutes: step, useTerrain: !api.mock })
      .then((e) => { if (!cancelled) setRawEph(e); })
      .catch((e) => { console.error(e); if (!cancelled) setEphFailed(true); });
    return () => { cancelled = true; };
  }, [site.latDeg, site.lonDeg, startUtc, endUtc, step]);

  // The mock fixtures are one Apollo 11 month. For any other site, answer the same window with
  // the repo's moon-centric model instead of showing another site's sky.
  const { eph, ephSource } = useMemo(() => {
    if (rawEph && isForSite(rawEph, site)) {
      return { eph: rawEph, ephSource: api.mock ? "contract fixture" : "API (DE440)" };
    }
    if (rawEph || ephFailed) {
      return { eph: modelEphemeris(site, startUtc, endUtc, step), ephSource: "repo model (moon-centric)" };
    }
    return { eph: null, ephSource: "loading…" };
  }, [rawEph, ephFailed, site, startUtc, endUtc, step]);

  useEffect(() => {
    let cancelled = false;
    setTerrain(null);
    setTerrainError(null);
    loadSiteTerrain(site)
      .then((t) => { if (!cancelled) setTerrain(t); })
      .catch((e) => { console.error(e); if (!cancelled) setTerrainError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [site]);

  useEffect(() => () => source?.stop(), [source]);

  const samples = eph?.samples ?? [];
  const n = samples.length;
  const i = n ? Math.min(timeIndex, n - 1) : 0;
  const sample = samples[i] ?? null;
  const isTouch = useMemo(() => typeof window !== "undefined" && "ontouchstart" in window, []);

  const startPointer = useCallback(async () => {
    const s = createPointerSource(() => viewport.current);
    await s.start();
    setSource(s);
    return s;
  }, []);

  async function start() {
    try {
      if (isTouch) {
        const s = createDeviceOrientationSource();
        await s.start();
        setSource(s);
      } else {
        await startPointer();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function exit() {
    source?.stop();
    setSource(null);
    setLanding("none");
  }

  // Arrival from Plan a launch (app state, or ?landing=1 on a direct link).
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("landing") === "1";
    if (!landingPending && !fromUrl) return;
    setLandingPending(false);
    arrivalApplied.current = false;
    if (fromUrl) window.history.replaceState(null, "", "/explore");
    setLanding("waiting");
    startPointer().catch((e) => setError(e instanceof Error ? e.message : String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Put the timeline at the trajectory's arrival time when it falls inside the window.
  useEffect(() => {
    if (landing !== "waiting" || arrivalApplied.current || !n) return;
    arrivalApplied.current = true;
    const idx = arrivalUtc ? nearestIndex(samples, arrivalUtc) : null;
    if (idx !== null) setTimeIndex(idx);
  }, [landing, n, samples, arrivalUtc, setTimeIndex]);

  // Touchdown once the ground and the sky are ready: face the Sun (or Earth at night), raise dust.
  useEffect(() => {
    if (landing !== "waiting" || !terrain || !sample || !source || !arrivalApplied.current) return;
    const body = sample.sun.visible ? sample.sun : sample.earth;
    source.lookAt?.(body.azDeg, Math.min(12, Math.max(2, body.elDeg * 0.5)));
    setLanding("dust");
  }, [landing, terrain, sample, source]);

  const veil = landing === "waiting" ? styles.veilHold : landing === "dust" ? styles.veilClear : null;

  return (
    <div className={`stage ${styles.root}`}>
      <div ref={viewport} className={styles.viewport}>
        {source ? (
          <FirstPersonView source={source}>
            <Starfield />
            <SurfaceWorld
              sample={sample} samples={samples} siteId={site.id} siteLatDeg={site.latDeg} siteLonDeg={site.lonDeg}
              terrain={terrain} surveyMesh={surveyMesh} skyGuides={skyGuides}
            />
            {landing === "dust" && <TouchdownDust durationS={DUST_S} />}
          </FirstPersonView>
        ) : (
          <div className={styles.welcome}>
            <span className={styles.eyebrow}>Stand on the Moon</span>
            <h2>{site.name}</h2>
            <p className={styles.coordsLine}>
              {site.latDeg.toFixed(3)}° lat · {site.lonDeg.toFixed(3)}° lon · {terrain ? terrain.label : terrainError ?? "loading terrain…"}
            </p>
            <TimeRangeControls />
            <TimeSlider index={i} count={n} utc={sample?.utc} onChange={setTimeIndex} />
            <p>{isTouch ? "Hold your phone up and turn around." : "Drag to look around."} Same site and window as Sites.</p>
            <button className={styles.primary} onClick={start}>Start</button>
            {error && <p className={styles.error}>{error}</p>}
          </div>
        )}
      </div>

      {source && (
        <>
          {eph && sample && (
            <SurfaceTelemetry
              site={site} eph={eph} index={i} onJump={setTimeIndex}
              ephemerisSource={ephSource} terrainSource={terrain?.label ?? terrainError}
              surveyMesh={surveyMesh} onSurveyMesh={setSurveyMesh} skyGuides={skyGuides} onSkyGuides={setSkyGuides}
            />
          )}
          <div className={styles.timebar}>
            <TimeSlider index={i} count={n} utc={sample?.utc} onChange={setTimeIndex} />
          </div>
          <button className={styles.exit} onClick={exit}>Exit</button>
        </>
      )}

      {veil && (
        <div
          className={`${styles.veil} ${veil}`}
          style={{ animationDuration: `${DUST_S}s` }}
          onAnimationEnd={() => setLanding("none")}
          aria-hidden
        >
          <span>{landing === "waiting" ? `Touchdown · ${site.name}` : ""}</span>
        </div>
      )}
    </div>
  );
}
