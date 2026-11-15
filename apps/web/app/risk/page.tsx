"use client";
/**
 * Landing risk / viability map (2D + 3D).
 * Point score: POST /risk. Full map: POST /risk/map — both refetch when craft / window change.
 * Visual design is intentionally minimal — swap CSS / palette for the final look.
 */
import { useEffect, useMemo, useState } from "react";
import { sites, spacecraft, spacecraftById } from "@lunar/catalog";
import type { Layer, RiskEvaluateResponse } from "@lunar/contracts";
import {
  DEFAULT_LANDING_LIMITS,
  landingLimitsFromSpacecraft,
} from "@lunar/contracts";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { RiskMap2D } from "@/components/RiskMap2D";
import { PolarRiskMap3D } from "@/components/scenes";
import { viabilityColor, viabilityLegendStops, UNSUITABLE_RGB } from "@/lib/risk-palette";
import { riskMapToDisplay } from "@/lib/risk-map-raster";
import { SOUTH_POLAR_LANDMARKS } from "@/lib/south-polar-landmarks";

type ViewMode = "2d" | "3d";

export default function RiskPage() {
  const { siteId, setSiteId, spacecraftId, setSpacecraftId } = useAppState();
  const craft = spacecraftById(spacecraftId) ?? spacecraft[0]!;
  const defaults = landingLimitsFromSpacecraft(craft);

  const [landingUtc, setLandingUtc] = useState("2027-03-15T12:00:00Z");
  const [surfaceStayHours, setSurfaceStayHours] = useState(
    craft.defaultSurfaceStayHours ?? DEFAULT_LANDING_LIMITS.defaultSurfaceStayHours,
  );
  const [batteryAutonomyHours, setBattery] = useState(defaults.batteryAutonomyHours);
  const [maxLandingSlopeDeg, setSlope] = useState(defaults.maxLandingSlopeDeg);
  const [maxRoughnessM, setRough] = useState(defaults.maxRoughnessM);
  const [landingAccuracyM, setAcc] = useState(defaults.landingAccuracyM);
  const [maxCommsOutageHours, setComms] = useState(defaults.maxCommsOutageHours);
  const [result, setResult] = useState<RiskEvaluateResponse | null>(null);
  const [riskLayer, setRiskLayer] = useState<Layer | null>(null);
  const [mapImageUrl, setMapImageUrl] = useState<string | null>(null);
  const [mapBusy, setMapBusy] = useState(false);
  const [view, setView] = useState<ViewMode>("2d");
  const [error, setError] = useState<string | null>(null);

  const polarSites = useMemo(() => sites.filter((s) => s.latDeg <= -75), []);
  const site =
    polarSites.find((s) => s.id === siteId) ??
    polarSites.find((s) => s.id === "shackleton-ridge") ??
    polarSites[0]!;

  const overrides = useMemo(
    () => ({
      batteryAutonomyHours,
      maxLandingSlopeDeg,
      maxRoughnessM,
      landingAccuracyM,
      maxCommsOutageHours,
    }),
    [batteryAutonomyHours, maxLandingSlopeDeg, maxRoughnessM, landingAccuracyM, maxCommsOutageHours],
  );

  useEffect(() => {
    if (!polarSites.some((s) => s.id === siteId) && site) setSiteId(site.id);
  }, [siteId, site, polarSites, setSiteId]);

  useEffect(() => {
    const d = landingLimitsFromSpacecraft(craft);
    setBattery(d.batteryAutonomyHours);
    setSlope(d.maxLandingSlopeDeg);
    setRough(d.maxRoughnessM);
    setAcc(d.landingAccuracyM);
    setComms(d.maxCommsOutageHours);
    setSurfaceStayHours(craft.defaultSurfaceStayHours ?? DEFAULT_LANDING_LIMITS.defaultSurfaceStayHours);
  }, [craft]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api
      .risk({
        site: { latDeg: site.latDeg, lonDeg: site.lonDeg },
        landingUtc,
        surfaceStayHours,
        spacecraftId: craft.id,
        overrides,
      })
      .then((r) => {
        if (!cancelled) setResult(r);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [site, landingUtc, surfaceStayHours, craft.id, overrides]);

  useEffect(() => {
    let cancelled = false;
    setMapBusy(true);
    api
      .riskMap({
        landingUtc,
        surfaceStayHours,
        spacecraftId: craft.id,
        overrides,
        resolutionM: 400,
      })
      .then((map) => {
        if (cancelled) return;
        const display = riskMapToDisplay(map);
        setRiskLayer(display.layer);
        setMapImageUrl(display.imageUrl);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setMapBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [landingUtc, surfaceStayHours, craft.id, overrides]);

  return (
    <>
      <div className="stage">
        {view === "2d" ? (
          <RiskMap2D
            layer={riskLayer}
            imageUrl={mapImageUrl}
            sites={polarSites}
            landmarks={SOUTH_POLAR_LANDMARKS}
            selectedSiteId={site.id}
            diskRadiusM={result?.diskRadiusM ?? landingAccuracyM}
            onSelectSite={setSiteId}
          />
        ) : (
          <PolarRiskMap3D
            layer={riskLayer}
            imageUrl={mapImageUrl}
            sites={polarSites}
            landmarks={SOUTH_POLAR_LANDMARKS}
            selectedSiteId={site.id}
            diskRadiusM={result?.diskRadiusM ?? landingAccuracyM}
            onSelectSite={setSiteId}
          />
        )}
        {mapBusy && (
          <div style={{ position: "absolute", top: 12, left: 12, fontSize: 12, opacity: 0.8 }}>
            Updating map…
          </div>
        )}
      </div>
      <aside className="panel">
        <h2>Landing risk</h2>
        <p style={{ fontSize: 12, opacity: 0.7, margin: "0 0 10px", lineHeight: 1.35 }}>
          Map is centred on the selected site. Yellow = selection; ring = landing accuracy; blue = catalog sites; diamonds = landmarks (Shackleton, Malapert…).
        </p>
        <div className="row">
          <button type="button" onClick={() => setView("2d")} disabled={view === "2d"}>2D</button>
          <button type="button" onClick={() => setView("3d")} disabled={view === "3d"}>3D</button>
        </div>

        <label>Site</label>
        <select
          value={site.id}
          onChange={(e) => setSiteId(e.target.value)}
          style={{ width: "100%", marginBottom: 8 }}
        >
          {polarSites.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>

        <label>Vehicle</label>
        <select
          value={craft.id}
          onChange={(e) => setSpacecraftId(e.target.value)}
          style={{ width: "100%", marginBottom: 8 }}
        >
          {spacecraft.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>

        <label>Landing t₀ (UTC)</label>
        <input
          type="text"
          value={landingUtc}
          onChange={(e) => setLandingUtc(e.target.value)}
          style={{ width: "100%", marginBottom: 8 }}
        />

        <label>Surface stay (h)</label>
        <input
          type="number"
          value={surfaceStayHours}
          min={1}
          onChange={(e) => setSurfaceStayHours(Number(e.target.value))}
          style={{ width: "100%", marginBottom: 8 }}
        />

        <h2 style={{ marginTop: 12 }}>Craft limits</h2>
        <label>Battery autonomy (h)</label>
        <input type="number" value={batteryAutonomyHours} onChange={(e) => setBattery(Number(e.target.value))} style={{ width: "100%", marginBottom: 6 }} />
        <label>Max slope (°)</label>
        <input type="number" value={maxLandingSlopeDeg} onChange={(e) => setSlope(Number(e.target.value))} style={{ width: "100%", marginBottom: 6 }} />
        <label>Max roughness (m)</label>
        <input type="number" step="0.1" value={maxRoughnessM} onChange={(e) => setRough(Number(e.target.value))} style={{ width: "100%", marginBottom: 6 }} />
        <label>Landing accuracy (m)</label>
        <input type="number" value={landingAccuracyM} onChange={(e) => setAcc(Number(e.target.value))} style={{ width: "100%", marginBottom: 6 }} />
        <label>Max comms outage (h)</label>
        <input type="number" value={maxCommsOutageHours} onChange={(e) => setComms(Number(e.target.value))} style={{ width: "100%", marginBottom: 6 }} />

        {error && <p style={{ color: "#ff8a8a", fontSize: 13 }}>{error}</p>}

        {result && (
          <>
            <h2 style={{ marginTop: 12 }}>Score</h2>
            <div
              style={{
                padding: "10px 12px",
                borderRadius: 8,
                marginBottom: 8,
                background: viabilityColor(result.viability / 100, 0.25),
                border: `1px solid ${viabilityColor(result.viability / 100, 0.8)}`,
              }}
            >
              <div style={{ fontSize: 28, fontVariantNumeric: "tabular-nums" }}>
                {result.viability.toFixed(0)}
                <span style={{ fontSize: 14, opacity: 0.7 }}> / 100</span>
              </div>
              <div style={{ fontSize: 13, opacity: 0.85 }}>
                {result.suitable ? "suitable" : `gates: ${result.failedGates.join(", ") || "—"}`}
                {result.placeholder ? " · placeholder data" : ""}
                {" · map follows craft limits"}
              </div>
            </div>
            <dl>
              <dt>Slope</dt>
              <dd>{result.factors.slope.worst.toFixed(1)}° / {result.factors.slope.limit}°</dd>
              <dt>Roughness</dt>
              <dd>{result.factors.roughness.worst.toFixed(2)} m / {result.factors.roughness.limit} m</dd>
              <dt>Dark gap</dt>
              <dd>{result.factors.power.worst.toFixed(1)} h / {result.factors.power.limit} h</dd>
              <dt>No-Earth gap</dt>
              <dd>{result.factors.comms.worst.toFixed(1)} h / {result.factors.comms.limit} h</dd>
              <dt>Disk</dt>
              <dd>{result.diskRadiusM} m</dd>
            </dl>
            <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
              {viabilityLegendStops().map((s) => (
                <div key={s.label} style={{ flex: 1, textAlign: "center", fontSize: 11 }}>
                  <div
                    style={{
                      height: 8,
                      background: s.noGo
                        ? `rgb(${UNSUITABLE_RGB.r},${UNSUITABLE_RGB.g},${UNSUITABLE_RGB.b})`
                        : viabilityColor(s.t),
                      borderRadius: 2,
                      outline: s.noGo ? "1px solid rgba(255,80,80,0.5)" : undefined,
                    }}
                  />
                  {s.label}
                </div>
              ))}
            </div>
          </>
        )}
      </aside>
    </>
  );
}
