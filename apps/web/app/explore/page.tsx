"use client";
/** Phone view: look around from the surface. Owner: W5. Scene content comes from W2's SurfaceWorld. */
import { useEffect, useMemo, useRef, useState } from "react";
import { sites, siteById } from "@lunar/catalog";
import type { EphemerisSample } from "@lunar/contracts";
import { createDeviceOrientationSource, createPointerSource, Starfield, type PoseSource } from "@lunar/firstperson";
import { useAppState } from "@/lib/app-state";
import { FirstPersonView, SurfaceWorld } from "@/components/scenes";
import styles from "./gyro-controls.module.css";

const SYNODIC_MONTH_DAYS = 29.530589;
const J2000_MS = Date.UTC(2000, 0, 1, 12);
const DAY_MS = 86_400_000;

/** Real-time demo ephemeris; mirrors the API's current placeholder model. */
function liveSample(latDeg: number, lonDeg: number, now: Date): EphemerisSample {
  const days = (now.getTime() - J2000_MS) / DAY_MS;
  const phase = (2 * Math.PI * (((days % SYNODIC_MONTH_DAYS) + SYNODIC_MONTH_DAYS) % SYNODIC_MONTH_DAYS)) / SYNODIC_MONTH_DAYS;
  const colat = ((90 - Math.abs(latDeg)) * Math.PI) / 180;
  const sunEl = (Math.asin(Math.sin(colat) * Math.cos(phase)) * 180) / Math.PI + 1.54 * Math.sin((2 * Math.PI * days) / 346.6);
  const sunAz = ((phase * 180) / Math.PI) % 360;
  const earthEl = (90 - Math.abs(latDeg)) * Math.cos((lonDeg * Math.PI) / 180) + 6.7 * Math.sin((2 * Math.PI * days) / 27.21);
  const earthAz = (360 - lonDeg + 7.9 * Math.sin((2 * Math.PI * days) / 27.55) + 360) % 360;
  return {
    utc: now.toISOString().replace(".000Z", "Z"),
    sun: { azDeg: sunAz, elDeg: sunEl, rangeKm: 149_597_870.7, visible: sunEl > 0 },
    earth: { azDeg: earthAz, elDeg: earthEl, rangeKm: 384_400, visible: earthEl > 0 },
  };
}

