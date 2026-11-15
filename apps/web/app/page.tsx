"use client";
/**
 * Home: full-screen 3D Moon with Sites/Layers panel. Landing viability uses
 * contracts/risk.ts gates + margins (also POST /risk); globe keeps existing overlays.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { sites, spacecraftById } from "@lunar/catalog";
import type { SpaceCameraFocus } from "@lunar/scene3d";
import {
  riskScaleRgba,
  RISK_SCALE_CSS,
  bodiesTrack,
  bodiesTrackUtcs,
  moonAtUtcMs,
  evaluateLandingRisk,
  scoreLanding,
  MISSION_WINDOW_MAX_DAYS,
  placeholderMeasurements,
  RISK_WEIGHTS,
  type BodiesResponse,
  type LandingRiskLimits,
  type LandingRiskResult,
  type LatLon,
  type Layer,
  type MissionMapResponse,
  type MissionSiteResponse,
  type RiskEvaluateResponse,
  type Site,
  type TrajectoryResponse,
} from "@lunar/contracts";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { SpaceScene } from "@/components/scenes";
import { MissionCheck } from "@/components/MissionCheck";
import { InfoHotspot, StatusDot } from "@/components/InfoHotspot";
import { COMPARE_COLORS, COMPARE_MAX, CompareDock, type CompareSite } from "@/components/CompareDock";
import { landingLimitsFromMission, MISSION_DEFAULT } from "@/lib/mission";
import { getCachedScore, saveScore, scoreKey, type ScoreMission } from "@/lib/live-score-cache";
import { skyAt } from "@/lib/mission-store";
import { architectureById } from "@/data/lunarArchitectures";
import { liftoffTWR } from "@/data/rocketsData";
import {
  stayBodiesUtcs,
  FIXED_LAUNCH_SITE,
  LIVE_METRIC_GRADIENT_CSS,
  RISK_LAYER_OPTIONS,
  type RiskLayerMeta,
  computeSiteScore,
} from "@/lib/mission-data";

type PanelTab = "sites" | "risk";

const ONE_MONTH_MS = 30 * 86_400_000;

/** datetime-local inputs show and take UTC (the app's times are all UTC). */
const toLocalInput = (utc: string) => utc.slice(0, 16);
const fromLocalInput = (v: string) => `${v.length === 16 ? v : v.slice(0, 16)}:00Z`;

const SHORT_LAYER_LABELS: Record<Layer["id"], string> = {
  risk: "Risk",
  illumination: "Solar",
  earth_visibility: "Earth",
  slope: "Slope",
  roughness: "Relief",
  elevation: "Elevation",
};

const LAYER_ICONS: Record<Layer["id"], HudIconName> = {
  risk: "target",
  illumination: "sun",
  earth_visibility: "antenna",
  slope: "slope",
  roughness: "rough",
  elevation: "elevation",
};

const signed = (v: number) => `${v >= 0 ? "+" : ""}${v}`;

function formatLatLon(latDeg: number, lonDeg: number): string {
  const latStr = `${Math.abs(latDeg).toFixed(1)}°${latDeg >= 0 ? "N" : "S"}`;
  const lonStr = `${Math.abs(lonDeg).toFixed(1)}°${lonDeg >= 0 ? "E" : "W"}`;
  return `${latStr} · ${lonStr}`;
}

/** Hours as "41 h" up to two days, then days ("12.3 d"). */
function formatSpanHours(h: number): string {
  if (!Number.isFinite(h)) return "—";
  return h < 48 ? `${Math.round(h)} h` : `${(h / 24).toFixed(h < 240 ? 1 : 0)} d`;
}

const PASS_LEGEND_LABELS: Record<string, string> = {
  pass: "Pass",
  fail: "Fail",
  tooSteep: "Too steep",
};

