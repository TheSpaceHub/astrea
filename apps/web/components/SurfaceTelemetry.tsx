"use client";
/** Side telemetry for the surface view. Every number comes from the ephemeris samples. */
import { useState } from "react";
import type { EphemerisResponse, Site } from "@lunar/contracts";
import { fmtDuration, fmtSigned, fmtUtc, nextTransition, runAt } from "@/lib/surface-telemetry";
import { parseUtcMs } from "@/lib/time-range";
import styles from "@/app/explore/explore.module.css";
import { InfoHotspot } from "@/components/InfoHotspot";

export interface SurfaceTelemetryProps {
  site: Site;
  eph: EphemerisResponse;
  index: number;
  onJump(index: number): void;
  ephemerisSource: string;
  terrainSource: string | null;
  surveyMesh: boolean;
  onSurveyMesh(v: boolean): void;
  skyGuides: boolean;
  onSkyGuides(v: boolean): void;
}

type Open = "sunset" | "earthset" | null;

export function SurfaceTelemetry(props: SurfaceTelemetryProps) {
  const { site, eph, index, onJump } = props;
  const [open, setOpen] = useState<Open>(null);
  const samples = eph.samples;
  const sample = samples[index];
  if (!sample) return null;

  const windowMs = parseUtcMs(samples[samples.length - 1].utc) - parseUtcMs(samples[0].utc);
  const sunNext = nextTransition(samples, index, "sun");
  const earthNext = nextTransition(samples, index, "earth");
  const sunRun = runAt(samples, index, "sun");
  const earthRun = runAt(samples, index, "earth");
  const sunUp = sample.sun.visible;
  const earthUp = sample.earth.visible;
  const earthAlways = samples.every((s) => s.earth.visible);
  const earthNever = samples.every((s) => !s.earth.visible);

  const sunsetValue = !sunUp
    ? "SUN DOWN"
    : sunNext ? fmtDuration(sunNext.inMs) : "NO SUNSET";
  const sunsetNote = !sunUp
    ? sunNext ? `Sunrise in ${fmtDuration(sunNext.inMs)} · ${fmtUtc(sunNext.atMs)}` : "No sunrise inside the window"
    : sunNext ? `Sunset ${fmtUtc(sunNext.atMs)}` : "Sun stays up until the end of the window";

  const earthsetValue = earthAlways
    ? "CONTINUOUS"
    : !earthUp ? "EARTH DOWN" : earthNext ? fmtDuration(earthNext.inMs) : "NO EARTHSET";
  const earthsetNote = earthAlways
    ? "Earth above the horizon in every sample"
    : !earthUp
      ? earthNext ? `Earthrise in ${fmtDuration(earthNext.inMs)} · ${fmtUtc(earthNext.atMs)}` : "No earthrise inside the window"
      : earthNext ? `Earthset ${fmtUtc(earthNext.atMs)}` : "Earth stays up until the end of the window";

  const sunlight = sunRun && sunRun.up
    ? `${sunRun.openStart || sunRun.openEnd ? "≥ " : ""}${fmtDuration(sunRun.durationMs)}`
    : "—";
  const sunlightNote = sunRun && sunRun.up
    ? `${fmtUtc(sunRun.startMs)} → ${fmtUtc(sunRun.endMs)}`
    : sunRun ? `Night: ${sunRun.openStart || sunRun.openEnd ? "≥ " : ""}${fmtDuration(sunRun.durationMs)}` : "";

  const earthWindow = earthAlways ? "CONTINUOUS" : earthNever ? "NOT VISIBLE" : earthRun && earthRun.up
    ? `${earthRun.openStart || earthRun.openEnd ? "≥ " : ""}${fmtDuration(earthRun.durationMs)}`
    : "BELOW HORIZON";
  const earthWindowNote = earthAlways
    ? `Whole window · ${fmtDuration(windowMs)}`
    : earthRun ? `${fmtUtc(earthRun.startMs)} → ${fmtUtc(earthRun.endMs)}` : "";

  return (
    <aside className={styles.panel} aria-label="Surface telemetry">
      <header className={styles.panelHead}>
        <div className={styles.panelTitleRow}>
          <strong className={styles.siteName}>{site.name}</strong>
          <InfoHotspot label="Data sources" title="Data sources">
            <span className="info-tip-row"><span>Ephemeris</span><span>{props.ephemerisSource}</span></span>
            <span className="info-tip-row"><span>Terrain</span><span>{props.terrainSource ?? "loading…"}</span></span>
            <span className="info-tip-row">
              <span>Position</span>
              <span>{fmtSigned(site.latDeg, 3)} · {fmtSigned(site.lonDeg, 3)}</span>
            </span>
          </InfoHotspot>
        </div>
        <span className={styles.coords}>{fmtUtc(parseUtcMs(sample.utc))}</span>
      </header>

      <EventCard
        label="Until sunset" value={sunsetValue} note={sunsetNote}
        open={open === "sunset"} onToggle={() => setOpen(open === "sunset" ? null : "sunset")}
        jumpLabel={sunNext ? (sunUp ? "Jump to sunset \u2192" : "Jump to sunrise \u2192") : null}
        onJump={() => sunNext && onJump(sunNext.index)}
      />
      <EventCard
        label="Until earthset" value={earthsetValue} note={earthsetNote}
        open={open === "earthset"} onToggle={() => setOpen(open === "earthset" ? null : "earthset")}
        jumpLabel={earthNext && !earthAlways ? (earthUp ? "Jump to earthset \u2192" : "Jump to earthrise \u2192") : null}
        onJump={() => earthNext && onJump(earthNext.index)}
      />

      <dl className={styles.readouts}>
        <div>
          <dt>
            Solar angle
            <InfoHotspot icon="+" label="Sun position">
              <span className="info-tip-row"><span>Azimuth</span><span>{sample.sun.azDeg.toFixed(1)}°</span></span>
              <span>{sunUp ? "Sun above the horizon" : "Sun below the horizon"}</span>
            </InfoHotspot>
          </dt>
          <dd>{fmtSigned(sample.sun.elDeg)}</dd>
        </div>
        <div>
          <dt>
            Sunlight
            <InfoHotspot icon="+" label="Sunlight details">
              {sunlightNote && <span>{sunlightNote}</span>}
              <span className="info-tip-row"><span>Sunlit</span><span>{Math.round(eph.summary.sunlitFraction * 100)}% of the window</span></span>
            </InfoHotspot>
          </dt>
          <dd>{sunlight}</dd>
        </div>
        <div>
          <dt>
            Earth window
            <InfoHotspot icon="+" label="Earth visibility details">
              {earthWindowNote && <span>{earthWindowNote}</span>}
              <span className="info-tip-row"><span>Elevation</span><span>{fmtSigned(sample.earth.elDeg)}</span></span>
              <span className="info-tip-row"><span>Azimuth</span><span>{sample.earth.azDeg.toFixed(1)}°</span></span>
              <span className="info-tip-row"><span>In view</span><span>{Math.round(eph.summary.earthVisibleFraction * 100)}% of the window</span></span>
            </InfoHotspot>
          </dt>
          <dd>{earthWindow}</dd>
        </div>
      </dl>

      <div className={styles.toggles}>
        <button type="button" aria-pressed={props.surveyMesh} onClick={() => props.onSurveyMesh(!props.surveyMesh)}>Survey mesh</button>
        <button type="button" aria-pressed={props.skyGuides} onClick={() => props.onSkyGuides(!props.skyGuides)}>Sky guides</button>
      </div>
    </aside>
  );
}

function EventCard({ label, value, note, open, onToggle, jumpLabel, onJump }: {
  label: string; value: string; note: string; open: boolean; onToggle(): void; jumpLabel: string | null; onJump(): void;
}) {
  return (
    <div className={`${styles.event} ${open ? styles.eventOpen : ""}`}>
      <button type="button" className={styles.eventButton} onClick={onToggle} aria-expanded={open}>
        <span className={styles.label}>{label}</span>
        <span className={styles.big}>{value}</span>
      </button>
      {open && (
        <div className={styles.eventDetail}>
          <span className={styles.note}>{note}</span>
          {jumpLabel && <button type="button" className={styles.jump} onClick={onJump}>{jumpLabel}</button>}
        </div>
      )}
    </div>
  );
}
