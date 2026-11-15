"use client";
/**
 * Home: full-screen 3D Moon with Sites/Layers panel. Landing viability uses
 * contracts/risk.ts gates + margins (also POST /risk); globe keeps existing overlays.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { sites, siteById, spacecraftById } from "@lunar/catalog";
import type { SpaceCameraFocus } from "@lunar/scene3d";
import {
  bodiesTrack,
  bodiesTrackUtcs,
  moonAtUtcMs,
  DEFAULT_LANDING_LIMITS,
  evaluateLandingRisk,
  landingLimitsFromSpacecraft,
  measurementsFromMissionSite,
  MISSION_WINDOW_MAX_DAYS,
  placeholderMeasurements,
  RISK_WEIGHTS,
  type BodiesResponse,
  type EphemerisResponse,
  type LandingRiskLimits,
  type LandingRiskResult,
  type LatLon,
  type Layer,
  type LaunchWindowsResponse,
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
import { stayDaysOf, timelineFromLaunch } from "@/lib/mission";
import { architectureById } from "@/data/lunarArchitectures";
import { liftoffTWR } from "@/data/rocketsData";
import { fmtEn } from "@/data/rocketsDataEn";
import {
  stayBodiesUtcs,
  DEFAULT_STAY_END_DATE,
  DEFAULT_STAY_START_DATE,
  FIXED_LAUNCH_SITE,
  LIVE_METRIC_GRADIENT_CSS,
  RISK_LAYER_OPTIONS,
  SITE_CATEGORY_LABELS,
  type RiskLayerMeta,
  computeSiteScore,
  computeStayWindowMetrics,
} from "@/lib/mission-data";

type PanelTab = "sites" | "risk";

/**
 * Trajectories already requested this session, keyed by the request. Holds the promise, so a
 * request still in flight is shared too. Failed requests are dropped so they can be retried.
 */
type TrajectoryRequest = Parameters<typeof api.trajectory>[0];
const trajectoryCache = new Map<string, Promise<TrajectoryResponse>>();
const trajectoryKey = (req: TrajectoryRequest) => JSON.stringify(req);
function cachedTrajectory(req: TrajectoryRequest): Promise<TrajectoryResponse> {
  const key = trajectoryKey(req);
  let p = trajectoryCache.get(key);
  if (!p) {
    p = api.trajectory(req);
    trajectoryCache.set(key, p);
    p.catch(() => trajectoryCache.delete(key));
  }
  return p;
}
type CategoryFilter = "all" | Site["category"];

const SHORT_LAYER_LABELS: Record<Layer["id"], string> = {
  risk: "Risk",
  illumination: "Solar",
  earth_visibility: "Earth DTE",
  slope: "Slope",
  roughness: "Rough",
  elevation: "Elevation",
};

function formatLatLon(latDeg: number, lonDeg: number): string {
  const latStr = `${Math.abs(latDeg).toFixed(1)}°${latDeg >= 0 ? "N" : "S"}`;
  const lonStr = `${Math.abs(lonDeg).toFixed(1)}°${lonDeg >= 0 ? "E" : "W"}`;
  return `${latStr} · ${lonStr}`;
}

const PASS_LEGEND_LABELS: Record<string, string> = {
  pass: "meets all limits",
  fail: "fails a limit",
  tooSteep: "too steep",
};