function formatLegendValue(v: number | null | undefined): string {
  if (v == null) return "";
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

/** Score colour on the risk scale (red → yellow → green), opaque so numbers stay readable. */
function getScoreStroke(viability: number, suitable: boolean): string {
  const [r, g, b] = riskScaleRgba(suitable ? viability / 100 : 0);
  return `rgb(${r}, ${g}, ${b})`;
}

/** Same gates + weighted margins as POST /risk (contracts/risk.ts). */
function scoreLandingRisk(
  site: Site,
  limits: LandingRiskLimits,
): LandingRiskResult {
  return evaluateLandingRisk(limits, placeholderMeasurements(site.latDeg, site.lonDeg, limits));
}

interface LiveFlightTelemetry {
  phase: string;
  clock: string;
  velocityKmS: number;
  accelMS2: number;
  accelG: number;
  fuelPct: number;
  fuelRemainingT: number;
}

function formatMissionClock(tS: number): string {
  const safe = Math.max(0, Math.floor(tS));
  const days = Math.floor(safe / 86400);
  const hrs = Math.floor((safe % 86400) / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (days > 0) {
    return `T+${days}d ${String(hrs).padStart(2, "0")}h ${String(mins).padStart(2, "0")}m`;
  }
  return `T+${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function samplePointVelKmS(pts: TrajectoryResponse["points"], tTarget: number): [number, number, number] {
  if (pts.length === 0) return [0, 0, 0];
  if (tTarget <= pts[0].tS) return [...pts[0].velKmS] as [number, number, number];
  const last = pts[pts.length - 1];
  if (tTarget >= last.tS) return [...last.velKmS] as [number, number, number];
  let lo = 0;
  let hi = pts.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pts[mid].tS <= tTarget) lo = mid;
    else hi = mid - 1;
  }
  const dt = Math.max(1e-6, pts[lo + 1].tS - pts[lo].tS);
  const a = Math.max(0, Math.min(1, (tTarget - pts[lo].tS) / dt));
  const v0 = pts[lo].velKmS;
  const v1 = pts[lo + 1].velKmS;
  return [0, 1, 2].map((k) => v0[k] + (v1[k] - v0[k]) * a) as [number, number, number];
}

function computeLiveFlightTelemetry(
  traj: TrajectoryResponse,
  progressRaw: number,
  totalPropellantKg: number,
  liftoffTwr: number | null,
  moonVelAt: ((tS: number) => readonly number[] | null) | null,
): LiveFlightTelemetry {
  const p = Math.max(0, Math.min(1, progressRaw));
  const pts = traj.points;
  const findEv = (name: string, fallback: number) =>
    traj.events.find((e) => e.name === name)?.tS ?? fallback;
  const tPark = findEv("parking_orbit", 720);
  const tTli = findEv("tli", 6000);
  const tLoi = findEv("loi", 260000);
  const tPdi = findEv("descent", 340000);
  const tLand = pts[pts.length - 1]?.tS ?? tPdi + 720;

  const totalPropT = Math.max(1, totalPropellantKg / 1000);
  const maxConsumedPct = Math.min(100, (traj.propellantUsedKg / Math.max(1, totalPropellantKg)) * 100);
  const speedAt = (t: number, moonRelative: boolean) => {
    const v = samplePointVelKmS(pts, t);
    const mv = moonRelative ? moonVelAt?.(t) : null;
    return mv ? Math.hypot(v[0] - mv[0], v[1] - mv[1], v[2] - mv[2]) : Math.hypot(v[0], v[1], v[2]);
  };

  let phase = "PRE-LAUNCH";
  let tS = 0;
  let velocityKmS = 0;
  let accelMS2 = 0;
  let burnFrac = 0;

  const liftoffAcc = Math.max(12.2, Math.min(22.0, (liftoffTwr ?? 1.35) * 9.80665));

  if (p <= 0.001) {
    phase = "PRE-LAUNCH";
    tS = 0;
    velocityKmS = 0;
    accelMS2 = 0;
    burnFrac = 0;
  } else if (p <= 0.024) {
    const f = (p - 0.001) / 0.023;
    phase = "ASCENT";
    tS = f * tPark;
    velocityKmS = speedAt(tS, false);
    accelMS2 = liftoffAcc + f * (29.5 - liftoffAcc);
    burnFrac = f * 0.35;
  } else if (p <= 0.082) {
    const f = (p - 0.024) / 0.058;
    phase = "PARKING ORBIT";
    tS = tPark + f * (tTli - tPark);
    velocityKmS = speedAt(tS, false);
    accelMS2 = 0;
    burnFrac = 0.35;
  } else if (p <= 0.106) {
    const f = (p - 0.082) / 0.024;
    const bell = Math.sin(f * Math.PI);
    phase = "TLI BURN";
    tS = tTli + f * 360;
    velocityKmS = speedAt(tS, false);
    accelMS2 = 9.2 + bell * 6.2;
    burnFrac = 0.35 + f * 0.37;
  } else if (p <= 0.705) {
    const f = (p - 0.106) / 0.599;
    phase = "TRANSLUNAR";
    tS = tTli + 360 + f * Math.max(60, tLoi - tTli - 360);
    velocityKmS = speedAt(tS, false);
    accelMS2 = 0;
    burnFrac = 0.72;
  } else if (p <= 0.742) {
    const f = (p - 0.705) / 0.037;
    const bell = Math.sin(f * Math.PI);
    phase = "LOI BURN";
    tS = tLoi + f * 240;
    velocityKmS = speedAt(tS, true);
    accelMS2 = 5.4 + bell * 3.2;
    burnFrac = 0.72 + f * 0.12;
  } else if (p <= 0.860) {
    const f = (p - 0.742) / 0.118;
    phase = "LUNAR ORBIT";
    tS = tLoi + 240 + f * Math.max(60, tPdi - tLoi - 240);
    velocityKmS = speedAt(tS, true);
    accelMS2 = 0;
    burnFrac = 0.84;
  } else if (p < 0.996) {
    const f = (p - 0.860) / 0.136;
    phase = "DESCENT";
    tS = tPdi + f * (tLand - tPdi);
    velocityKmS = speedAt(tS, true);
    accelMS2 = 3.8 - f * 1.7;
    burnFrac = 0.84 + f * 0.16;
  } else {
    phase = "TOUCHDOWN";
    tS = tLand;
    velocityKmS = 0;
    accelMS2 = 1.62;
    burnFrac = 1.0;
  }

  const fuelPct = Math.max(0, 100 - maxConsumedPct * burnFrac);
  const fuelRemainingT = totalPropT * (fuelPct / 100);
  const accelG = accelMS2 / 9.80665;

  return {
    phase,
    clock: formatMissionClock(tS),
    velocityKmS,
    accelMS2,
    accelG,
    fuelPct,
    fuelRemainingT,
  };
}

export default function HomePage() {
  const {
    site,
    setSiteId,
    selectPoint,
    spacecraftId,
    hasSelectedVehicle,
    setHasSelectedVehicle,
    isCustomVehicle,
    customVehicle,
    launchVehicle,
    activeLayerId,
    setActiveLayerId,
    stay: stayMetrics,
    timeline,
    trajectory: traj,
    trajectoryLoading: trajLoading,
    viewUtc,
    viewSky,
    setViewUtc,
    setSurfaceMode,
    showRiskOverlay3D,
    setShowRiskOverlay3D,
    homeResetCount,
    launchRequest,
    trajectoryShown,
    setTrajectoryShown,
    longTermAnalysis,
    compareOpen,
    setCompareOpen,
    setCompareCount,
    setLaunchStatus,
    trajectoryError,
    retryTrajectory,
  } = useAppState();

  // Heavy per-window queries wait for the trajectory, so they run once on the real landing time
  // instead of once on the estimate and again when the trajectory arrives.
  const timelineReady = !trajLoading;
  const activeArch = launchVehicle ? architectureById(launchVehicle.id) : undefined;
  const activePreset = spacecraftById(spacecraftId);

  const activeLaunchSite = FIXED_LAUNCH_SITE;


  const totalPropellantKg = useMemo(() => {
    if (isCustomVehicle) return customVehicle.propellantMassKg;
    if (activeArch && launchVehicle && activePreset) {
      const scale = launchVehicle.massT / Math.max(1, activeArch.massT);
      return Math.round(activePreset.propellantMassKg * scale);
    }
    return activePreset?.propellantMassKg ?? 1_200_000;
  }, [isCustomVehicle, customVehicle.propellantMassKg, activeArch, launchVehicle, activePreset]);

  const vehicleTwr =
    activeArch && launchVehicle
      ? (launchVehicle.lunar?.liftoffTWR ?? liftoffTWR(activeArch.thrustKN, launchVehicle.massT))
      : null;
  const twrInvalid = vehicleTwr !== null && vehicleTwr <= 1;
  const vehicleMaxSlope = launchVehicle?.lunar?.maxSlopeDeg ?? null;

  const [bodies, setBodies] = useState<BodiesResponse | null>(null);

  const [panelTab, setPanelTab] = useState<PanelTab>("sites");
  /** Row whose coordinates were just copied (shows "Copied" for a moment). */
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyCoords = (key: string, latDeg: number, lonDeg: number) => {
    const text = `${latDeg.toFixed(5)}, ${lonDeg.toFixed(5)}`;
    navigator.clipboard?.writeText(text).then(
      () => {
        setCopiedKey(key);
        if (copiedTimer.current) clearTimeout(copiedTimer.current);
        copiedTimer.current = setTimeout(() => setCopiedKey(null), 1400);
      },
      () => undefined,
    );
  };
  const [panelOpen, setPanelOpen] = useState(true);
  /** The landing-site list is collapsed by default; the header toggles it. */
  const [sitesOpen, setSitesOpen] = useState(false);

  // Launch & camera state
  const [preparingLaunch, setPreparingLaunch] = useState(false);
  const [launched, setLaunched] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [speed, setSpeed] = useState<1 | 2 | 4>(1);
  const launchStartTimerRef = useRef<number | null>(null);
  const earthViewSinceRef = useRef<number | null>(null);

  function clearLaunchTimer() {
    if (launchStartTimerRef.current !== null) {
      window.clearTimeout(launchStartTimerRef.current);
      launchStartTimerRef.current = null;
    }
    setPreparingLaunch(false);
  }

  useEffect(() => {
    return () => {
      if (launchStartTimerRef.current !== null) window.clearTimeout(launchStartTimerRef.current);
    };
  }, []);

  // Respond cleanly to navbar Brand / Moon / Home reset actions
  useEffect(() => {
    if (homeResetCount === 0) return;
    clearLaunchTimer();
    setLaunched(false);
    setPlaying(false);
    setProgress(0);
    setPanelTab("sites");
  }, [homeResetCount]);

  useEffect(() => {
    let alive = true;
    const startUtc = timeline.launchUtc;
    const endUtc = longTermAnalysis
      ? new Date(Date.parse(startUtc) + ONE_MONTH_MS).toISOString().replace(/\.\d{3}Z$/, "Z")
      : stayMetrics.surfaceEndUtc;
    api
      .bodies({ utc: stayBodiesUtcs({ departureUtc: startUtc, surfaceEndUtc: endUtc }) })
      .then((r) => {
        if (alive) setBodies(r);
      })
      .catch(() => {
        // Live API blip / CORS — keep prior bodies; avoid Next.js console-error overlay.
        if (alive) setBodies(null);
      });
    return () => {
      alive = false;
    };
  }, [timeline.launchUtc, stayMetrics.surfaceEndUtc, longTermAnalysis]);

  // Sun, Earth and Moon at the viewing time: what the globe shows whenever no flight is playing.
  const [viewBodies, setViewBodies] = useState<BodiesResponse | null>(null);
  useEffect(() => {
    let alive = true;
    const t = Date.parse(viewUtc);
    const timer = window.setTimeout(() => {
      api
        .bodies({ utc: [viewUtc, new Date(t + 12 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z")] })
        .then((r) => {
          if (alive) setViewBodies(r);
        })
        .catch(() => {
          if (alive) setViewBodies(null);
        });
    }, 150); // dragging the time control fires many changes; ask for the instant it settles on
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [viewUtc]);

  // Merge full mission stay bodies with view instant bodies so celestial motions never clamp during scrubbing
  const sceneBodies = useMemo<BodiesResponse | null>(() => {
    if (!bodies && !viewBodies) return null;
    if (!viewBodies) return bodies;
    if (!bodies) return viewBodies;
    const sampleMap = new Map<string, BodiesResponse["samples"][number]>();
    for (const s of bodies.samples) sampleMap.set(s.utc, s);
    for (const s of viewBodies.samples) sampleMap.set(s.utc, s);
    return { frame: "ECI_J2000", samples: Array.from(sampleMap.values()) };
  }, [bodies, viewBodies]);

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
      .catch(() => {
        if (alive) setMoonTrack(null);
      });
    return () => {
      alive = false;
    };
  }, [traj?.departureUtc, traj?.arrivalUtc]);

  // A new trajectory (inputs or vehicle changed) resets the flight animation.
  useEffect(() => {
    clearLaunchTimer();
    setLaunched(false);
    setPlaying(false);
    setProgress(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [traj, trajLoading]);

  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    let last = performance.now();

    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      setProgress((prev) => {
        const next = prev + dt * 0.058 * speed;
        if (next >= 1) {
          setPlaying(false);
          onFlightPlayedOut.current();
          return 1;
        }
        return next;
      });
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, speed]);

  // The trajectory is drawn only after a launch; the rocket square hides it again.
  const shownTraj = trajectoryShown ? traj : null;

  // ---- Mission-wide slider ----
  // Without a trajectory it scrubs the view time from launch to the end of the stay. With one, the
  // same span is used: launch -> landing drives the flight, landing -> end of stay the view time.
  // The slider runs from launch to the end of the stay. While dragging or playing, only a local
  // scrub instant moves (globe lighting from skyAt, no API); releasing or pausing commits it as
  // the view time, which is when /bodies is asked again.
  const viewStartMs = Date.parse(timeline.launchUtc);
  const viewEndMs = longTermAnalysis
    ? viewStartMs + 28 * 86_400_000
    : Math.max(viewStartMs + 3_600_000, Date.parse(stayMetrics.surfaceEndUtc));
  const [scrubUtc, setScrubUtc] = useState<string | null>(null);
  const [viewPlaying, setViewPlaying] = useState(false);
  const scrubMsRef = useRef<number | null>(null);
  const shownViewUtc = scrubUtc ?? viewUtc;
  const viewFrac = Math.min(1, Math.max(0, (Date.parse(shownViewUtc) - viewStartMs) / (viewEndMs - viewStartMs)));
  const scrubSky = useMemo(() => (scrubUtc ? skyAt(scrubUtc) : null), [scrubUtc]);
  const globeSky = scrubSky ?? viewSky;
  const isoAt = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

  // Middle of the mission window (launch to end of stay): the blue orbit ring is built around it once,
  // from DE440 samples every 2 h over one sidereal month (so no gaps where the ring would be guessed).
  const orbitCenterUtc = useMemo(
    () => new Date((viewStartMs + viewEndMs) / 2).toISOString().replace(/\.\d{3}Z$/, "Z"),
    [viewStartMs, viewEndMs],
  );
  const [orbitTrack, setOrbitTrack] = useState<BodiesResponse | null>(null);
  useEffect(() => {
    let alive = true;
    const c = Date.parse(orbitCenterUtc);
    const half = (27.321661 * 86_400_000) / 2;
    const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
    api
      .bodies({ utc: bodiesTrackUtcs(iso(c - half), iso(c + half), 120) })
      .then((r) => {
        if (alive) setOrbitTrack(r);
      })
      .catch(() => {
        if (alive) setOrbitTrack(null);
      });
    return () => {
      alive = false;
    };
  }, [orbitCenterUtc]);

  // Dense samples over the whole slider span, so scrubbing moves the Sun, Earth and Moon smoothly
  // (interpolated locally; no request per frame), with or without a trajectory.
  const [viewTrackRes, setViewTrackRes] = useState<BodiesResponse | null>(null);
  useEffect(() => {
    let alive = true;
    const stepMin = Math.max(60, Math.ceil((viewEndMs - viewStartMs) / 60_000 / 600));
    api
      .bodies({ utc: bodiesTrackUtcs(isoAt(viewStartMs), isoAt(viewEndMs), stepMin) })
      .then((r) => {
        if (alive) setViewTrackRes(r);
      })
      .catch(() => {
        if (alive) setViewTrackRes(null);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewStartMs, viewEndMs]);
  const viewTrack = useMemo(() => bodiesTrack(viewTrackRes), [viewTrackRes]);
  const shownBodies = useMemo<BodiesResponse | null>(() => {
    if (!viewTrack) return null;
    const t = Date.parse(shownViewUtc);
    const { tMs, samples } = viewTrack;
    const n = samples.length;
    if (t < tMs[0] || t > tMs[n - 1]) return null;
    const moon = moonAtUtcMs(viewTrack, t);
    let i = 0;
    while (i < n - 2 && tMs[i + 1] <= t) i++;
    const j = Math.min(n - 1, i + 1);
    const u = tMs[j] > tMs[i] ? (t - tMs[i]) / (tMs[j] - tMs[i]) : 0;
    const a = samples[i].sunPosKm;
    const b = samples[j].sunPosKm;
    return {
      frame: "ECI_J2000",
      samples: [{
        utc: shownViewUtc,
        moonPosKm: moon.moonPosKm,
        sunPosKm: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u],
        moonQuat: moon.moonQuat,
      }],
    };
  }, [viewTrack, shownViewUtc]);

  function moveScrub(ms: number) {
    scrubMsRef.current = ms;
    setScrubUtc(isoAt(ms));
  }
  function commitScrub() {
    if (scrubMsRef.current !== null) setViewUtc(isoAt(scrubMsRef.current));
    scrubMsRef.current = null;
    setScrubUtc(null);
  }
  const landingMs = Math.min(viewEndMs, Math.max(viewStartMs, Date.parse(timeline.landingUtc)));
  const landingFrac = (landingMs - viewStartMs) / (viewEndMs - viewStartMs);
  const afterLanding = progress >= 1 && Date.parse(shownViewUtc) > landingMs;
  const missionFrac = !shownTraj ? viewFrac : afterLanding ? viewFrac : progress * landingFrac;

  // The flight played to the end by Play: carry on through the stay.
  const onFlightPlayedOut = useRef<() => void>(() => {});
  onFlightPlayedOut.current = () => {
    if (!shownTraj) return;
    scrubMsRef.current = landingMs;
    setScrubUtc(isoAt(landingMs));
    setViewPlaying(true);
  };

  function scrubMission(frac: number) {
    clearLaunchTimer();
    setPlaying(false);
    setViewPlaying(false);
    if (!launched && frac > 0) setLaunched(true);
    if (frac <= landingFrac) {
      setProgress(landingFrac > 0 ? frac / landingFrac : 1);
      scrubMsRef.current = null;
      setScrubUtc(null);
    } else {
      setProgress(1);
      moveScrub(viewStartMs + frac * (viewEndMs - viewStartMs));
    }
  }

  function setViewTimeNow(utc: string) {
    setViewPlaying(false);
    scrubMsRef.current = null;
    setScrubUtc(null);
    setViewUtc(utc);
  }

  // Play: the whole launch-to-end-of-stay window in 30 s at 1x.
  useEffect(() => {
    if (!viewPlaying) return;
    let rafId = 0;
    let last = performance.now();
    if (scrubMsRef.current === null) {
      const cur = Date.parse(viewUtc);
      scrubMsRef.current = cur >= viewEndMs || cur < viewStartMs ? viewStartMs : cur;
    }
    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      const next = (scrubMsRef.current ?? viewStartMs) + (dt * (viewEndMs - viewStartMs) * speed) / 30;
      if (next >= viewEndMs) {
        moveScrub(viewEndMs);
        setViewPlaying(false);
        return;
      }
      moveScrub(next);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewPlaying, speed, viewStartMs, viewEndMs]);

  // Pausing (or reaching the end) commits the instant reached.
  useEffect(() => {
    if (!viewPlaying && scrubMsRef.current !== null && scrubUtc !== null) commitScrub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewPlaying]);

  const missionParams = launchVehicle?.mission ?? MISSION_DEFAULT;
  const landingLimits = useMemo(() => landingLimitsFromMission(missionParams), [missionParams]);
  const surfaceStayHours = stayMetrics.stayDays * 24;

  const selectedLandingRisk = useMemo(
    () => scoreLandingRisk(site, landingLimits),
    [site, landingLimits],
  );

  /** Skyline / illumination helper for the Sites panel (not the landing-risk score). */
  const selectedSiteSky = useMemo(
    () =>
      computeSiteScore(site, undefined, 0, vehicleMaxSlope, {
        startDate: stayMetrics.startDate,
        endDate: stayMetrics.endDate,
      }),
    [site, vehicleMaxSlope, stayMetrics.startDate, stayMetrics.endDate],
  );

  const [apiRisk, setApiRisk] = useState<RiskEvaluateResponse | null>(null);
  const [apiRiskError, setApiRiskError] = useState<string | null>(null);
  const [missionSite, setMissionSite] = useState<MissionSiteResponse | null>(null);
  const [missionMap, setMissionMap] = useState<MissionMapResponse | null>(null);
  const [missionMapError, setMissionMapError] = useState<string | null>(null);

  const missionWindowDays = Math.min(
    MISSION_WINDOW_MAX_DAYS,
    Math.max(1 / 24, surfaceStayHours / 24),
  );
  const stayExceedsMissionWindow = surfaceStayHours / 24 > MISSION_WINDOW_MAX_DAYS;

  const [liveRiskPending, setLiveRiskPending] = useState(false);
  const [riskRetryNonce, setRiskRetryNonce] = useState(0);
  // Bumped when a live score is saved, so the sites list picks it up.
  const [savedScores, setSavedScores] = useState(0);

  // Everything a live score depends on besides the site (the cache key, with the site).
  const scoreMission = useMemo<ScoreMission>(
    () => ({
      launchUtc: stayMetrics.departureUtc,
      transferHours: (Date.parse(stayMetrics.arrivalUtc) - Date.parse(stayMetrics.departureUtc)) / 3_600_000,
      surfaceDays: surfaceStayHours / 24,
      limits: landingLimits,
    }),
    [stayMetrics.departureUtc, stayMetrics.arrivalUtc, surfaceStayHours, landingLimits],
  );

  useEffect(() => {
    let cancelled = false;
    setApiRiskError(null);
    setApiRisk(null);
    setMissionSite(null);
    setLiveRiskPending(true);
    if (!timelineReady) return;

    // Already scored for this mission (this visit or an earlier one): no request.
    const key = scoreKey(site, scoreMission);
    const cached = api.mock ? undefined : getCachedScore(key);
    if (cached) {
      setApiRisk(cached.risk);
      setMissionSite(cached.missionSite);
      setLiveRiskPending(false);
      return;
    }

    // Debounced: date inputs fire on every edit and the live API queues requests (~40 s each).
    const timer = setTimeout(() => {
      if (api.mock) {
        api
          .risk({
            site: { latDeg: site.latDeg, lonDeg: site.lonDeg },
            landingUtc: stayMetrics.arrivalUtc,
            surfaceStayHours,
            spacecraftId: activePreset?.id ?? "placeholder-lander",
            overrides: { ...landingLimits },
          })
          .then((r) => {
            if (!cancelled) setApiRisk(r);
          })
          .catch((e) => {
            if (!cancelled) setApiRiskError(String(e));
          })
          .finally(() => {
            if (!cancelled) setLiveRiskPending(false);
          });
        return;
      }
      // The centre /mission/site answer also feeds the mission panel.
      scoreLanding(
        {
          site: { latDeg: site.latDeg, lonDeg: site.lonDeg },
          launchUtc: scoreMission.launchUtc,
          transferHours: scoreMission.transferHours,
          surfaceDays: scoreMission.surfaceDays,
          ...scoreMission.limits,
        },
        api.missionSite,
      )
        .then((score) => {
          if (cancelled) return;
          const centre = score.samples[0] ?? null;
          const sigma = Math.round(landingLimits.landingAccuracyM);
          const points =
            score.footprint.length > 1
              ? ` Expected over a normal landing dispersion, σ = ${sigma} m (${score.footprint.length} points); P(all gates pass) = ${Math.round(score.passProbability * 100)}%.`
              : ` Landing dispersion σ = ${sigma} m stays inside the 1 km cell: scored at the centre.`;
          const risk: RiskEvaluateResponse = {
            ...score.result,
            placeholder: false,
            notes:
              (stayExceedsMissionWindow
                ? `Scored from /mission/site (first ${MISSION_WINDOW_MAX_DAYS} d of the stay).`
                : "Scored from /mission/site (Sun/Earth hidden gaps + DEM landable curve).") + points,
          };
          saveScore(key, risk, centre);
          setSavedScores((n) => n + 1);
          setMissionSite(centre);
          setApiRisk(risk);
        })
        .catch((e) => {
          if (!cancelled) setApiRiskError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => {
          if (!cancelled) setLiveRiskPending(false);
        });
    }, 700);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [site.latDeg, site.lonDeg, stayMetrics.arrivalUtc, surfaceStayHours, stayExceedsMissionWindow, activePreset?.id, landingLimits, scoreMission, riskRetryNonce, timelineReady]);

  // One whole-Moon map per mission: its `images` cover every live layer, so switching layer chips
  // never triggers another server job. It is requested when the site opens and again on every
  // mission confirm (each confirm stores a new launchVehicle object). Long-term analysis asks
  // /mission/longterm (one 18.6-year nodal cycle) instead of /mission/map for the stay window.
  const [mapConfirmCount, setMapConfirmCount] = useState(0);
  useEffect(() => {
    if (launchVehicle) setMapConfirmCount((n) => n + 1);
  }, [launchVehicle]);
  const missionMapKey = [
    longTermAnalysis ? "longterm" : `${stayMetrics.arrivalUtc}|${missionWindowDays}`,
    landingLimits.batteryAutonomyHours,
    landingLimits.maxCommsOutageHours,
    landingLimits.maxLandingSlopeDeg,
    landingLimits.maxRoughnessM,
    landingLimits.landingAccuracyM,
    mapConfirmCount,
  ].join("|");
  const [loadedMissionMapKey, setLoadedMissionMapKey] = useState<string | null>(null);
  const [failedMissionMapKey, setFailedMissionMapKey] = useState<string | null>(null);
  const [mapInFlightKey, setMapInFlightKey] = useState<string | null>(null);
  const mapInFlightRef = useRef<string | null>(null);
  const latestMapKeyRef = useRef(missionMapKey);
  latestMapKeyRef.current = missionMapKey;
  const wantMissionMap = !api.mock;
  const missionMapIsCurrent = missionMap !== null && loadedMissionMapKey === missionMapKey;
  // The server shares one GPU: a map running alongside /mission/site made the site score take ~3 min.
  const mapWaitingForScore = wantMissionMap && !missionMapIsCurrent && liveRiskPending;
  const missionMapBusy = mapInFlightKey === missionMapKey || mapWaitingForScore;

  useEffect(() => {
    if (!wantMissionMap || missionMapIsCurrent || liveRiskPending || !timelineReady) return;
    if (failedMissionMapKey === missionMapKey) return;
    // One map job at a time; a finished stale job clears mapInFlightKey and re-runs this effect.
    if (mapInFlightRef.current !== null) return;

    const requestKey = missionMapKey;
    // Long term: the battery / comms limits are for one stay; over 18.6 years the longest darkness
    // and blackout exceed them almost everywhere, which left no passing cells. There only the slope
    // limit filters, and sites are ranked by the cycle averages.
    // landingSigmaM: the viability layers and best sites are the expectation over a normal
    // landing dispersion with sigma = the mission's landing standard deviation (same as the site score).
    const common = {
      layer: "viability",
      top: 20,
      maxImageWidth: 2048,
      landingSigmaM: landingLimits.landingAccuracyM,
      constraints: longTermAnalysis
        ? { maxSlopeDeg: landingLimits.maxLandingSlopeDeg, maxRoughnessM: landingLimits.maxRoughnessM }
        : {
            maxDarkHours: landingLimits.batteryAutonomyHours,
            maxBlackoutHours: landingLimits.maxCommsOutageHours,
            maxSlopeDeg: landingLimits.maxLandingSlopeDeg,
            maxRoughnessM: landingLimits.maxRoughnessM,
          },
    } as const;
    const request = () =>
      longTermAnalysis
        ? api.missionLongTerm(common)
        : api.missionMap({ ...common, startUtc: stayMetrics.arrivalUtc, days: missionWindowDays });
    const isBusy429 = (err: unknown) => /429|another map is being computed/i.test(String(err));
    const finish = () => {
      mapInFlightRef.current = null;
      setMapInFlightKey(null);
    };
    const load = (attempt: number) => {
      request()
        .then((m) => {
          setMissionMap(m);
          setLoadedMissionMapKey(requestKey);
          setMissionMapError(null);
          finish();
        })
        .catch((e) => {
          const stillWanted = latestMapKeyRef.current === requestKey;
          if (stillWanted && isBusy429(e) && attempt < 15) {
            setMissionMapError(`Live map busy on the server — retry ${attempt + 1}/15…`);
            setTimeout(() => load(attempt + 1), 3000);
            return;
          }
          if (stillWanted) {
            setMissionMapError(e instanceof Error ? e.message : String(e));
            setFailedMissionMapKey(requestKey);
          }
          finish();
        });
    };

    // Debounced like the site score so date edits don't stack server-side map jobs.
    const timer = setTimeout(() => {
      mapInFlightRef.current = requestKey;
      setMapInFlightKey(requestKey);
      setMissionMapError(null);
      load(0);
    }, 700);
    return () => clearTimeout(timer);
    // missionMapKey captures every request input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantMissionMap, missionMapKey, missionMapIsCurrent, liveRiskPending, mapInFlightKey, failedMissionMapKey, timelineReady]);

  const displayedRisk: LandingRiskResult = apiRisk
    ? {
        viability: apiRisk.viability,
        risk: apiRisk.risk,
        suitable: apiRisk.suitable,
        failedGates: apiRisk.failedGates,
        factors: apiRisk.factors,
        weights: RISK_WEIGHTS,
        diskRadiusM: apiRisk.diskRadiusM,
      }
    : selectedLandingRisk;
  const riskScoring = !api.mock && liveRiskPending && !apiRisk;
  const riskUnavailable = !api.mock && !liveRiskPending && !apiRisk;
  const riskHeadline = riskScoring
    ? ""
    : riskUnavailable
      ? "No live score"
      : displayedRisk.suitable
        ? `${Math.round(displayedRisk.viability)} / 100`
        : "";

  /**
   * Sites list and pins: the selected site matches Landing Viability; the others use their saved
   * live score for this mission when there is one, otherwise the local placeholder (marked).
   */
  const allRankedSites = useMemo(() => {
    const scored = sites.map((s) => {
      if (s.id === site.id) return { site: s, risk: displayedRisk, live: Boolean(apiRisk && !apiRisk.placeholder) };
      const saved = api.mock ? undefined : getCachedScore(scoreKey(s, scoreMission));
      return saved
        ? { site: s, risk: { ...saved.risk, weights: RISK_WEIGHTS } as LandingRiskResult, live: true }
        : { site: s, risk: scoreLandingRisk(s, landingLimits), live: false };
    });
    return scored.sort((a, b) => {
      if (a.risk.suitable !== b.risk.suitable) return a.risk.suitable ? -1 : 1;
      return b.risk.viability - a.risk.viability;
    });
    // savedScores: re-read the cache after a new live score is saved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landingLimits, site.id, displayedRisk, apiRisk, scoreMission, savedScores]);

  const rankedSites = allRankedSites;

  const autoFocus: SpaceCameraFocus = launched
    ? progress >= 0.44
      ? "arrival"
      : "earth"
    : "moon";
  const effectiveFocus = autoFocus;

  useEffect(() => {
    if (effectiveFocus === "earth") {
      if (earthViewSinceRef.current === null) {
        earthViewSinceRef.current = performance.now();
      }
    } else {
      earthViewSinceRef.current = null;
    }
  }, [effectiveFocus]);

  const moonTrackIndex = useMemo(() => bodiesTrack(moonTrack), [moonTrack]);
  const liveTelemetry = useMemo(() => {
    if (!traj) return null;
    const depMs = Date.parse(traj.departureUtc);
    const moonVelAt = moonTrackIndex
      ? (tS: number) => moonAtUtcMs(moonTrackIndex, depMs + tS * 1000).moonVelKmS
      : null;
    return computeLiveFlightTelemetry(traj, progress, totalPropellantKg, vehicleTwr, moonVelAt);
  }, [traj, progress, totalPropellantKg, vehicleTwr, moonTrackIndex]);

  // Hiding the trajectory resets the flight.
  useEffect(() => {
    if (!trajectoryShown) resetFlight();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trajectoryShown]);

  const layerOptions = RISK_LAYER_OPTIONS.filter(
    (l) => l.id !== "elevation" && (!api.mock || l.id !== "roughness"),
  );
  const activeLayerMeta =
    layerOptions.find((l) => l.id === activeLayerId) ?? layerOptions[0];
  const is3DHeatmapActive = showRiskOverlay3D || panelTab === "risk";
  const layerIsLive = (meta: RiskLayerMeta) => !api.mock && Boolean(meta.apiImageLayer);
  const activeLayerIsLive = layerIsLive(activeLayerMeta);
  const liveLayerImage = useMemo(() => {
    if (!activeLayerIsLive || !missionMap || !missionMapIsCurrent) return null;
    const want = activeLayerMeta.apiImageLayer;
    // A server without the viability layers (no slope/roughness data) still has the pass map.
    const img =
      missionMap.images.find((i) => i.layer === want) ??
      (want === "viability" ? missionMap.images.find((i) => i.layer === "pass") : undefined) ??
      (want === "pass" || want === "viability"
        ? { layer: "pass", url: missionMap.imageUrl, description: missionMap.legend.description, min: null, max: null, note: null, colors: missionMap.legend.colors ?? null }
        : null);
    if (!img) return null;
    const src = api.mapImageUrl(missionMap, img.url);
    return src ? { ...img, src } : null;
  }, [activeLayerIsLive, activeLayerMeta.apiImageLayer, missionMap, missionMapIsCurrent]);
  // Live layers come only from /mission/map images; the synthetic globe paint is never shown in their place.
  const globeLayer =
    !is3DHeatmapActive || activeLayerIsLive
      ? ("none" as const)
      : activeLayerMeta.id === "roughness"
        ? ("slope" as const)
        : activeLayerMeta.id;
  const globeLayerImageUrl = is3DHeatmapActive ? (liveLayerImage?.src ?? null) : null;
  const globeHighlights = useMemo(
    () =>
      liveLayerImage && missionMap ? missionMap.topSites.slice(0, 10).map((t) => t.site) : undefined,
    [liveLayerImage, missionMap],
  );
  function handleLaunchClick() {
    clearLaunchTimer();
    if (!traj || twrInvalid) return;
    setTrajectoryShown(true);
    if (!hasSelectedVehicle) {
      setHasSelectedVehicle(true);
    }

    const elapsedEarthMs =
      earthViewSinceRef.current !== null ? performance.now() - earthViewSinceRef.current : 0;
    const waitMs = Math.max(0, 1100 - elapsedEarthMs);

    setProgress(0);
    setLaunched(true);

    if (waitMs <= 80) {
      setPreparingLaunch(false);
      setPlaying(true);
    } else {
      setPlaying(false);
      setPreparingLaunch(true);
      launchStartTimerRef.current = window.setTimeout(() => {
        launchStartTimerRef.current = null;
        setPreparingLaunch(false);
        setPlaying(true);
      }, waitMs);
    }
  }

  // "New Launch" in the top bar: once its setup is confirmed, play the launch here as soon as
  // the trajectory for the new configuration has loaded.
  // The LAUNCH square shows what happens: waiting for the trajectory, or why there is no launch.
  const [autoLaunchPending, setAutoLaunchPending] = useState(false);
  useEffect(() => {
    if (launchRequest === 0) return;
    setAutoLaunchPending(true);
    setLaunchStatus({ kind: "waiting" });
    // A failed or timed-out trajectory is asked for again on every LAUNCH.
    if (!trajLoading && !traj) retryTrajectory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launchRequest]);
  useEffect(() => {
    if (!autoLaunchPending || trajLoading) return;
    setAutoLaunchPending(false);
    if (traj && !twrInvalid) {
      setLaunchStatus({ kind: "idle" });
      handleLaunchClick();
    } else if (twrInvalid) {
      setLaunchStatus({ kind: "error", message: "Lift-off TWR is 1 or less: lower the mass in the mission setup." });
    } else {
      setLaunchStatus({
        kind: "error",
        message: `No trajectory${trajectoryError ? `: ${trajectoryError}` : " from the API"}. Press LAUNCH to retry.`,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLaunchPending, trajLoading, traj, twrInvalid]);

  // ---- Site comparison (side panel from the COMPARE nav square; colours match the rings on the Moon) ----
  const [compare, setCompare] = useState<CompareSite[]>([]);
  useEffect(() => setCompareCount(compare.length), [compare.length, setCompareCount]);
  const siteKey = `${site.latDeg.toFixed(5)},${site.lonDeg.toFixed(5)}`;
  const inCompare = compare.some((c) => c.key === siteKey);
  function addToCompare() {
    if (inCompare || compare.length >= COMPARE_MAX) return;
    const used = new Set(compare.map((c) => c.color));
    const color = COMPARE_COLORS.find((c) => !used.has(c)) ?? COMPARE_COLORS[0];
    const name = site.id === "custom" ? formatLatLon(site.latDeg, site.lonDeg) : site.name;
    setCompare((cs) => [...cs, { key: siteKey, name, latDeg: site.latDeg, lonDeg: site.lonDeg, color }]);
  }
  // Viability per compared site: live for the selected site or a cached live score, else the estimate.
  const compareRisk = useMemo(() => {
    const out: Record<string, { value: number; live: boolean }> = {};
    for (const c of compare) {
      if (c.key === siteKey) {
        if (!riskScoring) out[c.key] = { value: displayedRisk.viability, live: Boolean(apiRisk && !apiRisk.placeholder) };
        continue;
      }
      const p = { latDeg: c.latDeg, lonDeg: c.lonDeg };
      const saved = api.mock ? undefined : getCachedScore(scoreKey(p, scoreMission));
      const cat = sites.find((x) => Math.abs(x.latDeg - c.latDeg) < 1e-6 && Math.abs(x.lonDeg - c.lonDeg) < 1e-6);
      out[c.key] = saved
        ? { value: saved.risk.viability, live: true }
        : { value: scoreLandingRisk(cat ?? ({ ...site, ...p } as Site), landingLimits).viability, live: false };
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compare, siteKey, riskScoring, displayedRisk, apiRisk, scoreMission, landingLimits, savedScores]);
  const compareMarkers = useMemo(() => compare.map(({ latDeg, lonDeg, color }) => ({ latDeg, lonDeg, color })), [compare]);

  function resetFlight() {
    clearLaunchTimer();
    setPlaying(false);
    setLaunched(false);
    setProgress(0);
  }

  function cycleSpeed() {
    setSpeed((prev) => (prev === 1 ? 2 : prev === 2 ? 4 : 1));
  }

  const activeSceneUtc = useMemo(() => {
    if (shownTraj && progress < 1 && (launched || progress > 0)) {
      const depMs = Date.parse(shownTraj.departureUtc);
      const arrMs = Date.parse(shownTraj.arrivalUtc);
      const currentMs = depMs + Math.max(0, Math.min(1, progress)) * (arrMs - depMs);
      return new Date(currentMs).toISOString().replace(/\.\d{3}Z$/, "Z");
    }
    // Flight finished but the stay not entered yet: hold the scene at touchdown (no jump to the
    // view time, which may be days away).
    if (shownTraj && launched && progress >= 1 && !afterLanding) return shownTraj.arrivalUtc;
    return shownViewUtc;
  }, [shownTraj, progress, launched, shownViewUtc, afterLanding]);

  const currentSceneSky = useMemo(() => skyAt(activeSceneUtc), [activeSceneUtc]);

  return (
    <div className="fullbleed-shell">
      <div className="stage fullbleed-stage">
        <SpaceScene
          bodies={launched && !afterLanding ? bodies : (shownBodies ?? viewBodies ?? bodies)}
          moonTrack={moonTrack}
          timeIndex={0}
          currentTimeUtc={activeSceneUtc}
          orbitCenterUtc={orbitCenterUtc}
          orbitTrack={orbitTrack}
          trajectory={shownTraj}
          trajectoryProgress={progress}
          sites={sites}
          selectedSiteId={site.id}
          onSelectSite={setSiteId}
          selectedPoint={site}
          onSelectPoint={selectPoint}
          onStandOnPoint={(p) => {
            selectPoint(p);
            setSurfaceMode("full");
          }}
          focus={effectiveFocus}
          launchSite={activeLaunchSite}
          isLaunching={launched && playing}
          activeLayer={globeLayer}
          layerImageUrl={globeLayerImageUrl}
          layerHighlights={globeHighlights}
          compareMarkers={compareMarkers}
          subSolar={currentSceneSky.subSolar}
          subEarth={currentSceneSky.subEarth}
        />
      </div>

      {!panelOpen && (
        <button
          type="button"
          className="panel-toggle-btn hud-reopen-btn"
          onClick={() => setPanelOpen(true)}
          aria-label="Show telemetry panel"
          title="Show panel"
        >
          <HudIcon name="panel" />
          <span className="panel-toggle-label">Sites &amp; telemetry</span>
        </button>
      )}

      {panelOpen && (
        <aside className="minimal-panel hud-panel" aria-label="Mission telemetry and risk">
          <div className="hud-header">
            <div className="hud-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === "sites"}
                className={panelTab === "sites" ? "active" : ""}
                onClick={() => setPanelTab("sites")}
              >
                Sites
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === "risk"}
                className={panelTab === "risk" ? "active" : ""}
                onClick={() => setPanelTab("risk")}
              >
                Layers
              </button>
            </div>

            <button
              type="button"
              className={`hud-text-btn ${is3DHeatmapActive ? "active" : ""}`}
              onClick={() => {
                if (panelTab === "risk") {
                  setPanelTab("sites");
                  setShowRiskOverlay3D(false);
                } else {
                  setShowRiskOverlay3D(!showRiskOverlay3D);
                }
              }}
              aria-pressed={is3DHeatmapActive}
              title="Show or hide the risk heatmap on the 3D Moon"
            >
              <HudIcon name="globe" />
              Moon heatmap
            </button>

            <button
              type="button"
              className="hud-icon-btn"
              onClick={() => setPanelOpen(false)}
              aria-label="Close panel"
              title="Close panel"
            >
              <HudIcon name="close" />
            </button>
          </div>

          {panelTab === "sites" && (
            <div className="panel-body hud-body">
              <section className="hud-section" aria-label="Selected site summary">
                <div className="hud-site-head">
                  <h2 title={site.name}>{site.name}</h2>
                  {apiRiskError ? (
                    <StatusDot kind="error" title="Risk API unreachable" />
                  ) : riskScoring ? (
                    <StatusDot kind="busy" title="Scoring this site" />
                  ) : apiRisk && !apiRisk.placeholder ? (
                    <StatusDot kind="live" title="Live score" />
                  ) : (
                    <StatusDot kind="est" title="Local estimate" />
                  )}
                </div>

                <LandingFactorList risk={displayedRisk} />
              </section>

              <section className="hud-section" aria-label="Mission summary">
                <h3 className="hud-title">
                  Mission
                </h3>
                <dl className="hud-kv">
                  <div>
                    <dt>Lunar stay</dt>
                    <dd>{stayMetrics.shortLabel}</dd>
                  </div>
                  <div>
                    <dt>Moon</dt>
                    <dd>
                      {stayMetrics.phaseLabel.split(" · ")[1] ?? stayMetrics.phaseLabel} · {stayMetrics.moonIllumPct}%
                    </dd>
                  </div>
                  <div>
                    <dt>Launch</dt>
                    <dd>{stayMetrics.departureUtc.slice(0, 16).replace("T", " ")}Z</dd>
                  </div>
                </dl>
              </section>

              <section className="hud-section" aria-label="Surface sky">
                <h3 className="hud-title">
                  Sky at the site
                </h3>
                <div className="hud-cells cols-2">
                  {missionSite ? (
                    <>
                      <HudCell
                        label="Sunlight"
                        value={(missionSite.sun.visibleFraction * 100).toFixed(0)}
                        unit="%"
                      />
                      <HudCell
                        label="Longest dark"
                        value={`≤${missionSite.sun.longestHiddenHours.toFixed(1)}`}
                        unit="h"
                      />
                      <HudCell
                        label="Earth in view"
                        value={(missionSite.earth.visibleFraction * 100).toFixed(0)}
                        unit="%"
                      />
                      <HudCell
                        label="Longest no-Earth"
                        value={`≤${missionSite.earth.longestHiddenHours.toFixed(1)}`}
                        unit="h"
                      />
                    </>
                  ) : (
                    <>
                      <HudCell label="Sunlight" value={String(selectedSiteSky.sunlitPct)} unit="%" />
                      <HudCell
                        label="Sun elevation"
                        value={signed(selectedSiteSky.meanSunElDeg)}
                        unit="° avg"
                      />
                      <HudCell
                        label="Earth in view"
                        value={String(selectedSiteSky.earthVisPct)}
                        unit="%"
                      />
                      <HudCell
                        label="Earth elevation"
                        value={signed(selectedSiteSky.meanEarthElDeg)}
                        unit="° avg"
                      />
                    </>
                  )}
                </div>
              </section>

              <MissionCheck
                site={{ latDeg: site.latDeg, lonDeg: site.lonDeg }}
                siteName={site.name}
                startUtc={stayMetrics.arrivalUtc}
                endUtc={stayMetrics.surfaceEndUtc}
              />

              <section className="hud-section hud-list-section" aria-label="Candidate landing sites">
                <div className="hud-title-row">
                  <button
                    type="button"
                    className="hud-title hud-collapse-toggle"
                    onClick={() => setSitesOpen((o) => !o)}
                    aria-expanded={sitesOpen}
                    aria-controls="hud-site-list"
                  >
                    <span className={`hud-chevron ${sitesOpen ? "open" : ""}`} aria-hidden>▸</span>
                    Landing sites <span className="hud-count">{Math.min(10, rankedSites.length)}</span>
                    {!sitesOpen && <span className="hud-title-meta hud-collapse-current">{site.name}</span>}
                  </button>
                </div>

                {sitesOpen && (
                <div className="hud-site-list" id="hud-site-list">
                  {rankedSites.slice(0, 10).map(({ site: s, risk, live }, idx) => (
                    <div
                      key={s.id}
                      className={`hud-site-row hud-site-click ${s.id === site.id ? "selected" : ""}`}
                      title={`${s.name} · click to select and copy coordinates`}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        setSiteId(s.id);
                        copyCoords(s.id, s.latDeg, s.lonDeg);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSiteId(s.id);
                          copyCoords(s.id, s.latDeg, s.lonDeg);
                        }
                      }}
                    >
                      <span className="hud-rank">{String(idx + 1).padStart(2, "0")}</span>
                      <span className="hud-site-name">{copiedKey === s.id ? "Coordinates copied" : s.name}</span>
                      <span
                        className={`hud-score ${live ? "" : "estimate"}`}
                        style={{ color: getScoreStroke(risk.viability, risk.suitable) }}
                        title={live ? "Live score from /mission/site" : "Local estimate; select the site for its live score"}
                      >
                        {risk.suitable ? Math.round(risk.viability) : "NO"}
                      </span>
                    </div>
                  ))}
                </div>
                )}
              </section>
            </div>
          )}

          {panelTab === "risk" && (
            <div className="panel-body hud-body">
              <section className="hud-section" aria-label="Global risk layer">
                <div className="hud-title-row">
                  <h3 className="hud-title">
                    Map layer
                    <InfoHotspot label="About this layer" title={activeLayerMeta.title}>
                      <span>{activeLayerIsLive ? activeLayerMeta.liveDescription : activeLayerMeta.description}</span>
                      {activeLayerMeta.isPlaceholder && !activeLayerIsLive && <span>Local estimate, not live data.</span>}
                    </InfoHotspot>
                  </h3>
                  {activeLayerIsLive && missionMapError && !liveLayerImage ? (
                    <StatusDot kind="error" title={missionMapBusy ? "Map busy on the server" : "Live map unavailable"} />
                  ) : activeLayerIsLive && !liveLayerImage ? (
                    <StatusDot kind="busy" title="Computing the map" />
                  ) : liveLayerImage ? (
                    <StatusDot kind="live" title="Live map" />
                  ) : activeLayerMeta.isPlaceholder ? (
                    <StatusDot kind="est" title="Local estimate" />
                  ) : null}
                </div>

                <div className="hud-seg" role="group" aria-label="Layer">
                  {layerOptions.map((layer) => (
                    <button
                      key={layer.id}
                      type="button"
                      className={activeLayerMeta.id === layer.id ? "active" : ""}
                      onClick={() => setActiveLayerId(layer.id)}
                      aria-pressed={activeLayerMeta.id === layer.id}
                      title={`${layer.title}: ${layerIsLive(layer) ? layer.liveDescription : layer.description}`}
                    >
                      <HudIcon name={LAYER_ICONS[layer.id]} />
                      <span>{SHORT_LAYER_LABELS[layer.id]}</span>
                      {layer.isPlaceholder && !layerIsLive(layer) ? <sup>*</sup> : null}
                    </button>
                  ))}
                </div>



                {liveLayerImage && missionMap ? (
                  <LiveLayerMap
                    src={liveLayerImage.src}
                    alt={liveLayerImage.description}
                    region={missionMap.region}
                    aspectRatio={`${missionMap.imageWidth} / ${missionMap.imageHeight}`}
                    sites={sites}
                    selectedSiteId={site.id}
                    highlights={globeHighlights ?? []}
                    footerLeft={
                      liveLayerImage.layer === "pass"
                        ? `${missionMap.cells.passing.toLocaleString()} / ${missionMap.cells.total.toLocaleString()} pass`
                        : liveLayerImage.layer === "viability" && missionMap.cells.viable != null
                          ? `${missionMap.cells.viable.toLocaleString()} / ${missionMap.cells.total.toLocaleString()} viable · σ ${Math.round(missionMap.landingSigmaM ?? landingLimits.landingAccuracyM)} m`
                          : site.name
                    }
                    footerRight={riskHeadline}
                    footerColor={
                      riskScoring || riskUnavailable
                        ? undefined
                        : getScoreStroke(displayedRisk.viability, displayedRisk.suitable)
                    }
                  />
                ) : activeLayerIsLive ? (
                  <div className="risk-map-box">
                    <div
                      className="risk-map-canvas-wrap hud-map-wait"
                      title={
                        mapWaitingForScore
                          ? "Scoring the selected site first; the whole-Moon map starts right after (the server runs one job at a time)."
                          : missionMapBusy
                            ? "Computing the whole-Moon map for this stay (~40 s). Every live layer comes from this one job."
                            : missionMapError
                              ? "Live map unavailable. Landing Viability below is still scored live."
                              : undefined
                      }
                    >
                      {missionMapError && !missionMapBusy && !mapWaitingForScore ? (
                        <HudStatus kind="error" label="Map unavailable" />
                      ) : (
                        <span className="hud-spinner" role="status" aria-label="Loading map" />
                      )}
                    </div>
                    <div className="risk-map-footer">
                      <span className="risk-map-footer-site">{site.name}</span>
                      <span
                        className="risk-map-footer-score"
                        style={{
                          color:
                            riskScoring || riskUnavailable
                              ? undefined
                              : getScoreStroke(displayedRisk.viability, displayedRisk.suitable),
                        }}
                      >
                        {riskHeadline}
                      </span>
                    </div>
                  </div>
                ) : (
                  <SelenographicRiskMap
                    layerId={activeLayerMeta.id}
                    rankedSites={allRankedSites}
                    selectedSiteId={site.id}
                    subSolar={stayMetrics.subSolar}
                    subEarth={stayMetrics.subEarth}
                  />
                )}

                {liveLayerImage ? (
                  liveLayerImage.colors ? (
                    <div className="hud-legend-keys">
                      {Object.entries(liveLayerImage.colors).map(([key, color]) => (
                        <span key={key}>
                          <i style={{ background: color }} />
                          {PASS_LEGEND_LABELS[key] ?? key}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="legend-bar-wrap">
                      <div
                        className="legend-bar"
                        style={{ background: activeLayerMeta.id === "risk" ? RISK_SCALE_CSS : LIVE_METRIC_GRADIENT_CSS }}
                      />
                      <div className="legend-labels">
                        <span>{formatLegendValue(liveLayerImage.min)}</span>
                        <span className="legend-units">{activeLayerMeta.liveUnits ?? liveLayerImage.description}</span>
                        <span>{formatLegendValue(liveLayerImage.max)}</span>
                      </div>
                    </div>
                  )
                ) : !activeLayerIsLive ? (
                  <div className="legend-bar-wrap">
                    <div className="legend-bar" style={{ background: activeLayerMeta.gradientCss }} />
                    <div className="legend-labels">
                      <span>{activeLayerMeta.legendLow}</span>
                      <span className="legend-units">{activeLayerMeta.units}</span>
                      <span>{activeLayerMeta.legendHigh}</span>
                    </div>
                  </div>
                ) : null}
              </section>

              {missionMap && missionMapIsCurrent && missionMap.topSites.length > 0 ? (
                <section className="hud-section hud-list-section" aria-label="Best sites">
                  <div className="hud-title-row">
                    <h3
                      className="hud-title"
                      title={
                        longTermAnalysis
                          ? "Best cells over one lunar nodal cycle (18.6 y): ranked by expected viability under the landing dispersion (σ = landing standard deviation), ties by Sun; Sun and Earth are averages over the cycle, darkness and blackout the longest in it. Kept apart."
                          : "Best cells for this stay: ranked by expected viability under the landing dispersion (σ = landing standard deviation), ties by Sun then shorter darkness. Kept apart."
                      }
                    >
                      Best sites <span className="hud-count">{Math.min(10, missionMap.topSites.length)}</span>
                    </h3>
                    {longTermAnalysis && <span className="hud-count">18.6 y average</span>}
                  </div>
                  <div className="hud-site-list">
                    {missionMap.topSites.slice(0, 10).map((t, idx) => {
                      const selected =
                        Math.abs(site.latDeg - t.site.latDeg) < 1e-6 && Math.abs(site.lonDeg - t.site.lonDeg) < 1e-6;
                      return (
                        <div
                          key={`${t.site.latDeg},${t.site.lonDeg}`}
                          className={`hud-site-row hud-best-row hud-site-click ${selected ? "selected" : ""}`}
                          title={`${formatLatLon(t.site.latDeg, t.site.lonDeg)} · click to select and copy coordinates`}
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            selectPoint(t.site);
                            copyCoords(`best-${idx}`, t.site.latDeg, t.site.lonDeg);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              selectPoint(t.site);
                              copyCoords(`best-${idx}`, t.site.latDeg, t.site.lonDeg);
                            }
                          }}
                        >
                          <span className="hud-rank">{String(idx + 1).padStart(2, "0")}</span>
                          <span className="hud-site-name">
                            {copiedKey === `best-${idx}` ? "Copied" : formatLatLon(t.site.latDeg, t.site.lonDeg)}
                          </span>
                          <span className="hud-best-metrics">
                            {t.viability != null ? (
                              <span
                                title={
                                  t.passProbability != null
                                    ? `Expected viability; P(all gates pass) ${Math.round(t.passProbability * 100)}%`
                                    : "Expected viability"
                                }
                              >
                                ◎ {Math.round(t.viability)}
                              </span>
                            ) : null}
                            <span title="Sun lit fraction">☀ {Math.round(t.sunLitFraction * 100)}%</span>
                            <span title="Longest darkness">◐ {formatSpanHours(t.sunLongestDarkHours)}</span>
                            <span title="Earth visible fraction">⊕ {Math.round(t.earthVisibleFraction * 100)}%</span>
                            <span title="Longest Earth blackout">⊘ {formatSpanHours(t.earthLongestBlackoutHours)}</span>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              <section className="hud-section" aria-label="Landing risk factors">
                <div className="hud-title-row">
                  <h3 className="hud-title">
                    Landing viability
                    <InfoHotspot label="How viability is scored" title="Landing viability">
                      {(
                        [
                          ["Slope", displayedRisk.factors.slope, "°"],
                          ["Relief (1 km)", displayedRisk.factors.roughness, " m"],
                          ["Darkness", displayedRisk.factors.power, " h"],
                          ["No Earth link", displayedRisk.factors.comms, " h"],
                        ] as const
                      ).map(([label, factor, unit]) => (
                        <span key={label} className="info-tip-row">
                          <span>{label} worst / limit</span>
                          <span>
                            {factor.worst.toFixed(unit === " m" ? 2 : 1)}
                            {unit} / {factor.limit}
                            {unit}
                          </span>
                        </span>
                      ))}
                      <span className="info-tip-row"><span>Landing radius</span><span>{displayedRisk.diskRadiusM} m</span></span>
                      <span className="info-tip-row">
                        <span>Surface stay</span>
                        <span>{surfaceStayHours} h{stayExceedsMissionWindow ? ` (first ${MISSION_WINDOW_MAX_DAYS} d)` : ""}</span>
                      </span>
                      {apiRisk?.placeholder && <span>Placeholder DEM / ephemeris.</span>}
                    </InfoHotspot>
                  </h3>
                  <span className="hud-title-actions">
                    {riskUnavailable && apiRiskError ? (
                      <>
                        <StatusDot kind="error" title="Risk API unreachable" />
                        <button
                          type="button"
                          className="hud-icon-btn sm"
                          onClick={() => setRiskRetryNonce((n) => n + 1)}
                          aria-label="Retry"
                          title="Retry"
                        >
                          <HudIcon name="retry" />
                        </button>
                      </>
                    ) : riskScoring ? (
                      <StatusDot kind="busy" title="Scoring this site" />
                    ) : null}
                    <span
                      className="hud-headline"
                      style={{
                        color:
                          riskScoring || riskUnavailable
                            ? undefined
                            : getScoreStroke(displayedRisk.viability, displayedRisk.suitable),
                      }}
                    >
                      {riskUnavailable ? "" : riskHeadline}
                    </span>
                  </span>
                </div>

                <ul className="hud-bars" aria-busy={riskScoring}>
                  {(
                    [
                      ["Slope", displayedRisk.factors.slope],
                      ["Relief", displayedRisk.factors.roughness],
                      ["Darkness", displayedRisk.factors.power],
                      ["No Earth link", displayedRisk.factors.comms],
                    ] as const
                  ).map(([label, factor]) => (
                    <li key={label} className={`hud-bar ${factor.gateFailed ? "fail" : ""}`}>
                      <span className="hud-bar-label">{label}</span>
                      <span className="hud-bar-val">{factor.gateFailed ? "FAIL" : Math.round(factor.score)}</span>
                      <span className="hud-bar-track" aria-hidden="true">
                        <i style={{ width: `${factor.gateFailed ? 100 : Math.max(0, Math.min(100, factor.score))}%` }} />
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          )}
        </aside>
      )}

      {/* Time control, top centre: the view instant; the scrubber plays the flight when a trajectory is shown, the view time otherwise. */}
      <div className={`time-bar-wrap ${panelOpen ? "with-panel" : ""}`}>
        <div className="time-stack">
        <div className="time-bar" role="group" aria-label="Time control">
          <div className="time-bar-group" title="The instant shown on the globe and on the surface; it does not change any result">
            <label className="dock-window-label" htmlFor="view-time">View</label>
            <input
              id="view-time"
              type="datetime-local"
              className="dock-date-input"
              value={toLocalInput(shownViewUtc)}
              onChange={(e) => e.target.value && setViewTimeNow(fromLocalInput(e.target.value))}
            />
            <button type="button" className="dock-home-btn" onClick={() => setViewTimeNow(timeline.launchUtc)} title={`Launch ${timeline.launchUtc}`}>
              Launch
            </button>
            <button type="button" className="dock-home-btn" onClick={() => setViewTimeNow(timeline.landingUtc)} title={`Landing ${timeline.landingUtc}`}>
              Landing
            </button>
          </div>

          {shownTraj && (
            <div className="time-bar-group time-bar-playback">
              <button
                type="button"
                className="icon-btn"
                onClick={() => {
                  clearLaunchTimer();
                  if (!launched) setLaunched(true);
                  if (playing || viewPlaying) {
                    setPlaying(false);
                    setViewPlaying(false);
                    return;
                  }
                  if (missionFrac >= 0.999) {
                    // At the end of the stay: start the mission again from launch.
                    scrubMsRef.current = null;
                    setScrubUtc(null);
                    setProgress(0);
                    setPlaying(true);
                  } else if (progress < 1) {
                    setPlaying(true);
                  } else {
                    if (scrubMsRef.current === null) {
                      const cur = Date.parse(shownViewUtc);
                      moveScrub(cur > landingMs ? cur : landingMs);
                    }
                    setViewPlaying(true);
                  }
                }}
                aria-label={playing || viewPlaying ? "Pause" : "Play"}
                title={playing || viewPlaying ? "Pause" : "Play the mission (flight, then the stay)"}
              >
                {playing || viewPlaying ? "⏸" : "▶"}
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => {
                  setViewPlaying(false);
                  scrubMsRef.current = null;
                  setScrubUtc(null);
                  resetFlight();
                }}
                aria-label="Reset trajectory"
                title="Reset trajectory"
              >
                ↺
              </button>
              <button type="button" className="icon-btn" onClick={cycleSpeed} aria-label="Playback speed" title="Change speed">
                {speed}×
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step="any"
                value={missionFrac}
                aria-label="Mission time: flight to landing, then the stay"
                className="dock-scrubber"
                onPointerDown={() => {
                  clearLaunchTimer();
                  setPlaying(false);
                  setViewPlaying(false);
                }}
                onChange={(e) => scrubMission(Number(e.target.value))}
                onPointerUp={commitScrub}
                onKeyUp={commitScrub}
                onBlur={commitScrub}
              />
            </div>
          )}

          {!shownTraj && (
            <div className="time-bar-group time-bar-playback">
              <button
                type="button"
                className="icon-btn"
                onClick={() => {
                  if (!viewPlaying && viewFrac >= 0.999) {
                    scrubMsRef.current = viewStartMs;
                    setScrubUtc(isoAt(viewStartMs));
                  }
                  setViewPlaying((p) => !p);
                }}
                aria-label={viewPlaying ? "Pause" : "Play"}
                title={viewPlaying ? "Pause" : "Play the mission window (launch to end of stay)"}
              >
                {viewPlaying ? "⏸" : "▶"}
              </button>
              <button type="button" className="icon-btn" onClick={() => setViewTimeNow(timeline.launchUtc)} aria-label="Back to launch" title="Back to launch">
                ↺
              </button>
              <button type="button" className="icon-btn" onClick={cycleSpeed} aria-label="Playback speed" title="Change speed">
                {speed}×
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step="any"
                value={viewFrac}
                aria-label={longTermAnalysis ? "View time, 1 month from launch" : "View time, launch to end of stay"}
                className="dock-scrubber"
                onPointerDown={() => setViewPlaying(false)}
                onChange={(e) => moveScrub(viewStartMs + Number(e.target.value) * (viewEndMs - viewStartMs))}
                onPointerUp={commitScrub}
                onKeyUp={commitScrub}
                onBlur={commitScrub}
              />
            </div>
          )}
        </div>
          {/* Site comparison (COMPARE nav square): directly under the time bar, left edges aligned. */}
          {compareOpen && (
            <section className="compare-panel" aria-label="Site comparison">
              <div className="compare-panel-head">
                <h3>Compare sites</h3>
                <button
                  type="button"
                  className="compare-add"
                  onClick={addToCompare}
                  disabled={inCompare || compare.length >= COMPARE_MAX}
                  title={
                    inCompare
                      ? "This site is already in the comparison"
                      : compare.length >= COMPARE_MAX
                        ? `Up to ${COMPARE_MAX} sites; remove one to add another`
                        : `Add ${site.name} to the comparison`
                  }
                >
                  + Add {site.id === "custom" ? formatLatLon(site.latDeg, site.lonDeg) : site.name}
                </button>
                <button type="button" className="compare-close" onClick={() => setCompareOpen(false)} aria-label="Close comparison" title="Close">
                  ×
                </button>
              </div>
              {compare.length === 0 ? (
                <p className="compare-empty">Pick a site on the Moon, then add it. Up to {COMPARE_MAX}.</p>
              ) : (
                <CompareDock
                  sites={compare}
                  startUtc={stayMetrics.arrivalUtc}
                  days={Math.max(1 / 24, stayMetrics.stayDays)}
                  slopeDeg={landingLimits.maxLandingSlopeDeg}
                  risk={compareRisk}
                  onRemove={(key) => setCompare((cs) => cs.filter((c) => c.key !== key))}
                />
              )}
            </section>
          )}
        </div>
      </div>

      {/* Bottom-left flight readout (mission clock, velocity, acceleration), in the nav column. */}
      {liveTelemetry && (launched || preparingLaunch || progress > 0) && (
        <aside className="launch-visor" aria-label="Flight readout">
          <dl className="visor-grid">
            <dt>Time</dt>
            <dd>{preparingLaunch && progress === 0 ? "T-00:02" : liveTelemetry.clock}</dd>
            <dt>Velocity</dt>
            <dd>{liveTelemetry.velocityKmS.toFixed(2)} km/s</dd>
            <dt>Acceleration</dt>
            <dd>{liveTelemetry.accelMS2.toFixed(1)} m/s²</dd>
          </dl>
        </aside>
      )}


    </div>
  );
}

/* ---------- UI Subcomponents ---------- */

/** The four landing factors (weight and score) for the selected site; no pie graphic. */
function LandingFactorList({ risk }: { risk: LandingRiskResult }) {
  const items = [
    { key: "slope", label: "Slope", factor: risk.factors.slope, weight: RISK_WEIGHTS.slope, color: "#82b09a" },
    { key: "roughness", label: "Relief", factor: risk.factors.roughness, weight: RISK_WEIGHTS.roughness, color: "#d6c7a1" },
    { key: "power", label: "Power", factor: risk.factors.power, weight: RISK_WEIGHTS.power, color: "#d6a56a" },
    { key: "comms", label: "Comms", factor: risk.factors.comms, weight: RISK_WEIGHTS.comms, color: "#7ea3c4" },
  ] as const;
  return (
    <div className="pie-legend factor-list">
      {items.map((it) => (
        <div key={it.key} className="pie-legend-row">
          <span className="pie-dot" style={{ backgroundColor: it.factor.gateFailed ? "#d98a82" : it.color }} />
          <span className="pie-label">{it.label}</span>
          <strong className="pie-val">{it.factor.gateFailed ? "FAIL" : Math.round(it.factor.score)}</strong>
        </div>
      ))}
    </div>
  );
}

type HudIconName =
  | "globe"
  | "close"
  | "panel"
  | "edit"
  | "plus"
  | "retry"
  | "target"
  | "sun"
  | "antenna"
  | "slope"
  | "rough"
  | "elevation";

const HUD_ICON_PATHS: Record<HudIconName, ReactNode> = {
  globe: (
    <>
      <circle cx="8" cy="8" r="6" />
      <ellipse cx="8" cy="8" rx="2.6" ry="6" />
      <path d="M2 8h12" />
    </>
  ),
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  panel: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1" />
      <path d="M10 3v10" />
    </>
  ),
  edit: <path d="M10.5 2.8l2.7 2.7-7.4 7.4H3.1v-2.7z" />,
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  retry: <path d="M13 8a5 5 0 1 1-1.46-3.54M13 2.8v2.9h-2.9" />,
  target: (
    <>
      <circle cx="8" cy="8" r="5.8" />
      <circle cx="8" cy="8" r="2.4" />
      <path d="M8 0.8v2.4M8 12.8v2.4M0.8 8h2.4M12.8 8h2.4" />
    </>
  ),
  sun: (
    <>
      <circle cx="8" cy="8" r="2.8" />
      <path d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8M3.4 3.4l1.3 1.3M11.3 11.3l1.3 1.3M3.4 12.6l1.3-1.3M11.3 4.7l1.3-1.3" />
    </>
  ),
  antenna: (
    <>
      <path d="M5.2 6.2a4 4 0 0 1 5.6 0M3.2 4.2a6.8 6.8 0 0 1 9.6 0" />
      <circle cx="8" cy="8.6" r="1" />
      <path d="M8 9.6v4.9" />
    </>
  ),
  slope: <path d="M1.8 13.2h12.4V4.2z" />,
  rough: <path d="M1.5 10.5l2.2-4 2.2 5 2.2-6 2.2 5 2.1-3 1.6 2.2" />,
  elevation: <path d="M1.5 13l4.3-8 3 4.8 1.9-2.6 3.8 5.8z" />,
};

function HudIcon({ name }: { name: HudIconName }) {
  return (
    <svg
      className="hud-icon"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {HUD_ICON_PATHS[name]}
    </svg>
  );
}

function HudStatus({
  kind,
  label,
  title,
}: {
  kind: "live" | "busy" | "est" | "error";
  label: string;
  title?: string;
}) {
  return (
    <span className={`hud-status ${kind}`} title={title}>
      {label}
    </span>
  );
}

function HudCell({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="hud-cell">
      <span className="hud-cell-label">{label}</span>
      <span className="hud-cell-val">
        {value}
        {unit && <small>{unit}</small>}
      </span>
    </div>
  );
}

type RgbStop = [number, number, number, number];

const MAP_RAMPS: Record<Layer["id"], RgbStop[]> = {
  // risk = 1 - viability: RISK_SCALE (contracts/risk.ts) mirrored.
  risk: [
    [0.0, 34, 197, 94],
    [0.55, 34, 197, 94],
    [0.88, 234, 179, 8],
    [1.0, 239, 68, 68],
  ],
  illumination: [
    [0.0, 15, 23, 42],
    [0.55, 245, 158, 11],
    [1.0, 254, 240, 138],
  ],
  earth_visibility: [
    [0.0, 30, 27, 75],
    [0.55, 37, 99, 235],
    [1.0, 56, 189, 248],
  ],
  slope: [
    [0.0, 16, 185, 129],
    [0.65, 249, 115, 22],
    [1.0, 220, 38, 38],
  ],
  roughness: [
    [0.0, 16, 185, 129],
    [0.65, 249, 115, 22],
    [1.0, 220, 38, 38],
  ],
  elevation: [
    [0.0, 49, 46, 129],
    [0.45, 14, 165, 233],
    [0.8, 253, 224, 71],
    [1.0, 255, 255, 255],
  ],
};

function sampleColorRamp(stops: RgbStop[], tRaw: number): [number, number, number] {
  const t = Math.min(1, Math.max(0, tRaw));
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a[0] && t <= b[0]) {
      const f = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return [
        Math.round(a[1] + (b[1] - a[1]) * f),
        Math.round(a[2] + (b[2] - a[2]) * f),
        Math.round(a[3] + (b[3] - a[3]) * f),
      ];
    }
  }
  const last = stops[stops.length - 1];
  return [last[1], last[2], last[3]];
}

/** Server-rendered /mission/map layer with catalog pins; region is equirectangular, north up. */
function LiveLayerMap({
  src,
  alt,
  region,
  aspectRatio,
  sites: catalogSites,
  selectedSiteId,
  highlights,
  footerLeft,
  footerRight,
  footerColor,
}: {
  src: string;
  alt: string;
  region: MissionMapResponse["region"];
  aspectRatio: string;
  sites: Site[];
  selectedSiteId: string;
  highlights: readonly LatLon[];
  footerLeft: string;
  footerRight: string;
  footerColor?: string;
}) {
  const lonSpan = region.lonMaxDeg - region.lonMinDeg || 360;
  const latSpan = region.latMaxDeg - region.latMinDeg || 180;
  const place = (p: LatLon) => ({
    left: `${((p.lonDeg - region.lonMinDeg) / lonSpan) * 100}%`,
    top: `${Math.min(98, Math.max(2, ((region.latMaxDeg - p.latDeg) / latSpan) * 100))}%`,
  });

  return (
    <div className="risk-map-box">
      <div className="risk-map-canvas-wrap" style={{ aspectRatio }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} className="risk-map-canvas" style={{ width: "100%", height: "100%", objectFit: "fill" }} />
        {highlights.map((p, i) => (
          <span
            key={`hl-${i}`}
            className="map-best-pin"
            style={place(p)}
            title={`Best site #${i + 1} · ${formatLatLon(p.latDeg, p.lonDeg)}`}
          >
            {i + 1}
          </span>
        ))}
        {catalogSites.map((s) => {
          const isSelected = s.id === selectedSiteId;
          return (
            <span
              key={s.id}
              className={`map-site-pin ${isSelected ? "selected" : ""}`}
              style={{ ...place(s), backgroundColor: isSelected ? "#ffffff" : "rgba(255,255,255,0.55)" }}
              title={`${s.name} (${formatLatLon(s.latDeg, s.lonDeg)})`}
            />
          );
        })}
      </div>
      <div className="risk-map-footer">
        <span className="risk-map-footer-site">{footerLeft}</span>
        <span className="risk-map-footer-score" style={{ color: footerColor }}>
          {footerRight}
        </span>
      </div>
    </div>
  );
}