export default function ExplorePage() {
  const { siteId } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const stage = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => new Date());
  const skySample = useMemo(() => liveSample(site.latDeg, site.lonDeg, now), [site.latDeg, site.lonDeg, now]);
  const sunAngles = skySample.sun;
  const earthAngles = skySample.earth;
  const [source, setSource] = useState<PoseSource | null>(null);
  const [site04Elevations, setSite04Elevations] = useState<Float32Array | null>(null);
  const [site04OuterElevations, setSite04OuterElevations] = useState<Float32Array | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isTouch, setIsTouch] = useState(false);
  const [isStarting, setIsStarting] = useState(false);

  useEffect(() => {
    setIsTouch("ontouchstart" in window || navigator.maxTouchPoints > 0);
  }, []);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (site.id !== "esqueleton-point") {
      setSite04Elevations(null);
      setSite04OuterElevations(null);
      return;
    }
    let cancelled = false;
    Promise.all([
      fetch("/textures/moon-site04/site04-dem.f32"),
      fetch("/textures/moon-site04/site04-dem-outer.f32"),
    ])
      .then(async ([innerResponse, outerResponse]) => {
        if (!innerResponse.ok || !outerResponse.ok) throw new Error("Site 04 terrain data failed to load");
        const [innerBuffer, outerBuffer] = await Promise.all([innerResponse.arrayBuffer(), outerResponse.arrayBuffer()]);
        if (!cancelled) {
          setSite04Elevations(new Float32Array(innerBuffer));
          setSite04OuterElevations(new Float32Array(outerBuffer));
        }
      })
      .catch(console.error);
    return () => { cancelled = true; };
  }, [site.id]);
  useEffect(() => () => source?.stop(), [source]);

  async function start(useMotion: boolean) {
    const initialElevation = Math.max(-5, Math.min(20, sunAngles.elDeg));
    const s = useMotion
      ? createDeviceOrientationSource()
      : createPointerSource(() => stage.current, 1.7, sunAngles.azDeg, initialElevation);
    if (useMotion) s.lookAt?.(sunAngles.azDeg, initialElevation);
    setError(null);
    setIsStarting(true);
    try {
      await s.start(); // must run inside this tap: browsers only grant sensors on a user gesture
      setSource(s);
    } catch (e) {
      s.stop();
      const message = e instanceof Error ? e.message : String(e);
      setError(
        message.includes("HTTPS")
          ? "El giroscopio necesita una conexión HTTPS segura. Abre la preview segura del proyecto o usa una red privada para probar el certificado local."
          : message.toLowerCase().includes("permission")
            ? "No se concedió el permiso de movimiento. Revisa los permisos de este sitio en el navegador y vuelve a intentarlo."
            : message.toLowerCase().includes("does not support")
              ? "Este navegador no ofrece acceso a la orientación del móvil. Puedes explorar usando el control táctil."
              : message,
      );
    } finally {
      setIsStarting(false);
    }
  }

  function stop() {
    source?.stop();
    setSource(null);
  }

  async function useTouchControl() {
    const pointerSource = createPointerSource(() => stage.current, 1.7, sunAngles.azDeg, Math.max(-5, Math.min(20, sunAngles.elDeg)));
    await pointerSource.start();
    source?.stop();
    setSource(pointerSource);
  }

  return (
    <div className={`stage ${styles.exploreStage}`} ref={stage}>
      {source ? (
        <>
          <FirstPersonView source={source}>
            <Starfield />
            <SurfaceWorld sample={skySample} siteId={site.id} siteLatDeg={site.latDeg} siteLonDeg={site.lonDeg} site04Elevations={site04Elevations} site04OuterElevations={site04OuterElevations} />
          </FirstPersonView>
          <div className={styles.activeControls}>
            <span className={styles.activeStatus} role="status" aria-live="polite">
              {source.kind === "device-orientation" ? "Movimiento del móvil activo" : "Control táctil activo"}
              {" · "}{now.toISOString().slice(11, 19)} UTC
            </span>
            <div className={styles.activeActions}>
              {isTouch && source.kind === "device-orientation" && (
                <button className={styles.secondaryButton} onClick={useTouchControl}>
                  Mirar con el dedo
                </button>
              )}
              <button className={styles.stopButton} onClick={stop}>Salir de la vista</button>
            </div>
          </div>
          <div className={styles.targetControls} aria-label="Centrar la vista">
            <button className={styles.secondaryButton} onClick={() => source.lookAt?.(0, -45)}>Suelo lunar</button>
            <button className={styles.secondaryButton} onClick={() => source.lookAt?.(sunAngles.azDeg, Math.max(2, sunAngles.elDeg))}>Sol</button>
            <button className={styles.secondaryButton} onClick={() => source.lookAt?.(earthAngles.azDeg, Math.max(2, earthAngles.elDeg))}>Tierra</button>
          </div>
        </>
      ) : (
        <div className={styles.setup}>
          <span className={styles.eyebrow}>VISTA DESDE LA LUNA · {site.name}</span>
          <h2>Mira alrededor</h2>
          <p>
            {isTouch
              ? "Activa el giroscopio y mueve el móvil para mirar el cielo desde la superficie lunar."
              : "En un móvil, activa el giroscopio. En este ordenador puedes arrastrar para mirar alrededor."}
          </p>
          <button
            className={styles.primaryButton}
            onClick={() => start(isTouch)}
            disabled={isStarting}
          >
            {isStarting ? "Conectando…" : isTouch ? "Activar giroscopio" : "Explorar con el ratón"}
          </button>
          {isTouch && (
            <button
              className={styles.secondaryButton}
              onClick={() => start(false)}
              disabled={isStarting}
            >
              Usar control táctil
            </button>
          )}
          {error && <p className={styles.error} role="alert">{error}</p>}
          {isTouch && (
            <p className={styles.hint}>
              El navegador puede pedir permiso de movimiento. El giroscopio requiere HTTPS.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
