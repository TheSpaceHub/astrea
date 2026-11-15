"use client";
/**
 * Plan a launch: minimal full-screen orbital trajectory view with compact floating controls.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { sites, siteById, spacecraftById } from "@lunar/catalog";
import type { SpaceCameraFocus } from "@lunar/scene3d";
import { useRouter } from "next/navigation";
import { bodiesTrackUtcs, type BodiesResponse, type TrajectoryResponse } from "@lunar/contracts";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { stayDaysOf, timelineFromLaunch } from "@/lib/mission";
import { SpaceScene } from "@/components/scenes";
import { architectureById } from "@/data/lunarArchitectures";
import { liftoffTWR } from "@/data/rocketsData";
import {
  stayBodiesUtcs,
  FIXED_LAUNCH_SITE,
  computeStayWindowMetrics,
} from "@/lib/mission-data";

export default function PlanPage() {
  const {
    siteId,
    setSiteId,
    spacecraftId,
    isCustomVehicle,
    customVehicle,
    hasSelectedVehicle,
    launchVehicle,
    setVehicleModalOpen,
    setHasSelectedVehicle,
    stayStartDate,
    stayEndDate,
    launchUtc,
    advanced,
    setLandingPending,
    setArrivalUtc,
  } = useAppState();
  const router = useRouter();

  const site = siteById(siteId) ?? sites[0];
  // Exact launch / landing instants from the mission setup, when they match the stay dates.
  const timing = useMemo(() => {
    const tl = timelineFromLaunch(launchUtc, stayDaysOf(stayStartDate, stayEndDate));
    return tl.startDate === stayStartDate ? { launchUtc: tl.launchUtc, arrivalUtc: tl.arrivalUtc } : undefined;
  }, [launchUtc, stayStartDate, stayEndDate]);
  const stayMetrics = useMemo(
    () => computeStayWindowMetrics(stayStartDate, stayEndDate, timing),
    [stayStartDate, stayEndDate, timing],
  );
  const activeArch = launchVehicle ? architectureById(launchVehicle.id) : undefined;
  const activePreset = spacecraftById(spacecraftId);
  const activeLaunchSite = FIXED_LAUNCH_SITE;
  const vehicleTwr =
    activeArch && launchVehicle
      ? (launchVehicle.lunar?.liftoffTWR ?? liftoffTWR(activeArch.thrustKN, launchVehicle.massT))
      : null;
  const twrInvalid = vehicleTwr !== null && vehicleTwr <= 1;

  const activeVehicleName =
    activeArch && launchVehicle
      ? `${activeArch.code} · ${activeArch.name.split(" +")[0]} (${Math.round(launchVehicle.massT)} t)`
      : isCustomVehicle
        ? customVehicle.name
        : (activePreset?.name.split(" (")[0] ?? spacecraftId);

  const [bodies, setBodies] = useState<BodiesResponse | null>(null);
  const [traj, setTraj] = useState<TrajectoryResponse | null>(null);
  const [trajLoading, setTrajLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [launched, setLaunched] = useState(false);
  const [hoveringLaunch, setHoveringLaunch] = useState(false);
  const [cameraOverride, setCameraOverride] = useState<SpaceCameraFocus | null>(null);
  const hoverTimeoutRef = useRef<number | null>(null);
  /** True once a launched flight has played to the end (not when the scrubber is dragged). */
  const [arrived, setArrived] = useState(false);

  useEffect(() => {
    return () => {
      if (hoverTimeoutRef.current !== null) window.clearTimeout(hoverTimeoutRef.current);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    api
      .bodies({ utc: stayBodiesUtcs(stayMetrics) })
      .then((r) => {
        if (alive) setBodies(r);
      })
      .catch(console.error);
    return () => {
      alive = false;
    };
  }, [stayMetrics.departureUtc, stayMetrics.surfaceEndUtc]);

  // Dense DE440 samples (hourly) across the flight, so the 3D Moon is exact at every instant.
  const [moonTrack, setMoonTrack] = useState<BodiesResponse | null>(null);
  useEffect(() => {
    if (!traj) {
      setMoonTrack(null);
      return;
    }
    let alive = true;
    api
      .bodies({ utc: bodiesTrackUtcs(traj.departureUtc, traj.arrivalUtc) })
      .then((r) => {
        if (alive) setMoonTrack(r);
      })
      .catch(console.error);
    return () => {
      alive = false;
    };
  }, [traj?.departureUtc, traj?.arrivalUtc]);

  useEffect(() => {
    let cancelled = false;
    setTrajLoading(true);
    setPlaying(false);
    setLaunched(false);
    setProgress(0);

    let trajOverrides:
      | { dryMassKg?: number; propellantMassKg?: number; payloadMassKg?: number }
      | undefined;

    if (isCustomVehicle) {
      trajOverrides = {
        dryMassKg: customVehicle.dryMassKg,
        propellantMassKg: customVehicle.propellantMassKg,
        payloadMassKg: customVehicle.payloadMassKg,
      };
    } else if (activeArch && launchVehicle && activePreset) {
      const scale = launchVehicle.massT / Math.max(1, activeArch.massT);
      trajOverrides = {
        dryMassKg: Math.round(activePreset.dryMassKg * scale),
        propellantMassKg: Math.round(activePreset.propellantMassKg * scale),
        payloadMassKg:
          launchVehicle.lunar?.surfacePayloadT != null
            ? Math.round(Math.max(0, launchVehicle.lunar.surfacePayloadT) * 1000)
            : undefined,
      };
    }

    api
      .trajectory({
        launch: { latDeg: activeLaunchSite.latDeg, lonDeg: activeLaunchSite.lonDeg },
        landing: { latDeg: site.latDeg, lonDeg: site.lonDeg },
        departureUtc: stayMetrics.departureUtc,
        spacecraftId: isCustomVehicle ? "placeholder-lander" : spacecraftId,
        overrides: trajOverrides,
      })
      .then((t) => {
        if (!cancelled) {
          setTraj(t);
        }
      })
      .catch(console.error)
      .finally(() => {
        if (!cancelled) setTrajLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeLaunchSite.latDeg,
    activeLaunchSite.lonDeg,
    site.latDeg,
    site.lonDeg,
    stayMetrics.departureUtc,
    stayMetrics.arrivalUtc,
    spacecraftId,
    isCustomVehicle,
    launchVehicle,
    activeArch,
    activePreset,
    customVehicle.dryMassKg,
    customVehicle.propellantMassKg,
    customVehicle.payloadMassKg,
  ]);

  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      setProgress((prev) => {
        const next = prev + dt * 0.058;
        if (next >= 1) {
          setPlaying(false);
          setArrived(true);
          return 1;
        }
        return next;
      });
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing]);

  // Touchdown: hand over to Stand on the Moon at the same site and arrival time.
  function goToSurface() {
    if (traj) setArrivalUtc(traj.arrivalUtc);
    setLandingPending(true);
    router.push("/explore?landing=1");
  }

  useEffect(() => {
    if (!arrived || !launched || !traj) return;
    const id = window.setTimeout(goToSurface, 1200);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrived, launched, traj]);

  function handleLaunchMouseEnter() {
    if (hoverTimeoutRef.current !== null) {
      window.clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    setCameraOverride(null);
    setHoveringLaunch(true);
  }

  function handleLaunchMouseLeave() {
    if (hoverTimeoutRef.current !== null) {
      window.clearTimeout(hoverTimeoutRef.current);
    }
    hoverTimeoutRef.current = window.setTimeout(() => {
      setHoveringLaunch(false);
      hoverTimeoutRef.current = null;
    }, 100);
  }

  function launch() {
    if (hoverTimeoutRef.current !== null) {
      window.clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    if (!traj || twrInvalid) return;
    setHasSelectedVehicle(true);
    if (progress >= 1) setProgress(0);
    setCameraOverride(null);
    setHoveringLaunch(false);
    setArrived(false);
    setLaunched(true);
    setPlaying(true);
  }

  const autoFocus: SpaceCameraFocus = hoveringLaunch
    ? "earth"
    : launched
      ? progress >= 0.86
        ? "arrival"
        : "earth"
      : "moon";
  const effectiveFocus: SpaceCameraFocus = cameraOverride ?? autoFocus;

  return (
    <div className="fullbleed-shell">
      <div className="stage fullbleed-stage">
        <SpaceScene
          bodies={bodies}
          moonTrack={moonTrack}
          timeIndex={0}
          trajectory={traj}
          trajectoryProgress={progress}
          sites={launched || progress > 0.001 || hoveringLaunch ? [site] : sites}
          selectedSiteId={site.id}
          onSelectSite={setSiteId}
          focus={effectiveFocus}
          launchSite={activeLaunchSite}
          isLaunching={launched && playing}
        />
      </div>

      <aside className="minimal-panel plan-panel" aria-label="Launch control">
        <div className="panel-body">
          <div className="site-hero-compact">
            <div className="site-title-row">
              <h2>Flight Plan</h2>
              {traj && (
                <span className={`score-badge ${traj.feasible ? "risk-low" : "risk-high"}`}>
                  Δv {traj.totalDeltaVKmS.toFixed(1)} km/s
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            className="btn-vehicle-compact"
            style={{ width: "100%", maxWidth: "none" }}
            onClick={() => setVehicleModalOpen(true)}
          >
            {hasSelectedVehicle ? activeVehicleName : "Select Spacecraft"}
            {hasSelectedVehicle && !isCustomVehicle && activePreset && !activePreset.verified && (
              <span className="tag" title="Lander mass and thrust in the catalog are placeholders, not checked against sources">
                unverified specs
              </span>
            )}
          </button>

          <label className="field">
            <span>Destination</span>
            <select value={site.id} onChange={(e) => setSiteId(e.target.value)}>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className={`btn-launch-cta ${!twrInvalid ? "ready" : ""}`}
            style={{ width: "100%" }}
            onMouseEnter={handleLaunchMouseEnter}
            onMouseLeave={handleLaunchMouseLeave}
            onClick={launch}
            disabled={trajLoading || twrInvalid}
          >
            {twrInvalid ? "TWR < 1" : trajLoading ? "···" : launched && playing ? "In Flight" : "Launch"}
          </button>

          {traj && (
            <>
              <div className="view-pills plan-view-pills" role="group" aria-label="Camera view">
                {([
                  { id: "moon", label: "Moon", title: "Real Moon view" },
                  { id: "earth", label: "Full", title: "Full trajectory & orbit view" },
                  { id: "arrival", label: "Arrival", title: "Translucent Moon & landing view" },
                ] as const).map((view) => (
                  <button
                    key={view.id}
                    type="button"
                    className={`view-pill ${effectiveFocus === view.id ? "active" : ""}`}
                    onClick={() => setCameraOverride(view.id)}
                    title={view.title}
                  >
                    {view.label}
                  </button>
                ))}
              </div>

              <div className="dock-playback-row">
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setPlaying((p) => !p)}
                  aria-label={playing ? "Pause" : "Play"}
                >
                  {playing ? "⏸" : "▶"}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    if (hoverTimeoutRef.current !== null) {
                      window.clearTimeout(hoverTimeoutRef.current);
                      hoverTimeoutRef.current = null;
                    }
                    setPlaying(false);
                    setArrived(false);
                    setLaunched(false);
                    setHoveringLaunch(false);
                    setCameraOverride(null);
                    setProgress(0);
                  }}
                  aria-label="Reset"
                >
                  ↺
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.002}
                  value={progress}
                  aria-label="Progress"
                  className="dock-scrubber"
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (!launched && v > 0) setLaunched(true);
                    setProgress(v);
                  }}
                />
              </div>

              <button type="button" className="text-action-btn" onClick={goToSurface}>
                {arrived ? `Touchdown · ${site.name} — landing…` : `Land at ${site.name} \u2192`}
              </button>

              <details className="details-dropdown">
                <summary>Telemetry</summary>
                <div className="details-content">
                  <dl className="compact-dl">
                    <dt>Origin</dt><dd>{activeLaunchSite.shortName}</dd>
                    <dt>Departure</dt><dd>{traj.departureUtc.slice(0, 16).replace("T", " ")}</dd>
                    <dt>Arrival</dt><dd>{traj.arrivalUtc.slice(0, 16).replace("T", " ")}</dd>
                    <dt>Feasible</dt><dd>{traj.feasible ? "Yes" : "No"}</dd>
                    {advanced && (
                      <>
                        <dt>Solver</dt><dd>{traj.solver}</dd>
                        <dt>Points</dt><dd>{traj.points.length}</dd>
                      </>
                    )}
                  </dl>
                </div>
              </details>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