function SelenographicRiskMap({
  layerId,
  rankedSites,
  selectedSiteId,
  subSolar = null,
  subEarth = null,
}: {
  layerId: Layer["id"];
  rankedSites: Array<{ site: Site; risk: LandingRiskResult }>;
  selectedSiteId: string;
  subSolar?: LatLon | null;
  subEarth?: LatLon | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [albedoLuma, setAlbedoLuma] = useState<Float32Array | null>(null);
  const [slopeGrid, setSlopeGrid] = useState<Float32Array | null>(null);

  useEffect(() => {
    if (typeof Image === "undefined" || typeof document === "undefined") return;
    let active = true;
    const gw = 360;
    const gh = 180;

    const colorImg = new Image();
    colorImg.crossOrigin = "anonymous";
    colorImg.onload = () => {
      if (!active) return;
      const off = document.createElement("canvas");
      off.width = gw;
      off.height = gh;
      const oCtx = off.getContext("2d");
      if (!oCtx) return;
      oCtx.drawImage(colorImg, 0, 0, gw, gh);
      const rgba = oCtx.getImageData(0, 0, gw, gh).data;
      const luma = new Float32Array(gw * gh);
      for (let i = 0; i < gw * gh; i++) {
        luma[i] = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255;
      }
      setAlbedoLuma(luma);
    };
    colorImg.src = "/moon/moon_color_4k.jpg";

    const slopeImg = new Image();
    slopeImg.crossOrigin = "anonymous";
    slopeImg.onload = () => {
      if (!active) return;
      const off = document.createElement("canvas");
      off.width = gw;
      off.height = gh;
      const oCtx = off.getContext("2d");
      if (!oCtx) return;
      oCtx.drawImage(slopeImg, 0, 0, gw, gh);
      const rgba = oCtx.getImageData(0, 0, gw, gh).data;
      const grid = new Float32Array(gw * gh);
      for (let i = 0; i < gw * gh; i++) {
        const dhE = ((rgba[i * 4] - 128) / 127) * 0.8;
        const dhN = ((rgba[i * 4 + 1] - 128) / 127) * 0.8;
        const slopeDeg = Math.atan(Math.hypot(dhE, dhN)) * (180 / Math.PI);
        grid[i] = Math.min(0.98, Math.max(0.04, slopeDeg / 20));
      }
      setSlopeGrid(grid);
    };
    slopeImg.src = "/moon/moon_slope_4k.png";

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const img = ctx.createImageData(w, h);
    const data = img.data;
    const stops = MAP_RAMPS[layerId];
    const rad = Math.PI / 180;

    const seLat = (subEarth?.latDeg ?? 0) * rad;
    const seLon = (subEarth?.lonDeg ?? 0) * rad;
    const sinSeLat = Math.sin(seLat);
    const cosSeLat = Math.cos(seLat);

    const ssLat = (subSolar?.latDeg ?? 0) * rad;
    const ssLon = (subSolar?.lonDeg ?? 0) * rad;
    const sinSsLat = Math.sin(ssLat);
    const cosSsLat = Math.cos(ssLat);

    const basins = [
      { lat: 35, lon: -16, sig: 24, w: 0.9 },
      { lat: 28, lon: 18, sig: 17, w: 0.85 },
      { lat: 8, lon: 31, sig: 18, w: 0.9 },
      { lat: 18, lon: -52, sig: 28, w: 0.85 },
      { lat: -15, lon: 34, sig: 14, w: 0.7 },
      { lat: 17, lon: 59, sig: 12, w: 0.75 },
    ];

    for (let py = 0; py < h; py++) {
      const latDeg = 90 - ((py + 0.5) / h) * 180;
      const lat = latDeg * rad;
      const sinLat = Math.sin(lat);
      const cosLat = Math.cos(lat);

      for (let px = 0; px < w; px++) {
        const lonDeg = ((px + 0.5) / w) * 360 - 180;
        const lon = lonDeg * rad;
        const sinLon = Math.sin(lon);
        const cosLon = Math.cos(lon);

        const nx = cosLat * cosLon;
        const ny = cosLat * sinLon;
        const nz = sinLat;
        const macroNoise =
          0.5 +
          0.22 * Math.sin(nx * 4.3 + ny * 3.1) +
          0.16 * Math.cos(ny * 7.2 - nz * 5.8) +
          0.12 * Math.sin(nz * 13.5 + nx * 9.7);

        let maria = 0;
        for (let b = 0; b < basins.length; b++) {
          const bs = basins[b];
          const bLat = bs.lat * rad;
          const bLon = bs.lon * rad;
          const cosD = Math.min(
            1,
            Math.max(-1, sinLat * Math.sin(bLat) + cosLat * Math.cos(bLat) * Math.cos(lon - bLon)),
          );
          const deg = Math.acos(cosD) / rad;
          maria = Math.max(maria, bs.w * Math.exp(-(deg * deg) / (2 * bs.sig * bs.sig)));
        }

        const spaCos = Math.min(
          1,
          Math.max(-1, sinLat * Math.sin(-53 * rad) + cosLat * Math.cos(-53 * rad) * Math.cos(lon + 169 * rad)),
        );
        const spaDeg = Math.acos(spaCos) / rad;
        const spa = Math.exp(-(spaDeg * spaDeg) / (2 * 28 * 28));

        // Direct Earth visibility with optical libration
        const earthDot = sinLat * sinSeLat + cosLat * cosSeLat * Math.cos(lon - seLon);
        const earthVisRaw = Math.min(1, Math.max(0, (earthDot + 0.14) / 0.28));
        const earthVis = earthVisRaw * earthVisRaw * (3 - 2 * earthVisRaw);

        // Real LOLA slope when loaded, with analytic basin/highland fallback
        const cellIdx = py * w + px;
        const polarFactor = Math.max(0, (Math.abs(latDeg) - 70) / 20);
        const ridgeVar = 0.5 + 0.5 * Math.sin(lon * 6 + lat * 12);
        const slopeNorm =
          slopeGrid && cellIdx < slopeGrid.length
            ? slopeGrid[cellIdx]
            : Math.min(
                0.98,
                Math.max(
                  0.04,
                  0.46 -
                    0.34 * maria +
                    0.22 * (1 - cosLon) * 0.5 +
                    0.28 * polarFactor * (0.4 + 0.6 * ridgeVar) +
                    0.14 * (macroNoise - 0.5),
                ),
              );

        const polarDarkPockets =
          polarFactor * (0.55 - 0.85 * Math.sin(lon * 5 + 0.7) * Math.cos(lat * 18));
        const illumNorm = subSolar
          ? (() => {
              const sunDot = sinLat * sinSsLat + cosLat * cosSsLat * Math.cos(lon - ssLon);
              const t = Math.min(1, Math.max(0, (sunDot + 0.05) / 0.33));
              const smooth = t * t * (3 - 2 * t);
              return Math.min(
                0.98,
                Math.max(
                  0.04,
                  smooth * (1 - 0.18 * slopeNorm - 0.32 * Math.max(0, polarDarkPockets)) + 0.05 * polarFactor,
                ),
              );
            })()
          : Math.min(
              0.96,
              Math.max(
                0.05,
                0.74 - 0.14 * (Math.abs(latDeg) / 90) * 0.4 + 0.12 * (macroNoise - 0.5) - Math.max(0, polarDarkPockets),
              ),
            );

        const elevNorm = Math.min(
          0.98,
          Math.max(
            0.02,
            0.54 - 0.28 * maria - 0.36 * spa + 0.18 * (1 - earthVis) + 0.16 * (macroNoise - 0.5),
          ),
        );

        const riskNorm = Math.min(
          0.96,
          Math.max(0.05, 0.38 * slopeNorm + 0.32 * (1 - earthVis) + 0.3 * (1 - illumNorm)),
        );

        const val =
          layerId === "risk"
            ? riskNorm
            : layerId === "illumination"
              ? illumNorm
              : layerId === "earth_visibility"
                ? earthVis
                : layerId === "slope" || layerId === "roughness"
                  ? slopeNorm
                  : elevNorm;

        const shade = albedoLuma && cellIdx < albedoLuma.length ? 0.58 + 0.62 * albedoLuma[cellIdx] : 1;
        const idx = cellIdx * 4;
        if (layerId === "risk") {
          // Risk scoring scale on viability (1 - risk): red transparent -> yellow -> green solid.
          const [hr, hg, hb, alpha] = riskScaleRgba(1 - riskNorm);
          data[idx] = hr;
          data[idx + 1] = hg;
          data[idx + 2] = hb;
          data[idx + 3] = Math.round(alpha * 255);
        } else {
          const [hr, hg, hb] = sampleColorRamp(stops, val);
          data[idx] = Math.min(255, Math.round(hr * shade));
          data[idx + 1] = Math.min(255, Math.round(hg * shade));
          data[idx + 2] = Math.min(255, Math.round(hb * shade));
          data[idx + 3] = 232;
        }
      }
    }
    ctx.putImageData(img, 0, 0);

    // Subtle 30° graticule grid
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 0.8;
    for (let lon = -150; lon <= 150; lon += 30) {
      const x = ((lon + 180) / 360) * w;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      const y = ((90 - lat) / 180) * h;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Highlight Near/Far Side limb boundaries (±90°) and Equator
    ctx.strokeStyle = "rgba(255, 255, 255, 0.3)";
    ctx.setLineDash([4, 4]);
    for (const boundLon of [-90, 90]) {
      const bx = ((boundLon + 180) / 360) * w;
      ctx.beginPath();
      ctx.moveTo(bx, 0);
      ctx.lineTo(bx, h);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Draw astronomical sub-Earth (cyan) and sub-Solar (gold) nadir markers
    const drawMarker = (pt: LatLon, stroke: string, fill: string) => {
      const wrappedLon = ((((pt.lonDeg + 180) % 360) + 360) % 360) - 180;
      const mx = ((wrappedLon + 180) / 360) * w;
      const my = ((90 - pt.latDeg) / 180) * h;
      ctx.beginPath();
      ctx.arc(mx, my, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = stroke;
      ctx.stroke();
    };

    if (subEarth) drawMarker(subEarth, "#38bdf8", "rgba(56, 189, 248, 0.25)");
    if (subSolar) drawMarker(subSolar, "#facc15", "rgba(250, 204, 21, 0.28)");
  }, [layerId, albedoLuma, slopeGrid, subSolar, subEarth]);

  const activeEntry = rankedSites.find((r) => r.site.id === selectedSiteId);

  return (
    <div className="risk-map-box">
      <div className="risk-map-canvas-wrap">
        <canvas ref={canvasRef} width={360} height={180} className="risk-map-canvas" />

        <span className="map-hemisphere-tag left">FAR</span>
        <span className="map-hemisphere-tag center">NEAR · 0°</span>
        <span className="map-hemisphere-tag right">FAR</span>

        {rankedSites.map(({ site: s, risk }) => {
          const leftPct = ((s.lonDeg + 180) / 360) * 100;
          const topPct = Math.min(96, Math.max(4, ((90 - s.latDeg) / 180) * 100));
          const isSelected = s.id === selectedSiteId;
          const pinColor = getScoreStroke(risk.viability, risk.suitable);
          return (
            <span
              key={s.id}
              className={`map-site-pin ${isSelected ? "selected" : ""}`}
              style={{
                left: `${leftPct}%`,
                top: `${topPct}%`,
                backgroundColor: pinColor,
              }}
              title={`${s.name} · viability ${risk.suitable ? Math.round(risk.viability) : 0}/100 (${formatLatLon(s.latDeg, s.lonDeg)})`}
            />
          );
        })}
      </div>

      {activeEntry && (
        <div className="risk-map-footer">
          <span className="risk-map-footer-site">{activeEntry.site.name}</span>
          <span
            className="risk-map-footer-score"
            style={{ color: getScoreStroke(activeEntry.risk.viability, activeEntry.risk.suitable) }}
          >
            {activeEntry.risk.suitable ? `${Math.round(activeEntry.risk.viability)} / 100` : ""}
          </span>
        </div>
      )}
    </div>
  );
}
