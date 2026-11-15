"use client";
/** Side telemetry for the surface view. Every number comes from the ephemeris samples. */
import { useState } from "react";
import type { CommsRouteResponse, EphemerisResponse, Site } from "@lunar/contracts";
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
  skyGuides: boolean;
  onSkyGuides(v: boolean): void;
  /** Earth contact route (/mission/comms-route) for the shown instant and speed. */
  comms: CommsRouteResponse | null;
  commsLoading: boolean;
  commsError: string | null;
  speedKmh: number;
  onSpeedKmh(v: number): void;
}

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
const hrs = (h: number) => fmtDuration(h * 3_600_000);

function CommsReadout({ comms, loading, error, speedKmh, onSpeedKmh }: {
  comms: CommsRouteResponse | null; loading: boolean; error: string | null; speedKmh: number; onSpeedKmh(v: number): void;
}) {
  let value = "—";
  const notes: string[] = [];
  if (comms) {
    const { here, best } = comms;
    if (comms.earthUpNow) {
      value = "IN VIEW NOW";
      if (here) notes.push(`Earth up for ${hrs(here.earthUpHours)} more`);
    } else if (best) {
      value = `${best.walkKm.toFixed(1)} KM ${compass(best.headingDeg)}`;
      notes.push(
        `Contact in ${hrs(best.contactInHours)} · ${hrs(best.walkHours)} walk` +
          (best.waitAfterArrivalHours > 0.02 ? ` + ${hrs(best.waitAfterArrivalHours)} wait` : ""),
      );
      notes.push(`Earth up ${hrs(best.earthUpHours)} there · heading ${Math.round(best.headingDeg)}°`);
      notes.push(here ? `Or wait ${hrs(here.contactInHours)} here` : "No earthrise here within the search window");
    } else if (here) {
      value = `WAIT ${hrs(here.contactInHours)}`;
      notes.push("Waiting here is the fastest way to Earth contact");
    } else {
      value = "NO CONTACT";
      notes.push(`None within ${Math.round(comms.reachKm)} km (${comms.maxTravelHours} h of travel)`);
    }
  } else if (error) {
    notes.push(/503|slope map|skylines/i.test(error) ? "Route data not available for this area yet" : "Route unavailable right now");
  }
  return (
    <div>
      <dt>Earth contact · {comms ? `${comms.minContactMin} min` : "5 min"}</dt>
      <dd style={{ opacity: loading ? 0.5 : 1 }}>{value}</dd>
      {notes.map((n) => (
        <span key={n} className={styles.note}>{n}</span>
      ))}
      <label className={styles.note} style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
        <span style={{ whiteSpace: "nowrap" }}>Speed {speedKmh.toFixed(1)} km/h</span>
        <input
          type="range" min={0.5} max={50} step={0.5} value={speedKmh}
          onChange={(e) => onSpeedKmh(Number(e.target.value))}
          style={{ flex: 1, accentColor: "#fbbf24" }}
          aria-label="Travel speed, km/h"
        />
      </label>
    </div>
  );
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
          <strong className={styles.siteName}>
            {site.id === "custom"
              ? `${fmtSigned(site.latDeg, 3).replace("°", "° LAT")} · ${fmtSigned(site.lonDeg, 3).replace("°", "° LON")}`
              : site.name}
          </strong>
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
        <CommsReadout
          comms={props.comms} loading={props.commsLoading} error={props.commsError}
          speedKmh={props.speedKmh} onSpeedKmh={props.onSpeedKmh}
        />
      </dl>

      <div className={styles.toggles}>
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