function formatLegendValue(v: number | null | undefined): string {
  if (v == null) return "";
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function getScoreStroke(viability: number, suitable: boolean): string {
  if (!suitable || viability <= 0) return "#d98a82";
  if (viability >= 70) return "#94d2bd";
  if (viability >= 40) return "#d6c7a1";
  return "#d98a82";
}

function craftLandingLimits(
  craft: ReturnType<typeof spacecraftById>,
): LandingRiskLimits {
  return craft
    ? landingLimitsFromSpacecraft(craft)
    : {
        batteryAutonomyHours: DEFAULT_LANDING_LIMITS.batteryAutonomyHours,
        maxCommsOutageHours: DEFAULT_LANDING_LIMITS.maxCommsOutageHours,
        maxLandingSlopeDeg: DEFAULT_LANDING_LIMITS.maxLandingSlopeDeg,
        maxRoughnessM: DEFAULT_LANDING_LIMITS.maxRoughnessM,
        landingAccuracyM: DEFAULT_LANDING_LIMITS.landingAccuracyM,
      };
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
    siteId,
    setSiteId,
    spacecraftId,
    hasSelectedVehicle,
    setHasSelectedVehicle,
    isCustomVehicle,
    customVehicle,
    setVehicleModalOpen,
    launchVehicle,
    activeLayerId,
    setActiveLayerId,
    stayStartDate,
    stayEndDate,
    launchUtc,
    showRiskOverlay3D,
    setShowRiskOverlay3D,
    homeResetCount,
    resetToHome,
    launchRequest,
    advanced,
  } = useAppState();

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

  // Launch windows come from the API (services/api/app/core/launch_windows.py).
  const [launchOpportunity, setLaunchOpportunity] = useState<LaunchWindowsResponse | null>(null);
  useEffect(() => {
    let alive = true;
    setLaunchOpportunity(null);
    api
      .launchWindows({
        launch: { latDeg: activeLaunchSite.latDeg, lonDeg: activeLaunchSite.lonDeg },
        landing: { latDeg: site.latDeg, lonDeg: site.lonDeg },
        landingUtc: stayMetrics.arrivalUtc,
      })
      .then((r) => {
        if (alive) setLaunchOpportunity(r);
      })
      .catch(console.warn);
    return () => {
      alive = false;
    };
  }, [activeLaunchSite.latDeg, activeLaunchSite.lonDeg, site.latDeg, site.lonDeg, stayMetrics.arrivalUtc]);
  const launchWindows = launchOpportunity?.windows ?? [];
  // The launch date and time are chosen in the spacecraft configurator and are used as-is, so
  // home and configurator always agree. A computed window within 2 h only adds its azimuth.
  const effectiveDepartureUtc = stayMetrics.departureUtc;
  const launchMs = Date.parse(effectiveDepartureUtc);
  const selectedWindow =
    launchWindows
      .filter((w) => Math.abs(Date.parse(w.bestUtc) - launchMs) <= 2 * 3_600_000)
      .sort((a, b) => Math.abs(Date.parse(a.bestUtc) - launchMs) - Math.abs(Date.parse(b.bestUtc) - launchMs))[0] ?? null;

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
  const [eph, setEph] = useState<EphemerisResponse | null>(null);
  const [traj, setTraj] = useState<TrajectoryResponse | null>(null);
  const [trajLoading, setTrajLoading] = useState(false);

  const [panelTab, setPanelTab] = useState<PanelTab>("sites");
  const [panelOpen, setPanelOpen] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");

  // Launch & camera state
  const [hoveringLaunch, setHoveringLaunch] = useState(false);
  const [preparingLaunch, setPreparingLaunch] = useState(false);
  const [launched, setLaunched] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [speed, setSpeed] = useState<1 | 2 | 4>(1);
  const [cameraOverride, setCameraOverride] = useState<SpaceCameraFocus | null>(null);
  const hoverTimeoutRef = useRef<number | null>(null);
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
      if (hoverTimeoutRef.current !== null) window.clearTimeout(hoverTimeoutRef.current);
      if (launchStartTimerRef.current !== null) window.clearTimeout(launchStartTimerRef.current);
    };
  }, []);

  // Respond cleanly to navbar Brand / Moon / Home reset actions
  useEffect(() => {
    if (homeResetCount === 0) return;
    if (hoverTimeoutRef.current !== null) {
      window.clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    clearLaunchTimer();
    setLaunched(false);
    setPlaying(false);
    setProgress(0);
    setCameraOverride(null);
    setHoveringLaunch(false);
    setPanelTab("sites");
  }, [homeResetCount]);

  useEffect(() => {
    let alive = true;
    api
      .bodies({ utc: stayBodiesUtcs(stayMetrics) })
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
      .catch(() => {
        if (alive) setMoonTrack(null);
      });
    return () => {
      alive = false;
    };
  }, [traj?.departureUtc, traj?.arrivalUtc]);

  useEffect(() => {
    let alive = true;
    setEph(null);
    api
      .ephemeris({
        site: { latDeg: site.latDeg, lonDeg: site.lonDeg },
        startUtc: stayMetrics.arrivalUtc,
        endUtc: stayMetrics.surfaceEndUtc,
        stepMinutes: 720,
      })
      .then((r) => {
        if (alive) setEph(r);
      })
      .catch(console.warn);
    return () => {
      alive = false;
    };
  }, [site.latDeg, site.lonDeg, stayMetrics.arrivalUtc, stayMetrics.surfaceEndUtc]);

  useEffect(() => {
    let cancelled = false;
    let debounce: number | null = null;
    clearLaunchTimer();
    setTrajLoading(true);
    setLaunched(false);
    setPlaying(false);
    setProgress(0);
    setCameraOverride(null);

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

    const req = {
      launch: { latDeg: activeLaunchSite.latDeg, lonDeg: activeLaunchSite.lonDeg },
      landing: { latDeg: site.latDeg, lonDeg: site.lonDeg },
      departureUtc: effectiveDepartureUtc,
      spacecraftId: isCustomVehicle ? "placeholder-lander" : spacecraftId,
      overrides: trajOverrides,
    };
    const run = () =>
      cachedTrajectory(req)
        .then((res) => {
          if (cancelled) return;
          setTraj(res);
        })
        .catch((err) => {
          console.warn(err);
          if (!cancelled) setTraj(null);
        })
        .finally(() => {
          if (!cancelled) setTrajLoading(false);
        });

    // The live solver takes ~10 s per request and the API serves them one at a time, so a burst
    // of state changes (e.g. confirming the mission setup) is collapsed into one request.
    // Already-computed configurations come straight from the cache.
    if (trajectoryCache.has(trajectoryKey(req))) run();
    else debounce = window.setTimeout(run, 400);

    return () => {
      cancelled = true;
      if (debounce !== null) window.clearTimeout(debounce);
    };
  }, [
    activeLaunchSite.latDeg,
    activeLaunchSite.lonDeg,
    site.latDeg,
    site.lonDeg,
    effectiveDepartureUtc,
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
        const next = prev + dt * 0.058 * speed;
        if (next >= 1) {
          setPlaying(false);
          return 1;
        }
        return next;
      });
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, speed]);

  const landingLimits = useMemo(() => craftLandingLimits(activePreset), [activePreset]);
  const surfaceStayHours = stayMetrics.stayDays * 24;

  const selectedLandingRisk = useMemo(
    () => scoreLandingRisk(site, landingLimits),
    [site, landingLimits],
  );

  /** Skyline / illumination helper for the Sites panel (not the landing-risk score). */
  const selectedSiteSky = useMemo(
    () =>
      computeSiteScore(site, undefined, 0, vehicleMaxSlope, {
        startDate: stayStartDate,
        endDate: stayEndDate,
      }),
    [site, vehicleMaxSlope, stayStartDate, stayEndDate],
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

  useEffect(() => {
    let cancelled = false;
    setApiRiskError(null);
    setApiRisk(null);
    setMissionSite(null);
    setLiveRiskPending(true);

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
      // One /mission/site call feeds both the mission panel and the landing score.
      api
        .missionSite({
          site: { latDeg: site.latDeg, lonDeg: site.lonDeg },
          startUtc: stayMetrics.arrivalUtc,
          days: missionWindowDays,
          constraints: {
            maxDarkHours: landingLimits.batteryAutonomyHours,
            maxBlackoutHours: landingLimits.maxCommsOutageHours,
            maxSlopeDeg: landingLimits.maxLandingSlopeDeg,
          },
        })
        .then((m) => {
          if (cancelled) return;
          setMissionSite(m);
          const scored = evaluateLandingRisk(landingLimits, measurementsFromMissionSite(m, landingLimits));
          setApiRisk({
            ...scored,
            placeholder: false,
            notes: stayExceedsMissionWindow
              ? `Scored from /mission/site (first ${MISSION_WINDOW_MAX_DAYS} d of the stay).`
              : "Scored from /mission/site (Sun/Earth hidden gaps + DEM landable curve).",
          });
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
  }, [site.latDeg, site.lonDeg, stayMetrics.arrivalUtc, surfaceStayHours, missionWindowDays, stayExceedsMissionWindow, activePreset?.id, landingLimits, riskRetryNonce]);

  // One whole-Moon /mission/map per stay window + craft limits: its `images` cover every live layer,
  // so switching layer chips never triggers another (~40 s) server job.
  const missionMapKey = [
    stayMetrics.arrivalUtc,
    missionWindowDays,
    landingLimits.batteryAutonomyHours,
    landingLimits.maxCommsOutageHours,
    landingLimits.maxLandingSlopeDeg,
  ].join("|");
  const [loadedMissionMapKey, setLoadedMissionMapKey] = useState<string | null>(null);
  const [failedMissionMapKey, setFailedMissionMapKey] = useState<string | null>(null);
  const [mapInFlightKey, setMapInFlightKey] = useState<string | null>(null);
  const mapInFlightRef = useRef<string | null>(null);
  const latestMapKeyRef = useRef(missionMapKey);
  latestMapKeyRef.current = missionMapKey;
  const wantMissionMap = !api.mock && (panelTab === "risk" || showRiskOverlay3D);
  const missionMapIsCurrent = missionMap !== null && loadedMissionMapKey === missionMapKey;
  // The server shares one GPU: a map running alongside /mission/site made the site score take ~3 min.
  const mapWaitingForScore = wantMissionMap && !missionMapIsCurrent && liveRiskPending;
  const missionMapBusy = mapInFlightKey === missionMapKey || mapWaitingForScore;

  useEffect(() => {
    if (!wantMissionMap || missionMapIsCurrent || liveRiskPending) return;
    if (failedMissionMapKey === missionMapKey) return;
    // One map job at a time; a finished stale job clears mapInFlightKey and re-runs this effect.
    if (mapInFlightRef.current !== null) return;

    const requestKey = missionMapKey;
    const req = {
      startUtc: stayMetrics.arrivalUtc,
      days: missionWindowDays,
      layer: "pass",
      top: 20,
      maxImageWidth: 2048,
      constraints: {
        maxDarkHours: landingLimits.batteryAutonomyHours,
        maxBlackoutHours: landingLimits.maxCommsOutageHours,
        maxSlopeDeg: landingLimits.maxLandingSlopeDeg,
      },
    } as const;
    const isBusy429 = (err: unknown) => /429|another map is being computed/i.test(String(err));
    const finish = () => {
      mapInFlightRef.current = null;
      setMapInFlightKey(null);
    };
    const load = (attempt: number) => {
      api
        .missionMap(req)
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
  }, [wantMissionMap, missionMapKey, missionMapIsCurrent, liveRiskPending, mapInFlightKey, failedMissionMapKey]);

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
    ? "Scoring live…"
    : riskUnavailable
      ? "Live score unavailable"
      : displayedRisk.suitable
        ? `${Math.round(displayedRisk.viability)} / 100`
        : `NO-GO · ${displayedRisk.failedGates.join(", ") || "gates"}`;

  /** Catalog pins/list use local placeholders; selected site always matches Landing Viability (api/stay). */
  const allRankedSites = useMemo(() => {
    const scored = sites.map((s) => ({
      site: s,
      risk: s.id === site.id ? displayedRisk : scoreLandingRisk(s, landingLimits),
    }));
    return scored.sort((a, b) => {
      if (a.risk.suitable !== b.risk.suitable) return a.risk.suitable ? -1 : 1;
      return b.risk.viability - a.risk.viability;
    });
  }, [landingLimits, site.id, displayedRisk]);

  const rankedSites = useMemo(() => {
    if (categoryFilter === "all") return allRankedSites;
    return allRankedSites.filter((item) => item.site.category === categoryFilter);
  }, [allRankedSites, categoryFilter]);

  const activeVehicleName =
    activeArch && launchVehicle
      ? `${activeArch.code} · ${activeArch.name.split(" +")[0]} (${Math.round(launchVehicle.massT)} t)`
      : isCustomVehicle
        ? customVehicle.name
        : (activePreset?.name.split(" (")[0] ?? spacecraftId);

  const autoFocus: SpaceCameraFocus = launched
    ? progress >= 0.44
      ? "arrival"
      : "earth"
    : hoveringLaunch
      ? "earth"
      : "moon";
  const effectiveFocus: SpaceCameraFocus = cameraOverride ?? autoFocus;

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

  const layerOptions = api.mock
    ? RISK_LAYER_OPTIONS.filter((l) => l.id !== "roughness")
    : RISK_LAYER_OPTIONS;
  const activeLayerMeta =
    layerOptions.find((l) => l.id === activeLayerId) ?? layerOptions[0];
  const nowSample = eph?.samples[0];
  const is3DHeatmapActive = showRiskOverlay3D || panelTab === "risk";
  const layerIsLive = (meta: RiskLayerMeta) => !api.mock && Boolean(meta.apiImageLayer);
  const activeLayerIsLive = layerIsLive(activeLayerMeta);
  const liveLayerImage = useMemo(() => {
    if (!activeLayerIsLive || !missionMap || !missionMapIsCurrent) return null;
    const want = activeLayerMeta.apiImageLayer;
    const img =
      missionMap.images.find((i) => i.layer === want) ??
      (want === "pass"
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
      liveLayerImage?.layer === "pass" && missionMap ? missionMap.topSites.map((t) => t.site) : undefined,
    [liveLayerImage?.layer, missionMap],
  );
  const hasCustomDates =
    stayStartDate !== DEFAULT_STAY_START_DATE || stayEndDate !== DEFAULT_STAY_END_DATE;
  const showHomeAction =
    hasSelectedVehicle ||
    launched ||
    preparingLaunch ||
    cameraOverride !== null ||
    showRiskOverlay3D ||
    panelTab === "risk" ||
    hasCustomDates;

  function handleLaunchMouseEnter() {
    if (hoverTimeoutRef.current !== null) {
      window.clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    if (!launched && traj) {
      setCameraOverride(null);
      setHoveringLaunch(true);
    }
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

  function handleLaunchClick() {
    if (hoverTimeoutRef.current !== null) {
      window.clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    clearLaunchTimer();
    if (!traj || twrInvalid) return;
    if (!hasSelectedVehicle) {
      setHasSelectedVehicle(true);
    }

    const elapsedEarthMs =
      earthViewSinceRef.current !== null ? performance.now() - earthViewSinceRef.current : 0;
    const waitMs = Math.max(0, 1100 - elapsedEarthMs);

    setProgress(0);
    setCameraOverride(null);
    setHoveringLaunch(false);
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
  const [autoLaunchPending, setAutoLaunchPending] = useState(false);
  useEffect(() => {
    if (launchRequest > 0) setAutoLaunchPending(true);
  }, [launchRequest]);
  useEffect(() => {
    if (!autoLaunchPending || trajLoading) return;
    setAutoLaunchPending(false);
    if (traj && !twrInvalid) handleLaunchClick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLaunchPending, trajLoading, traj, twrInvalid]);

  function resetFlight() {
    if (hoverTimeoutRef.current !== null) {
      window.clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    clearLaunchTimer();
    setPlaying(false);
    setLaunched(false);
    setHoveringLaunch(false);
    setCameraOverride(null);
    setProgress(0);
  }

  function cycleSpeed() {
    setSpeed((prev) => (prev === 1 ? 2 : prev === 2 ? 4 : 1));
  }

  return (
    <div className="fullbleed-shell">
      <div className="stage fullbleed-stage">
        <SpaceScene
          bodies={bodies}
          moonTrack={moonTrack}
          timeIndex={0}
          trajectory={traj}
          trajectoryProgress={progress}
          sites={sites}
          selectedSiteId={site.id}
          onSelectSite={setSiteId}
          focus={effectiveFocus}
          launchSite={activeLaunchSite}
          isLaunching={launched && playing}
          activeLayer={globeLayer}
          layerImageUrl={globeLayerImageUrl}
          layerHighlights={globeHighlights}
          showGrid={advanced}
          subSolar={stayMetrics.subSolar}
          subEarth={stayMetrics.subEarth}
        />
      </div>

      {!panelOpen && (
        <button
          type="button"
          className="panel-toggle-btn"
          onClick={() => setPanelOpen(true)}
          aria-label="Show telemetry panel"
          title="Show panel"
        >
          ☰
        </button>
      )}

      {panelOpen && (
        <aside className="minimal-panel" aria-label="Mission telemetry and risk">
          {/* Clean Top-Bar Controls */}
          <div className="panel-header-bar">
            <div className="panel-tabs" role="tablist">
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
              className={`globe-overlay-pill ${is3DHeatmapActive ? "active" : ""}`}
              onClick={() => {
                if (panelTab === "risk") {
                  setPanelTab("sites");
                  setShowRiskOverlay3D(false);
                } else {
                  setShowRiskOverlay3D(!showRiskOverlay3D);
                }
              }}
              title="Toggle risk heatmap projection directly on the 3D Moon"
            >
              3D Map
            </button>

            <button
              type="button"
              className="panel-close-btn"
              onClick={() => setPanelOpen(false)}
              aria-label="Close panel"
              title="Close panel"
            >
              ✕
            </button>
          </div>

          {panelTab === "sites" && (
            <div className="panel-body">
              {/* Selected Site & Pie Chart Breakdown */}
              <section className="sidebar-section" aria-label="Selected site summary">
                <div className="site-header-minimal">
                  <div>
                    <h2>{site.name}</h2>
                    <p className="site-sub-minimal">
                      {SITE_CATEGORY_LABELS[site.category]} · {formatLatLon(site.latDeg, site.lonDeg)}
                    </p>
                  </div>
                </div>

                <LandingRiskPieChart risk={displayedRisk} />
                <p className="layer-desc" style={{ marginTop: 6 }}>
                  {apiRisk && !apiRisk.placeholder ? (
                    <span className="tag">live</span>
                  ) : riskScoring ? (
                    <span className="tag">scoring…</span>
                  ) : (
                    <span className="tag">placeholder</span>
                  )}{" "}
                  {riskScoring
                    ? "Querying /mission/site (~30–60 s). Values shown are a local placeholder until it returns."
                    : (apiRisk?.notes ??
                      "Landing viability from craft gates + margins (slope / roughness / power / comms).")}
                </p>
                {apiRiskError && (
                  <p className="layer-desc" style={{ color: "#d98a82" }}>
                    Risk API: {apiRiskError}
                  </p>
                )}
              </section>

              {/* Minimal Mission Summary */}
              <section className="sidebar-section mission-kv-list" aria-label="Mission summary">
                <div className="mission-kv-row">
                  <span className="kv-label">Spacecraft</span>
                  <span className="kv-val">
                    {activeArch && launchVehicle
                      ? `${activeArch.code} · ${fmtEn(launchVehicle.massT, 0)} t · TWR ${fmtEn(vehicleTwr ?? 0, 2)}`
                      : "Not configured"}
                  </span>
                  <button
                    type="button"
                    className="text-action-btn"
                    onClick={() => setVehicleModalOpen(true)}
                  >
                    {activeArch ? "Edit" : "Configure →"}
                  </button>
                </div>

                <div className="mission-kv-row">
                  <span className="kv-label">Lunar Stay</span>
                  <span className="kv-val">
                    {stayMetrics.shortLabel} · {stayMetrics.phaseLabel.split(" · ")[1] ?? stayMetrics.phaseLabel} (
                    {stayMetrics.moonIllumPct}% lit)
                    {stayMetrics.eclipseLabel ? ` · ${stayMetrics.eclipseLabel}` : ""}
                  </span>
                </div>

                <div className="mission-kv-row">
                  <span className="kv-label">Surface Sky</span>
                  <span className="kv-val">
                    {missionSite ? (
                      <>
                        Sun {(missionSite.sun.visibleFraction * 100).toFixed(0)}% · dark ≤{" "}
                        {missionSite.sun.longestHiddenHours.toFixed(1)} h · DTE{" "}
                        {(missionSite.earth.visibleFraction * 100).toFixed(0)}% · blackout ≤{" "}
                        {missionSite.earth.longestHiddenHours.toFixed(1)} h
                        {missionSite.skyline ? ` · skyline ${missionSite.skyline.source}` : ""}
                      </>
                    ) : (
                      <>
                        Sun {selectedSiteSky.sunlitPct}% ({selectedSiteSky.meanSunElDeg >= 0 ? "+" : ""}
                        {selectedSiteSky.meanSunElDeg}°) · DTE {selectedSiteSky.earthVisPct}% (
                        {selectedSiteSky.meanEarthElDeg >= 0 ? "+" : ""}
                        {selectedSiteSky.meanEarthElDeg}°)
                      </>
                    )}
                  </span>
                </div>

                {advanced && (
                  <div className="mission-kv-row kv-advanced">
                    <span className="kv-label">Libration</span>
                    <span className="kv-val">
                      Sub-Earth {formatLatLon(stayMetrics.subEarth.latDeg, stayMetrics.subEarth.lonDeg)} ·{" "}
                      {stayMetrics.earthMoonDistKm.toLocaleString("en-US")} km
                    </span>
                  </div>
                )}

                <div className="mission-kv-row">
                  <span className="kv-label">Launch</span>
                  <span className="kv-val">
                    {effectiveDepartureUtc.slice(0, 16).replace("T", " ")}Z
                    {selectedWindow ? ` · Az ${selectedWindow.azimuthDeg.toFixed(0)}°` : ""} · KSC
                  </span>
                </div>

                {traj && (
                  <div className="mission-kv-row">
                    <span className="kv-label">Trajectory</span>
                    <span className="kv-val">
                      KSC → {site.name} · Δv {traj.totalDeltaVKmS.toFixed(2)} km/s
                    </span>
                  </div>
                )}

                {liveTelemetry && (launched || progress > 0) && (
                  <div className="mission-kv-row kv-advanced">
                    <span className="kv-label">In Flight</span>
                    <span className="kv-val">
                      {liveTelemetry.velocityKmS.toFixed(2)} km/s · {liveTelemetry.accelMS2.toFixed(1)} m/s² · Fuel{" "}
                      {liveTelemetry.fuelPct.toFixed(0)}%
                    </span>
                  </div>
                )}

                {advanced && (nowSample || traj) && (
                  <div className="mission-kv-row kv-advanced">
                    <span className="kv-label">Telemetry</span>
                    <span className="kv-val">
                      {nowSample
                        ? `Sun ${nowSample.sun.elDeg.toFixed(0)}° · Earth ${nowSample.earth.elDeg.toFixed(0)}°`
                        : ""}
                      {nowSample && traj ? " · " : ""}
                      {traj
                        ? `${traj.solver} · ${(traj.propellantUsedKg / 1000).toFixed(1)} t prop`
                        : ""}
                    </span>
                  </div>
                )}
              </section>

              <MissionCheck
                site={{ latDeg: site.latDeg, lonDeg: site.lonDeg }}
                siteName={site.name}
                startUtc={stayMetrics.arrivalUtc}
                endUtc={stayMetrics.surfaceEndUtc}
              />

              {/* Full-Height Candidate Sites List */}
              <section className="sidebar-list-section" aria-label="Candidate landing sites">
                <div className="section-head-row">
                  <span className="micro-label">SITES ({rankedSites.length})</span>
                  <select
                    aria-label="Filter category"
                    className="compact-select"
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value as CategoryFilter)}
                  >
                    <option value="all">All ({allRankedSites.length})</option>
                    {(["artemis_candidate", "apollo", "international", "clps"] as const).map((cat) => (
                      <option key={cat} value={cat}>
                        {SITE_CATEGORY_LABELS[cat]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="site-list-pro">
                  {rankedSites.map(({ site: s, risk }, idx) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`site-pro-row ${s.id === site.id ? "selected" : ""}`}
                      onClick={() => setSiteId(s.id)}
                    >
                      <span className="pro-rank">{String(idx + 1).padStart(2, "0")}</span>
                      <span className="pro-site-name">{s.name}</span>
                      <span
                        className="pro-score-val"
                        style={{ color: getScoreStroke(risk.viability, risk.suitable) }}
                      >
                        {risk.suitable ? Math.round(risk.viability) : "NO"}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            </div>
          )}

          {panelTab === "risk" && (
            <div className="panel-body panel-body-risk">
              <div className="section-head-row">
                <span className="micro-label">GLOBAL RISK LAYER</span>
                <button
                  type="button"
                  className={`mini-switch ${is3DHeatmapActive ? "on" : ""}`}
                  onClick={() => setShowRiskOverlay3D(!showRiskOverlay3D)}
                  title="Project this layer onto the 3D Moon sphere"
                >
                  3D Globe: {is3DHeatmapActive ? "ON" : "AUTO"}
                </button>
              </div>

              <div className="layer-row">
                {layerOptions.map((layer) => (
                  <button
                    key={layer.id}
                    type="button"
                    className={activeLayerMeta.id === layer.id ? "chip active" : "chip"}
                    onClick={() => setActiveLayerId(layer.id)}
                  >
                    {SHORT_LAYER_LABELS[layer.id]}
                    {layer.isPlaceholder && !layerIsLive(layer) ? "*" : ""}
                  </button>
                ))}
              </div>

              <p className="layer-desc">
                {liveLayerImage ? (
                  <span className="tag">live</span>
                ) : activeLayerIsLive && missionMapBusy ? (
                  <span className="tag">loading</span>
                ) : !activeLayerIsLive && activeLayerMeta.isPlaceholder ? (
                  <span className="tag">placeholder</span>
                ) : null}{" "}
                {activeLayerIsLive ? activeLayerMeta.liveDescription : activeLayerMeta.description}
              </p>
              {activeLayerIsLive && missionMapError && !liveLayerImage && (
                <p className="layer-desc" style={{ color: "#d98a82" }}>
                  {missionMapError}
                </p>
              )}

              {liveLayerImage && missionMap ? (
                <LiveLayerMap
                  src={liveLayerImage.src}
                  alt={liveLayerImage.description}
                  region={missionMap.region}
                  aspectRatio={`${missionMap.imageWidth} / ${missionMap.imageHeight}`}
                  sites={sites}
                  selectedSiteId={site.id}
                  onSelectSite={setSiteId}
                  highlights={globeHighlights ?? []}
                  footerLeft={
                    liveLayerImage.layer === "pass"
                      ? `${missionMap.cells.passing.toLocaleString()} / ${missionMap.cells.total.toLocaleString()} cells pass`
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
                    className="risk-map-canvas-wrap"
                    style={{
                      aspectRatio: "2 / 1",
                      display: "grid",
                      placeItems: "center",
                      padding: "1rem",
                      textAlign: "center",
                      opacity: 0.85,
                    }}
                  >
                    <p className="layer-desc" style={{ margin: 0 }}>
                      {mapWaitingForScore
                        ? "Scoring the selected site first; the whole-Moon map starts right after (the server runs one job at a time)."
                        : missionMapBusy
                        ? "Computing the whole-Moon map for this stay (~40 s). Every live layer comes from this one job."
                        : missionMapError
                          ? "Live map unavailable. Landing Viability below is still scored live."
                          : "Waiting for the live map…"}
                    </p>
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
                  onSelectSite={setSiteId}
                  subSolar={stayMetrics.subSolar}
                  subEarth={stayMetrics.subEarth}
                />
              )}

              {liveLayerImage ? (
                liveLayerImage.colors ? (
                  <div className="legend-bar-wrap">
                    <div className="legend-labels" style={{ justifyContent: "flex-start", gap: 12, flexWrap: "wrap" }}>
                      {Object.entries(liveLayerImage.colors).map(([key, color]) => (
                        <span key={key} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                          <span
                            style={{
                              display: "inline-block",
                              width: 10,
                              height: 10,
                              borderRadius: 2,
                              background: color,
                              border: "1px solid rgba(255,255,255,0.25)",
                            }}
                          />
                          {PASS_LEGEND_LABELS[key] ?? key}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="legend-bar-wrap">
                    <div className="legend-bar" style={{ background: LIVE_METRIC_GRADIENT_CSS }} />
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

              <section className="weights-card" aria-label="Landing risk factors">
                <div className="section-head-row">
                  <span className="micro-label">LANDING VIABILITY</span>
                  <span className="micro-label" style={{ opacity: 0.7 }}>
                    {riskHeadline}
                  </span>
                </div>
                {riskScoring && (
                  <p className="layer-desc" style={{ marginTop: 0 }}>
                    Querying /mission/site for {site.name} · {stayStartDate} → {stayEndDate}. The live
                    backend takes ~30–60 s per change.
                  </p>
                )}
                {riskUnavailable && apiRiskError && (
                  <p className="layer-desc" style={{ marginTop: 0, color: "#d98a82" }}>
                    {apiRiskError}{" "}
                    <button type="button" className="chip" onClick={() => setRiskRetryNonce((n) => n + 1)}>
                      Retry
                    </button>
                  </p>
                )}
                <p className="layer-desc" style={{ marginTop: 0 }}>
                  Gates then weighted margins (slope {Math.round(RISK_WEIGHTS.slope * 100)}% · roughness{" "}
                  {Math.round(RISK_WEIGHTS.roughness * 100)}% · power {Math.round(RISK_WEIGHTS.power * 100)}% ·
                  comms {Math.round(RISK_WEIGHTS.comms * 100)}%). Disk {displayedRisk.diskRadiusM} m · stay{" "}
                  {surfaceStayHours} h
                  {stayExceedsMissionWindow
                    ? ` (scored first ${MISSION_WINDOW_MAX_DAYS} d)`
                    : ""}
                  .
                  {apiRisk?.placeholder ? " · placeholder DEM/ephemeris" : ""}
                </p>
                <div
                  className="mission-kv-list"
                  style={riskScoring || riskUnavailable ? { opacity: 0.35 } : undefined}
                  aria-busy={riskScoring}
                >
                  {(
                    [
                      ["Slope", displayedRisk.factors.slope, "°"],
                      ["Roughness", displayedRisk.factors.roughness, " m"],
                      ["Dark gap", displayedRisk.factors.power, " h"],
                      ["No-Earth", displayedRisk.factors.comms, " h"],
                    ] as const
                  ).map(([label, factor, unit]) => (
                    <div key={label} className="mission-kv-row">
                      <span className="kv-label">{label}</span>
                      <span
                        className="kv-val"
                        style={{ color: factor.gateFailed ? "#d98a82" : undefined }}
                      >
                        {factor.worst.toFixed(unit === " m" ? 2 : 1)}
                        {unit} / {factor.limit}
                        {unit}
                        {factor.gateFailed ? " · FAIL" : ` · ${Math.round(factor.score)}`}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}
        </aside>
      )}

      {/* Minimal Centered Floating Bottom Dock */}
      <div className="minimal-dock">
        <div className="dock-utility-row">
          {/* Launch date and days on the Moon are set in the spacecraft configurator. */}
          <button
            type="button"
            className="dock-window-group"
            onClick={() => setVehicleModalOpen(true)}
            title={`${stayMetrics.phaseLabel} · Launch ${effectiveDepartureUtc} · change in the spacecraft configurator`}
            style={{ cursor: "pointer", font: "inherit", color: "inherit", background: "none", border: 0, padding: 0 }}
          >
            <span className="dock-window-label">Launch</span>
            <span className="dock-date-input" style={{ display: "inline-flex", alignItems: "center" }}>
              {effectiveDepartureUtc.slice(0, 10)} · {effectiveDepartureUtc.slice(11, 16)}Z
            </span>
            <span className="dock-date-sep" aria-hidden="true">·</span>
            <span className="dock-stay-badge">{stayMetrics.stayDays} d on Moon</span>
          </button>

          {showHomeAction && (
            <button
              type="button"
              className="dock-home-btn"
              onClick={resetToHome}
              title="Return to initial home screen"
            >
              ← Home
            </button>
          )}
        </div>

        <div className="dock-main-row">
          <button
            type="button"
            className="btn-vehicle-compact"
            onClick={() => setVehicleModalOpen(true)}
          >
            {hasSelectedVehicle ? activeVehicleName : "Select Spacecraft"}
            {hasSelectedVehicle && !isCustomVehicle && activePreset && !activePreset.verified && (
              <span className="tag" title="Lander mass and thrust in the catalog are placeholders, not checked against sources">
                unverified specs
              </span>
            )}
          </button>

          <button
            type="button"
            className={`btn-launch-cta ${(traj || trajLoading) && !twrInvalid ? "ready" : ""}`}
            onMouseEnter={handleLaunchMouseEnter}
            onMouseLeave={handleLaunchMouseLeave}
            onClick={() => {
              // While the live solver is still computing, remember the click and launch on arrival.
              if (trajLoading) setAutoLaunchPending(true);
              else handleLaunchClick();
            }}
            disabled={twrInvalid || (!traj && !trajLoading)}
            aria-busy={trajLoading}
            title={
              twrInvalid
                ? "Lift-off TWR is ≤ 1.0 — reduce mass in Spacecraft configurator"
                : trajLoading
                  ? "Computing the trajectory with the live solver (about 10 s). Click to launch as soon as it is ready."
                  : !traj
                    ? "No trajectory: is the API running?"
                    : undefined
            }
          >
            {twrInvalid
              ? "TWR < 1"
              : trajLoading
                ? autoLaunchPending
                  ? "Computing…"
                  : "Launch"
                : !traj
                  ? "No trajectory"
                  : preparingLaunch
                  ? "Aligning…"
                  : progress >= 1
                    ? "Relaunch"
                    : launched && playing
                      ? "In Flight"
                      : "Launch"}
          </button>
        </div>

        {traj && (
          <div className="dock-playback-row">
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                clearLaunchTimer();
                if (!launched) setLaunched(true);
                if (progress >= 0.995) {
                  setProgress(0);
                  setCameraOverride(null);
                  setPlaying(true);
                  return;
                }
                setPlaying((p) => !p);
              }}
              aria-label={playing ? "Pause" : "Play"}
              title={playing ? "Pause" : "Play"}
            >
              {playing ? "⏸" : "▶"}
            </button>

            <button
              type="button"
              className="icon-btn"
              onClick={resetFlight}
              aria-label="Reset trajectory"
              title="Reset trajectory"
            >
              ↺
            </button>

            <button
              type="button"
              className="icon-btn"
              onClick={cycleSpeed}
              aria-label="Playback speed"
              title="Change speed"
            >
              {speed}×
            </button>

            <div className="view-pills" role="group" aria-label="Camera view">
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

            <input
              type="range"
              min={0}
              max={1}
              step={0.002}
              value={progress}
              aria-label="Flight progress"
              className="dock-scrubber"
              onPointerDown={() => {
                clearLaunchTimer();
                setPlaying(false);
              }}
              onChange={(e) => {
                clearLaunchTimer();
                const val = Number(e.target.value);
                if (!launched && val > 0) setLaunched(true);
                setProgress(val);
              }}
            />

            <span className="dock-dv">{traj.totalDeltaVKmS.toFixed(1)} km/s</span>
          </div>
        )}
      </div>

      {/* Bottom-Left Live Launch Telemetry Visor */}
      {liveTelemetry && (launched || preparingLaunch || progress > 0) && (
        <aside className="launch-visor" aria-label="Launch telemetry visor">
          <div className="visor-head">
            <span className="visor-phase-wrap">
              <span
                className={`visor-dot ${preparingLaunch ? "preparing" : playing ? "live" : ""}`}
                aria-hidden="true"
              />
              <span className="visor-phase">
                {preparingLaunch && progress === 0 ? "ALIGNING EARTH" : liveTelemetry.phase}
              </span>
            </span>
            <span className="visor-clock">
              {preparingLaunch && progress === 0 ? "T-00:02" : liveTelemetry.clock}
            </span>
          </div>

          <div className="visor-metrics">
            <div className="visor-metric-row">
              <div className="visor-metric-top">
                <span className="visor-label" title="From the API trajectory: Earth-relative until lunar orbit insertion, Moon-relative after">
                  VELOCITY {liveTelemetry.phase === "LOI BURN" || liveTelemetry.phase === "LUNAR ORBIT" || liveTelemetry.phase === "DESCENT" ? "(MOON)" : "(EARTH)"}
                </span>
                <span className="visor-val-group">
                  <strong className="visor-val">{liveTelemetry.velocityKmS.toFixed(2)} km/s</strong>
                  <span className="visor-sub">
                    {Math.round(liveTelemetry.velocityKmS * 1000).toLocaleString("en-US")} m/s
                  </span>
                </span>
              </div>
              <div className="visor-bar-track" aria-hidden="true">
                <div
                  className="visor-bar-fill vel"
                  style={{ width: `${Math.min(100, (liveTelemetry.velocityKmS / 11.2) * 100)}%` }}
                />
              </div>
            </div>

            <div className="visor-metric-row">
              <div className="visor-metric-top">
                <span className="visor-label" title="Illustrative burn profile, not from the solver">ACCELERATION · EST.</span>
                <span className="visor-val-group">
                  <strong className="visor-val">{liveTelemetry.accelMS2.toFixed(1)} m/s²</strong>
                  <span className="visor-sub">{liveTelemetry.accelG.toFixed(2)} G</span>
                </span>
              </div>
              <div className="visor-bar-track" aria-hidden="true">
                <div
                  className="visor-bar-fill accel"
                  style={{ width: `${Math.min(100, (liveTelemetry.accelMS2 / 30) * 100)}%` }}
                />
              </div>
            </div>

            <div className="visor-metric-row">
              <div className="visor-metric-top">
                <span className="visor-label" title="Total use is the API's propellantUsedKg; the split between burns is illustrative">PROPELLANT · EST. SPLIT</span>
                <span className="visor-val-group">
                  <strong className="visor-val">{liveTelemetry.fuelPct.toFixed(0)}%</strong>
                  <span className="visor-sub">{liveTelemetry.fuelRemainingT.toFixed(1)} t</span>
                </span>
              </div>
              <div className="visor-bar-track" aria-hidden="true">
                <div
                  className={`visor-bar-fill fuel ${liveTelemetry.fuelPct < 15 ? "low" : ""}`}
                  style={{ width: `${Math.max(0, Math.min(100, liveTelemetry.fuelPct))}%` }}
                />
              </div>
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}

/* ---------- UI Subcomponents ---------- */

function LandingRiskPieChart({ risk }: { risk: LandingRiskResult }) {
  const items = [
    {
      key: "slope",
      label: "Slope",
      value: risk.factors.slope.score,
      weight: RISK_WEIGHTS.slope,
      color: "#82b09a",
      failed: risk.factors.slope.gateFailed,
    },
    {
      key: "roughness",
      label: "Roughness",
      value: risk.factors.roughness.score,
      weight: RISK_WEIGHTS.roughness,
      color: "#d6c7a1",
      failed: risk.factors.roughness.gateFailed,
    },
    {
      key: "power",
      label: "Power",
      value: risk.factors.power.score,
      weight: RISK_WEIGHTS.power,
      color: "#d6a56a",
      failed: risk.factors.power.gateFailed,
    },
    {
      key: "comms",
      label: "Comms",
      value: risk.factors.comms.score,
      weight: RISK_WEIGHTS.comms,
      color: "#7ea3c4",
      failed: risk.factors.comms.gateFailed,
    },
  ] as const;

  const weightSum = items.reduce((acc, item) => acc + item.weight, 0);
  const slicesWithContrib = items.map((item) => ({
    ...item,
    contrib: risk.suitable
      ? Math.max(1, item.value * item.weight)
      : item.failed
        ? Math.max(1, item.weight)
        : Math.max(0.5, item.weight * 0.35),
    weightPct: Math.round((item.weight / weightSum) * 100),
  }));
  const totalContrib = slicesWithContrib.reduce((acc, s) => acc + s.contrib, 0);
  const centerLabel = risk.suitable ? String(Math.round(risk.viability)) : "0";

  let currentAngle = -Math.PI / 2;
  const cx = 42;
  const cy = 42;
  const r = 38;

  const wedges = slicesWithContrib.map((slice) => {
    const startAngle = currentAngle;
    const sweep = (slice.contrib / totalContrib) * Math.PI * 2;
    const endAngle = startAngle + sweep;
    currentAngle = endAngle;

    const x1 = cx + r * Math.cos(startAngle);
    const y1 = cy + r * Math.sin(startAngle);
    const x2 = cx + r * Math.cos(endAngle);
    const y2 = cy + r * Math.sin(endAngle);
    const largeArc = sweep > Math.PI ? 1 : 0;
    const d = `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;

    return { ...slice, d };
  });

  return (
    <div
      className="score-pie-wrap"
      aria-label={`Landing viability ${centerLabel} of 100`}
    >
      <svg width="84" height="84" viewBox="0 0 84 84" role="img" aria-hidden="true">
        {wedges.map((wedge) => (
          <path
            key={wedge.key}
            d={wedge.d}
            fill={wedge.failed ? "#d98a82" : wedge.color}
            stroke="#080a0f"
            strokeWidth="1.5"
            opacity={risk.suitable || wedge.failed ? 1 : 0.55}
          />
        ))}
        <circle cx={cx} cy={cy} r={15} fill="#080a0f" />
        <text
          x={cx}
          y={cy}
          textAnchor="middle"
          dominantBaseline="central"
          className="pie-center-score"
          fill={getScoreStroke(risk.viability, risk.suitable)}
        >
          {centerLabel}
        </text>
      </svg>

      <div className="pie-legend">
        {slicesWithContrib.map((slice) => (
          <div key={slice.key} className="pie-legend-row">
            <span
              className="pie-dot"
              style={{ backgroundColor: slice.failed ? "#d98a82" : slice.color }}
            />
            <span className="pie-label">{slice.label}</span>
            <span className="pie-weight">{slice.weightPct}%</span>
            <strong className="pie-val">{slice.failed ? "FAIL" : Math.round(slice.value)}</strong>
          </div>
        ))}
        <p className="layer-desc">
          {risk.suitable ? (
            <>Landing viability from craft gates + margins (slope / roughness / power / comms).</>
          ) : (
            <>
              <span className="tag">no-go</span> Failed: {risk.failedGates.join(", ") || "—"}.
            </>
          )}
        </p>
      </div>
    </div>
  );
}

type RgbStop = [number, number, number, number];

const MAP_RAMPS: Record<Layer["id"], RgbStop[]> = {
  risk: [
    [0.0, 34, 197, 94],
    [0.5, 234, 179, 8],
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
  onSelectSite,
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
  onSelectSite: (id: string) => void;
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
            className="map-site-pin"
            style={{ ...place(p), backgroundColor: "#2ecc71", width: 7, height: 7, pointerEvents: "none" }}
            title={`Passing cell ${formatLatLon(p.latDeg, p.lonDeg)}`}
          />
        ))}
        {catalogSites.map((s) => {
          const isSelected = s.id === selectedSiteId;
          return (
            <button
              key={s.id}
              type="button"
              className={`map-site-pin ${isSelected ? "selected" : ""}`}
              style={{ ...place(s), backgroundColor: isSelected ? "#ffffff" : "rgba(255,255,255,0.55)" }}
              onClick={() => onSelectSite(s.id)}
              title={`${s.name} (${formatLatLon(s.latDeg, s.lonDeg)})`}
              aria-label={`Select ${s.name}`}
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
  onSelectSite,
  subSolar = null,
  subEarth = null,
}: {
  layerId: Layer["id"];
  rankedSites: Array<{ site: Site; risk: LandingRiskResult }>;
  selectedSiteId: string;
  onSelectSite: (id: string) => void;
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

        const [hr, hg, hb] = sampleColorRamp(stops, val);
        const shade = albedoLuma && cellIdx < albedoLuma.length ? 0.58 + 0.62 * albedoLuma[cellIdx] : 1;
        const idx = cellIdx * 4;
        data[idx] = Math.min(255, Math.round(hr * shade));
        data[idx + 1] = Math.min(255, Math.round(hg * shade));
        data[idx + 2] = Math.min(255, Math.round(hb * shade));
        data[idx + 3] = 232;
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
        <span className="map-hemisphere-tag center">NEAR SIDE · 0°</span>
        <span className="map-hemisphere-tag right">FAR</span>

        {rankedSites.map(({ site: s, risk }) => {
          const leftPct = ((s.lonDeg + 180) / 360) * 100;
          const topPct = Math.min(96, Math.max(4, ((90 - s.latDeg) / 180) * 100));
          const isSelected = s.id === selectedSiteId;
          const pinColor = getScoreStroke(risk.viability, risk.suitable);
          return (
            <button
              key={s.id}
              type="button"
              className={`map-site-pin ${isSelected ? "selected" : ""}`}
              style={{
                left: `${leftPct}%`,
                top: `${topPct}%`,
                backgroundColor: pinColor,
              }}
              onClick={() => onSelectSite(s.id)}
              title={`${s.name} · viability ${risk.suitable ? Math.round(risk.viability) : 0}/100 (${formatLatLon(s.latDeg, s.lonDeg)})`}
              aria-label={`Select ${s.name}`}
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
            {activeEntry.risk.suitable
              ? `${Math.round(activeEntry.risk.viability)}/100 · suitable`
              : `NO-GO · ${activeEntry.risk.failedGates.join(", ") || "gates"}`}
          </span>
        </div>
      )}
    </div>
  );
}
