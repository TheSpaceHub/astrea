"use client";
/**
 * Surface view of the selected site, opened from the Moon globe:
 *   double-click a yellow site marker  -> floating preview window (live 360° scene),
 *   double-click the preview (or ⤢)     -> smooth expansion to full screen with the
 *                                          full telemetry panel; EXIT / minimise go back.
 * One element is animated between the two layouts, so the WebGL canvas is never remounted.
 *
 * Terrain = the repo's DEMs for the site (+ procedural micro-relief below their resolution);
 * Sun/Earth = ephemeris samples for the site. Arriving from Plan a launch plays the touchdown.
 */
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { CommsRouteResponse, EphemerisResponse } from "@lunar/contracts";
import type { SiteTerrain } from "@lunar/scene3d";
import {
  createDeviceOrientationSource,
  createPointerSource,
  Starfield,
  type PoseSource,
} from "@lunar/firstperson";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { clampStepMinutes } from "@/lib/time-range";
import { isoUtc } from "@/lib/mission-store";
import { loadSiteTerrain } from "@/lib/lunar-terrain";
import { fmtSigned, isForSite, modelEphemeris, nearestIndex } from "@/lib/surface-telemetry";
import { FirstPersonView, SurfaceWorld, TouchdownDust } from "@/components/scenes";
import { SurfaceTelemetry } from "@/components/SurfaceTelemetry";
import { TimeSlider } from "@/components/TimeSlider";
import styles from "@/app/explore/explore.module.css";

type Landing = "none" | "waiting" | "dust";
const DUST_S = 3.2;
/** Observer height: astronaut eye level standing on the lunar surface. */
export const SURFACE_EYE_HEIGHT_M = 2.2;

/** Mounted once in the root layout; shows the viewer whenever app state asks for it. */
export function SurfaceViewerHost() {
  const { surfaceMode, site } = useAppState();
  if (!surfaceMode) return null;
  return <SurfaceViewer key={`${site.latDeg},${site.lonDeg}`} />;
}

const DAY_MS = 86_400_000;
const BASE_STEP_MIN = 60;

/**
 * Ephemeris window around the viewing time: the surface stay when the viewing time is inside it,
 * otherwise the two weeks centred on the viewing time's day.
 */
function windowFor(viewUtc: string, stayStartUtc: string, stayEndUtc: string): { startUtc: string; endUtc: string } {
  const v = Date.parse(viewUtc);
  if (v >= Date.parse(stayStartUtc) && v <= Date.parse(stayEndUtc)) return { startUtc: stayStartUtc, endUtc: stayEndUtc };
  const day = Math.floor(v / DAY_MS) * DAY_MS;
  return { startUtc: isoUtc(day - 7 * DAY_MS), endUtc: isoUtc(day + 7 * DAY_MS) };
}

