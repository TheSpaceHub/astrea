"use client";
/** Phone view: look around from the surface. Owner: W5. Scene content comes from W2's SurfaceWorld. */
import { useEffect, useRef, useState } from "react";
import { sites, siteById } from "@lunar/catalog";
import type { EphemerisResponse } from "@lunar/contracts";
import { createDeviceOrientationSource, createPointerSource, Starfield, type PoseSource } from "@lunar/firstperson";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { FirstPersonView, SurfaceWorld } from "@/components/scenes";
import styles from "./gyro-controls.module.css";

export default function ExplorePage() {
  const { siteId } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const stage = useRef<HTMLDivElement>(null);
  const [eph, setEph] = useState<EphemerisResponse | null>(null);
  // Prefer a time where both Sun and Earth are above the local horizon.
  const skySample = eph?.samples.length
    ? eph.samples.reduce((best, current) => {
        const visibility = (sample: typeof current) =>
          (sample.sun.elDeg > 0 ? 10_000 : 0) +
          (sample.earth.elDeg > 0 ? 10_000 : 0) +
          Math.max(0, sample.sun.elDeg) + Math.max(0, sample.earth.elDeg);
        return visibility(current) > visibility(best) ? current : best;
      })
    : null;
  const sunAngles = skySample?.sun ?? { azDeg: 42, elDeg: 27 };
  const earthAngles = skySample?.earth ?? { azDeg: -13, elDeg: 26 };
  const [source, setSource] = useState<PoseSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isTouch, setIsTouch] = useState(false);
  const [isStarting, setIsStarting] = useState(false);

  useEffect(() => {
    setIsTouch("ontouchstart" in window || navigator.maxTouchPoints > 0);
  }, []);
  useEffect(() => {
    api
      .ephemeris({ site: { latDeg: site.latDeg, lonDeg: site.lonDeg }, startUtc: "2027-03-01T00:00:00Z", endUtc: "2027-03-02T00:00:00Z", stepMinutes: 60 })
      .then(setEph)
      .catch(console.error);
  }, [site.latDeg, site.lonDeg]);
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
            <SurfaceWorld sample={skySample} siteLatDeg={site.latDeg} siteLonDeg={site.lonDeg} />
          </FirstPersonView>
          <div className={styles.activeControls}>
            <span className={styles.activeStatus} role="status" aria-live="polite">
              {source.kind === "device-orientation" ? "Movimiento del móvil activo" : "Control táctil activo"}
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