function SurfaceViewer() {
  const router = useRouter();
  const pathname = usePathname();
  const {
    site, viewUtc, setViewUtc, stay, timeline,
    landingPending, setLandingPending, surfaceMode, setSurfaceMode,
  } = useAppState();
  const mode = surfaceMode ?? "pip";
  const viewport = useRef<HTMLDivElement>(null);
  // Anchor the ephemeris window when the viewer opens (or when stay changes) so scrubbing
  // the time slider never shifts startUtc/endUtc and never triggers a blank reload.
  const anchorViewUtcRef = useRef(viewUtc);
  const { startUtc, endUtc } = useMemo(
    () => windowFor(anchorViewUtcRef.current, stay.arrivalUtc, stay.surfaceEndUtc),
    [stay.arrivalUtc, stay.surfaceEndUtc],
  );
  const [rawEph, setRawEph] = useState<EphemerisResponse | null>(null);
  const [ephFailed, setEphFailed] = useState(false);
  const [localUtc, setLocalUtc] = useState(viewUtc);
  const commitTimerRef = useRef<number | null>(null);
  const [terrain, setTerrain] = useState<SiteTerrain | null>(null);
  const [terrainError, setTerrainError] = useState<string | null>(null);
  const [source, setSource] = useState<PoseSource | null>(null);
  const [gyroActive, setGyroActive] = useState(false);
  const [gyroError, setGyroError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const activeSourceRef = useRef<PoseSource | null>(null);
  const autoGyroTriedRef = useRef(false);
  const gyroAttemptIdRef = useRef(0);
  const [landing, setLanding] = useState<Landing>("none");
  const [skyGuides, setSkyGuides] = useState(true);
  const arrivalApplied = useRef(false);
  const step = clampStepMinutes(startUtc, endUtc, BASE_STEP_MIN);

  useEffect(() => {
    let cancelled = false;
    setRawEph(null);
    setEphFailed(false);
    api
      .ephemeris({ site: { latDeg: site.latDeg, lonDeg: site.lonDeg }, startUtc, endUtc, stepMinutes: step, useTerrain: !api.mock })
      .then((e) => { if (!cancelled) setRawEph(e); })
      .catch((e) => { console.warn(e); if (!cancelled) setEphFailed(true); });
    return () => { cancelled = true; };
  }, [site.latDeg, site.lonDeg, startUtc, endUtc, step]);

  // Always keep a fast local moon-centric ephemeris ready immediately so the slider and sky
  // never block or go black while the DE440 backend responds.
  const localModelEph = useMemo(
    () => modelEphemeris(site, startUtc, endUtc, step),
    [site, startUtc, endUtc, step],
  );
  const { eph, ephSource } = useMemo(() => {
    if (rawEph && isForSite(rawEph, site)) return { eph: rawEph, ephSource: api.mock ? "contract fixture" : "API (DE440)" };
    if (rawEph || ephFailed) return { eph: localModelEph, ephSource: "repo model (moon-centric)" };
    return { eph: localModelEph, ephSource: "repo model (loading DE440…)" };
  }, [rawEph, ephFailed, site, localModelEph]);

  useEffect(() => {
    let cancelled = false;
    loadSiteTerrain(site)
      .then((t) => { if (!cancelled) setTerrain(t); })
      .catch((e) => { console.error(e); if (!cancelled) setTerrainError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [site]);

  // Drag-to-look is live by default; user can switch to phone gyroscope/gimbal in full screen.
  useEffect(() => {
    const s = createPointerSource(() => viewport.current, SURFACE_EYE_HEIGHT_M, 0, -3);
    let alive = true;
    s.start().then(() => {
      if (!alive) {
        s.stop();
        return;
      }
      activeSourceRef.current = s;
      setSource(s);
    });
    return () => {
      alive = false;
      activeSourceRef.current?.stop();
      activeSourceRef.current = null;
    };
  }, []);

  // Keep localUtc in sync with external viewUtc updates (e.g. touchdown landing).
  useEffect(() => {
    setLocalUtc(viewUtc);
  }, [viewUtc]);

  const scrubRafRef = useRef<number | null>(null);
  const pendingUtcRef = useRef<string | null>(null);

  useEffect(() => () => {
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
    if (scrubRafRef.current !== null) window.cancelAnimationFrame(scrubRafRef.current);
  }, []);

  const samples = eph.samples;
  const n = samples.length;
  // The sample shown is the one nearest the local scrub time (1 update per animation frame).
  const i = n ? (nearestIndex(samples, localUtc) ?? 0) : 0;
  const sample = samples[i] ?? null;

  // Earth contact route for the shown instant (rounded to 10 min, so scrubbing asks rarely) and speed.
  const [speedKmh, setSpeedKmh] = useState(4);
  const [comms, setComms] = useState<CommsRouteResponse | null>(null);
  const [commsLoading, setCommsLoading] = useState(false);
  const [commsError, setCommsError] = useState<string | null>(null);
  const commsUtc = sample
    ? new Date(Math.round(Date.parse(sample.utc) / 600_000) * 600_000).toISOString().replace(/\.\d{3}Z$/, "Z")
    : null;
  useEffect(() => {
    if (!commsUtc) return;
    let alive = true;
    setCommsLoading(true);
    const timer = window.setTimeout(() => {
      api
        .commsRoute({ site: { latDeg: site.latDeg, lonDeg: site.lonDeg }, utc: commsUtc, speedKmh })
        .then((r) => {
          if (!alive) return;
          setComms(r);
          setCommsError(null);
        })
        .catch((e) => {
          if (!alive) return;
          setComms(null);
          setCommsError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => alive && setCommsLoading(false));
    }, 350);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [site.latDeg, site.lonDeg, commsUtc, speedKmh]);
  const commsRoute = comms?.best && !comms.earthUpNow ? { path: comms.best.path, headingDeg: comms.best.headingDeg } : null;

  const setTimeIndex = (k: number) => {
    const s = samples[Math.max(0, Math.min(n - 1, k))];
    if (!s) return;
    pendingUtcRef.current = s.utc;
    if (scrubRafRef.current === null) {
      scrubRafRef.current = window.requestAnimationFrame(() => {
        scrubRafRef.current = null;
        if (pendingUtcRef.current !== null) {
          setLocalUtc(pendingUtcRef.current);
        }
      });
    }
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
    commitTimerRef.current = window.setTimeout(() => {
      commitTimerRef.current = null;
      setViewUtc(s.utc);
    }, 120);
  };

  // On opening: face the Sun (or Earth when the Sun is down). The viewing time is the app's and is
  // never changed here.
  const aimed = useRef(false);
  useEffect(() => {
    if (aimed.current || !source || !sample || landing !== "none") return;
    aimed.current = true;
    const body = sample.sun.visible ? sample.sun : sample.earth;
    source.lookAt?.(body.azDeg, Math.min(10, Math.max(-12, body.elDeg * 0.4 - 8)));
  }, [source, sample, landing]);

  // Arrival from Plan a launch: hold a dust veil until ground and sky are ready.
  useEffect(() => {
    if (!landingPending) return;
    setLandingPending(false);
    arrivalApplied.current = false;
    aimed.current = true;
    setLanding("waiting");
  }, [landingPending, setLandingPending]);

  // Touchdown: look at the landing instant.
  useEffect(() => {
    if (landing !== "waiting" || arrivalApplied.current) return;
    arrivalApplied.current = true;
    setViewUtc(timeline.landingUtc);
  }, [landing, timeline.landingUtc, setViewUtc]);

  useEffect(() => {
    if (landing !== "waiting" || !terrain || !sample || !source || !arrivalApplied.current) return;
    const body = sample.sun.visible ? sample.sun : sample.earth;
    source.lookAt?.(body.azDeg, Math.min(10, Math.max(-12, body.elDeg * 0.4 - 8)));
    setLanding("dust");
  }, [landing, terrain, sample, source]);

  // Esc closes the viewer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSurfaceMode(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setSurfaceMode]);

  function backToGlobe() {
    setSurfaceMode(null);
    if (pathname !== "/") router.push("/");
  }

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 760px), (max-height: 500px) and (pointer: coarse)");
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  function aimAtSkyTarget(targetSource: PoseSource | null) {
    if (!targetSource || !sample) return;
    const body = sample.sun.visible ? sample.sun : sample.earth;
    targetSource.lookAt?.(body.azDeg, Math.min(10, Math.max(-12, body.elDeg * 0.4 - 8)));
  }

  async function disableGyroToPointer() {
    gyroAttemptIdRef.current += 1;
    activeSourceRef.current?.stop();
    const pointer = createPointerSource(() => viewport.current, SURFACE_EYE_HEIGHT_M, 0, -3);
    await pointer.start();
    aimAtSkyTarget(pointer);
    activeSourceRef.current = pointer;
    setSource(pointer);
    setGyroActive(false);
  }

  async function enableGyro(silent = false) {
    const attemptId = ++gyroAttemptIdRef.current;
    setGyroError(null);
    const gyro = createDeviceOrientationSource(SURFACE_EYE_HEIGHT_M);
    try {
      await gyro.start();
      if (attemptId !== gyroAttemptIdRef.current) {
        gyro.stop();
        return;
      }
      activeSourceRef.current?.stop();
      aimAtSkyTarget(gyro);
      activeSourceRef.current = gyro;
      setSource(gyro);
      setGyroActive(true);
    } catch (e) {
      gyro.stop();
      if (!silent) {
        setGyroError(e instanceof Error ? e.message : "Could not enable motion sensors.");
      }
    }
  }

  async function toggleGyro() {
    if (gyroActive) {
      setGyroError(null);
      await disableGyroToPointer();
      return;
    }
    await enableGyro(false);
  }

  function enterFullMode() {
    setSurfaceMode("full");
    if (isMobile) {
      autoGyroTriedRef.current = true;
      void enableGyro(true);
    }
  }

  // On mobile, request gyroscope by default as soon as full-screen first-person mode is entered,
  // falling back silently to touch drag if unavailable or denied.
  useEffect(() => {
    if (mode !== "full") {
      autoGyroTriedRef.current = false;
      if (gyroActive) void disableGyroToPointer();
      return;
    }
    if (isMobile && !gyroActive && !autoGyroTriedRef.current) {
      autoGyroTriedRef.current = true;
      void enableGyro(true);
    }
  }, [mode, isMobile, gyroActive]);

  const veil = landing === "waiting" ? styles.veilHold : landing === "dust" ? styles.veilClear : null;
  const full = mode === "full";

  return (
    <div
      className={`${styles.viewer} ${full ? styles.viewerFull : styles.viewerPip}`}
      onDoubleClick={full ? undefined : enterFullMode}
      role="dialog"
      aria-label={`Surface view · ${site.name}`}
    >
      <div ref={viewport} className={styles.viewport}>
        {source && (
          <FirstPersonView source={source}>
            <Suspense fallback={null}>
              <Starfield daylight={Boolean(sample && sample.sun.elDeg > -0.27)} sunElDeg={sample?.sun.elDeg} />
            </Suspense>
            <SurfaceWorld
              sample={sample} samples={samples} siteId={site.id} siteLatDeg={site.latDeg} siteLonDeg={site.lonDeg}
              terrain={terrain} surveyMesh={false} skyGuides={skyGuides} commsRoute={commsRoute}
            />
            {landing === "dust" && <TouchdownDust durationS={DUST_S} eyeHeightM={SURFACE_EYE_HEIGHT_M} />}
          </FirstPersonView>
        )}
        {!terrain && (
          <div className={styles.loading}>{terrainError ?? `Loading terrain · ${site.name}…`}</div>
        )}
      </div>

      {!full && (
        <>
          <header className={styles.pipHead} onDoubleClick={(e) => e.stopPropagation()}>
            <div className={styles.pipTitle}>
              <strong>{site.name}</strong>
              <span>{fmtSigned(site.latDeg, 3)} lat · {fmtSigned(site.lonDeg, 3)} lon · eye {SURFACE_EYE_HEIGHT_M} m</span>
            </div>
            <button type="button" className={styles.iconBtn} onClick={enterFullMode} title="Expand to full screen" aria-label="Expand to full screen">⤢</button>
            <button type="button" className={styles.iconBtn} onClick={() => setSurfaceMode(null)} title="Close" aria-label="Close">×</button>
          </header>
          {sample && (
            <footer className={styles.pipFoot}>
              <span><b>SUN</b> {fmtSigned(sample.sun.elDeg)} · az {sample.sun.azDeg.toFixed(0)}°</span>
              <span><b>EARTH</b> {fmtSigned(sample.earth.elDeg)} · az {sample.earth.azDeg.toFixed(0)}°</span>
              <span className={styles.hint}>Drag to look · tap ⤢ to expand</span>
            </footer>
          )}
        </>
      )}

      {full && (
        <>
          {!isMobile && eph && sample && (
            <SurfaceTelemetry
              site={site} eph={eph} index={i} onJump={setTimeIndex}
              ephemerisSource={ephSource} terrainSource={terrain?.label ?? terrainError}
              skyGuides={skyGuides} onSkyGuides={setSkyGuides}
              comms={comms} commsLoading={commsLoading} commsError={commsError}
              speedKmh={speedKmh} onSpeedKmh={setSpeedKmh}
            />
          )}
          {(
            <div className={styles.timebar}>
              <TimeSlider index={i} count={n} utc={sample?.utc} compact={isMobile} onChange={setTimeIndex} />
            </div>
          )}
          <div className={`${styles.fullActions} ${isMobile ? styles.fullActionsMobile : ""}`}>
            <button type="button" className={styles.exit} onClick={backToGlobe} aria-label="Back" title="Back">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M19 12H5M11 6l-6 6 6 6" />
              </svg>
            </button>
            {isMobile && (
              <button
                type="button"
                className={`${styles.exit} ${settingsOpen ? styles.actionActive : ""}`}
                onClick={() => setSettingsOpen((v) => !v)}
                aria-expanded={settingsOpen}
                aria-label="Settings"
                title="Settings"
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
              </button>
            )}
          </div>
          {isMobile && settingsOpen && (
            <div className={styles.settingsMenu} role="menu" aria-label="Viewer settings">
              <button
                type="button"
                className={styles.settingsRow}
                onClick={() => { void toggleGyro(); }}
                aria-pressed={gyroActive}
              >
                <span>Gimbal (Gyro)</span>
                <span className={gyroActive ? styles.settingsOn : styles.settingsOff}>{gyroActive ? "ON" : "OFF"}</span>
              </button>
              <button
                type="button"
                className={styles.settingsRow}
                onClick={() => { aimAtSkyTarget(source); setSettingsOpen(false); }}
              >
                <span>Recenter view</span>
                <span className={styles.settingsHint}>↺</span>
              </button>
              <button
                type="button"
                className={styles.settingsRow}
                onClick={() => setSkyGuides((v) => !v)}
                aria-pressed={skyGuides}
              >
                <span>Sky guides</span>
                <span className={skyGuides ? styles.settingsOn : styles.settingsOff}>{skyGuides ? "ON" : "OFF"}</span>
              </button>
            </div>
          )}
          {gyroError && (
            <div className={styles.gyroToast} role="status">
              <span>{gyroError}</span>
              <button type="button" onClick={() => setGyroError(null)} aria-label="Dismiss">×</button>
            </div>
          )}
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
