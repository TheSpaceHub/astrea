"use client";
/**
 * The app's single state: every page and component reads from here, and user interaction only
 * changes it through the setters below.
 *
 * The mission is set by four inputs:
 *   point              selected point on the Moon (free coordinates; within 2 km of a catalog site,
 *                      that site counts as selected: `site`)
 *   earliestLaunchUtc  the launch is the first trajectory opportunity at or after it
 *   stayDays           days on the surface after landing
 *   viewUtc            the instant being looked at (globe lighting, surface sky); it never changes
 *                      any computed result
 * and everything else is derived: the trajectory (one request for the whole app), the timeline
 * (launch, landing, end of stay) and the stay metrics the panels show. The four inputs are kept
 * in this browser across reloads.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { siteById } from "@lunar/catalog";
import type { LatLon, Layer, Site, TrajectoryResponse } from "@lunar/contracts";
import { isRocketId, type RocketId } from "@/data/rocketsData";
import {
  DEFAULT_DEPARTURE_UTC,
  DEFAULT_CUSTOM_VEHICLE,
  DEFAULT_RISK_WEIGHTS,
  type CustomVehicleSpec,
  type RiskWeights,
  type StayWindowMetrics,
} from "./mission-data";
import { MISSION_VEHICLE_ID, sanitizeMission, TRANSFER_MS, type MissionParams } from "./mission";
import {
  cachedTrajectory,
  clampStayDays,
  hasCachedTrajectory,
  isoUtc,
  missionTimeline,
  normalizePoint,
  siteAtPoint,
  skyAt,
  stayMetricsOf,
  trajectoryRequest,
  type MissionTimeline,
} from "./mission-store";

/** Lunar South Pole viability saved with the chosen architecture. */
export interface LunarViability {
  /** Lunar payload left after the user's mass change, tonnes. */
  lunarMarginT: number;
  lunarBasis: "TLI" | "Surface";
  /** Estimated surface payload, tonnes (null when set by another vehicle). */
  surfacePayloadT: number | null;
  /** Maximum tolerable landing slope, degrees (null when set by the HLS lander). */
  maxSlopeDeg: number | null;
  liftoffTWR: number;
}

/** Launch vehicle chosen in the vehicle selector, with the user's lift-off mass. */
export interface LaunchVehicleConfig {
  id: RocketId;
  massT: number;
  lunar?: LunarViability;
  /** Landing parameters set in the vehicle selector (lib/mission.ts); defaults when absent. */
  mission?: MissionParams;
}

// v2: SLS-only selector with landing parameters; v1 entries (other vehicles) are dropped.
const LV_STORAGE_KEY = "lunar-planner.launchVehicle.v2";
const MISSION_STORAGE_KEY = "lunar-planner.mission.v1";

const DEFAULT_SITE = siteById("change-4");
const DEFAULT_POINT: LatLon = { latDeg: DEFAULT_SITE?.latDeg ?? -45.4446, lonDeg: DEFAULT_SITE?.lonDeg ?? 177.5991 };
export const DEFAULT_STAY_DAYS = 11;
const DEFAULT_VIEW_UTC = isoUtc(Date.parse(DEFAULT_DEPARTURE_UTC) + TRANSFER_MS);

interface MissionInputs {
  point: LatLon;
  earliestLaunchUtc: string;
  stayDays: number;
  viewUtc: string;
}

const DEFAULT_INPUTS: MissionInputs = {
  point: DEFAULT_POINT,
  earliestLaunchUtc: DEFAULT_DEPARTURE_UTC,
  stayDays: DEFAULT_STAY_DAYS,
  viewUtc: DEFAULT_VIEW_UTC,
};

const validUtc = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

function readStoredInputs(): MissionInputs | null {
  try {
    const raw = window.localStorage.getItem(MISSION_STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<MissionInputs>;
    const p = v.point;
    if (!p || !Number.isFinite(p.latDeg) || !Number.isFinite(p.lonDeg)) return null;
    return {
      point: normalizePoint(p),
      earliestLaunchUtc: validUtc(v.earliestLaunchUtc) ? isoUtc(Date.parse(v.earliestLaunchUtc)) : DEFAULT_INPUTS.earliestLaunchUtc,
      stayDays: clampStayDays(Number(v.stayDays)),
      viewUtc: validUtc(v.viewUtc) ? isoUtc(Date.parse(v.viewUtc)) : DEFAULT_INPUTS.viewUtc,
    };
  } catch {
    return null;
  }
}

export type SurfaceMode = "pip" | "full" | null;

function mapRocketToCatalogId(id: RocketId): string {
  switch (id) {
    case "starship-hls":
    case "starship":
      return "starship-hls";
    case "new-glenn":
      return "blue-moon-mk2";
    case "falcon-9-clps":
    case "falcon-9":
      return "nova-c-odysseus";
    case "vulcan-vc6":
      return "chandrayaan-vikram";
    case "sls-block-1":
    case "saturn-v":
    case "mercury-redstone":
    default:
      return "apollo-lm-eagle";
  }
}

function readStoredVehicle(): LaunchVehicleConfig | null {
  try {
    const raw = window.localStorage.getItem(LV_STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<LaunchVehicleConfig>;
    if (!isRocketId(v.id) || v.id !== MISSION_VEHICLE_ID || typeof v.massT !== "number" || !Number.isFinite(v.massT)) return null;
    return { id: v.id, massT: v.massT, lunar: v.lunar, mission: sanitizeMission(v.mission) };
  } catch {
    return null;
  }
}

export type LaunchStatus = { kind: "idle" } | { kind: "waiting" } | { kind: "error"; message: string };

/** A trajectory request that has not answered after this long counts as failed (LAUNCH says so). */
const TRAJECTORY_TIMEOUT_MS = 45_000;

interface AppState {
  // ---- mission inputs (the only things the user sets about the mission) ----
  /** Selected point on the Moon (free coordinates). */
  point: LatLon;
  /** Select a point; within 2 km of a catalog site, that site becomes the selected site. */
  selectPoint(p: LatLon): void;
  /** Select a catalog site (sets the point to its coordinates). */
  setSiteId(id: string): void;
  earliestLaunchUtc: string;
  setEarliestLaunchUtc(utc: string): void;
  stayDays: number;
  setStayDays(days: number): void;
  /** The instant being looked at; changes what is shown, never what is computed. */
  viewUtc: string;
  setViewUtc(utc: string): void;

  // ---- derived from the inputs (read-only) ----
  /** The selected site: the catalog site the point snaps to, or a custom site at the point. */
  site: Site;
  siteId: string;
  /** The mission's trajectory (one request for the whole app); null while loading or on failure. */
  trajectory: TrajectoryResponse | null;
  trajectoryLoading: boolean;
  /** Launch / landing / end of stay. Estimated (solved = false) until the trajectory is known. */
  timeline: MissionTimeline;
  /** The stay window as the panels use it (departureUtc, arrivalUtc, surfaceEndUtc, stayDays, ...). */
  stay: StayWindowMetrics;
  /** Sub-solar and sub-Earth points at the viewing time. */
  viewSky: { subSolar: LatLon; subEarth: LatLon };
  spacecraftId: string;
  setSpacecraftId(id: string): void;
  hasSelectedVehicle: boolean;
  setHasSelectedVehicle(v: boolean): void;
  isCustomVehicle: boolean;
  setIsCustomVehicle(v: boolean): void;
  customVehicle: CustomVehicleSpec;
  setCustomVehicle(v: CustomVehicleSpec): void;
  vehicleModalOpen: boolean;
  setVehicleModalOpen(v: boolean): void;
  /** Bumped when a "New Launch" setup is confirmed; the home page plays the launch on change. */
  launchRequest: number;
  requestLaunch(): void;
  launchVehicle: LaunchVehicleConfig | null;
  setLaunchVehicle(v: LaunchVehicleConfig | null): void;
  riskWeights: RiskWeights;
  setRiskWeights(w: RiskWeights): void;
  activeLayerId: Layer["id"];
  setActiveLayerId(id: Layer["id"]): void;
  showRiskOverlay3D: boolean;
  setShowRiskOverlay3D(show: boolean): void;
  surfaceMode: SurfaceMode;
  setSurfaceMode(mode: SurfaceMode): void;
  landingPending: boolean;
  setLandingPending(pending: boolean): void;
  /** True while a launched trajectory is drawn; the New Launch square shows inverted and hides it on click. */
  trajectoryShown: boolean;
  setTrajectoryShown(shown: boolean): void;
  /**
   * Long-term analysis (set by the setup's LONG-TERM ANALYSIS button): the Layers map comes from
   * /mission/longterm (one 18.6-year nodal cycle) instead of the stay window, and LAUNCH is off.
   */
  longTermAnalysis: boolean;
  setLongTermAnalysis(on: boolean): void;
  /** Site comparison side panel (opened from the COMPARE nav square) and how many sites it holds. */
  compareOpen: boolean;
  setCompareOpen(open: boolean): void;
  compareCount: number;
  setCompareCount(n: number): void;
  /** What LAUNCH is doing, shown on the LAUNCH square: waiting for the trajectory, or why it failed. */
  launchStatus: LaunchStatus;
  setLaunchStatus(s: LaunchStatus): void;
  /** Last trajectory request error (null when the last request worked). */
  trajectoryError: string | null;
  /** Ask for the trajectory again (after a failure or a timeout). */
  retryTrajectory(): void;
  homeResetCount: number;
  resetToHome(): void;
  resetView(): void;
}

const Ctx = createContext<AppState | null>(null);

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [inputs, setInputs] = useState<MissionInputs>(DEFAULT_INPUTS);
  const [spacecraftId, setSpacecraftId] = useState("starship-hls");
  const [hasSelectedVehicle, setHasSelectedVehicle] = useState(false);
  const [isCustomVehicle, setIsCustomVehicle] = useState(false);
  const [customVehicle, setCustomVehicle] = useState<CustomVehicleSpec>(DEFAULT_CUSTOM_VEHICLE);
  const [vehicleModalOpen, setVehicleModalOpen] = useState(false);
  const [launchRequest, setLaunchRequest] = useState(0);
  const requestLaunch = useCallback(() => setLaunchRequest((n) => n + 1), []);
  const [launchVehicleState, setLaunchVehicleState] = useState<LaunchVehicleConfig | null>(null);
  const launchVehicle = launchVehicleState;
  const [riskWeights, setRiskWeights] = useState<RiskWeights>(DEFAULT_RISK_WEIGHTS);
  const [activeLayerId, setActiveLayerId] = useState<Layer["id"]>("risk");
  const [showRiskOverlay3D, setShowRiskOverlay3D] = useState(false);
  const [surfaceMode, setSurfaceMode] = useState<SurfaceMode>(null);
  const [landingPending, setLandingPending] = useState(false);
  const [trajectoryShown, setTrajectoryShown] = useState(false);
  const [longTermAnalysis, setLongTermAnalysis] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareCount, setCompareCount] = useState(0);
  const [launchStatus, setLaunchStatus] = useState<LaunchStatus>({ kind: "idle" });
  const [trajectoryError, setTrajectoryError] = useState<string | null>(null);
  const [trajectoryRetry, setTrajectoryRetry] = useState(0);
  const retryTrajectory = useCallback(() => setTrajectoryRetry((n) => n + 1), []);
  const [homeResetCount, setHomeResetCount] = useState(0);

  // ---- mission inputs ----
  const [inputsLoaded, setInputsLoaded] = useState(false);
  useEffect(() => {
    const stored = readStoredInputs();
    if (stored) setInputs(stored);
    setInputsLoaded(true);
  }, []);
  useEffect(() => {
    if (!inputsLoaded) return;
    try {
      window.localStorage.setItem(MISSION_STORAGE_KEY, JSON.stringify(inputs));
    } catch {
      // Storage can be unavailable; state still works in-memory.
    }
  }, [inputs, inputsLoaded]);

  const selectPoint = useCallback((p: LatLon) => {
    if (!Number.isFinite(p.latDeg) || !Number.isFinite(p.lonDeg)) return;
    const site = siteAtPoint(normalizePoint(p));
    // a snapped point takes the site's exact coordinates, so it is the same as picking the site
    setInputs((s) => ({ ...s, point: { latDeg: site.latDeg, lonDeg: site.lonDeg } }));
  }, []);
  const setSiteId = useCallback((id: string) => {
    const s = siteById(id);
    if (s) setInputs((x) => ({ ...x, point: { latDeg: s.latDeg, lonDeg: s.lonDeg } }));
  }, []);
  const setEarliestLaunchUtc = useCallback((utc: string) => {
    if (validUtc(utc)) setInputs((s) => ({ ...s, earliestLaunchUtc: isoUtc(Date.parse(utc)) }));
  }, []);
  const setStayDays = useCallback((days: number) => {
    setInputs((s) => ({ ...s, stayDays: clampStayDays(days) }));
  }, []);
  const setViewUtc = useCallback((utc: string) => {
    if (validUtc(utc)) setInputs((s) => ({ ...s, viewUtc: isoUtc(Date.parse(utc)) }));
  }, []);

  const site = useMemo(() => siteAtPoint(inputs.point), [inputs.point]);

  // ---- the one trajectory for the whole app ----
  const [trajectory, setTrajectory] = useState<TrajectoryResponse | null>(null);
  const [trajectoryLoading, setTrajectoryLoading] = useState(true);
  const trajReq = useMemo(
    () =>
      trajectoryRequest({
        site,
        earliestLaunchUtc: inputs.earliestLaunchUtc,
        spacecraftId,
        isCustomVehicle,
        customVehicle,
        launchVehicle: launchVehicleState,
      }),
    [site, inputs.earliestLaunchUtc, spacecraftId, isCustomVehicle, customVehicle, launchVehicleState],
  );
  useEffect(() => {
    let cancelled = false;
    setTrajectoryLoading(true);
    let timeout = 0;
    const run = () =>
      Promise.race([
        cachedTrajectory(trajReq),
        new Promise<never>((_, reject) => {
          timeout = window.setTimeout(
            () => reject(new Error(`no answer from the trajectory API after ${TRAJECTORY_TIMEOUT_MS / 1000} s`)),
            TRAJECTORY_TIMEOUT_MS,
          );
        }),
      ])
        .then((t) => {
          if (!cancelled) {
            setTrajectory(t);
            setTrajectoryError(null);
          }
        })
        .catch((err) => {
          console.warn(err);
          if (!cancelled) {
            setTrajectory(null);
            setTrajectoryError(err instanceof Error ? err.message : String(err));
          }
        })
        .finally(() => {
          window.clearTimeout(timeout);
          if (!cancelled) setTrajectoryLoading(false);
        });
    // The live solver takes ~10 s per request: a burst of input changes is collapsed into one
    // request, and configurations already computed come straight from the cache.
    if (hasCachedTrajectory(trajReq)) {
      run();
      return () => {
        cancelled = true;
        window.clearTimeout(timeout);
      };
    }
    const timer = window.setTimeout(run, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.clearTimeout(timeout);
    };
  }, [trajReq, trajectoryRetry]);

  const timeline = useMemo(
    () => missionTimeline(inputs.earliestLaunchUtc, inputs.stayDays, trajectory),
    [inputs.earliestLaunchUtc, inputs.stayDays, trajectory],
  );
  const stay = useMemo(() => stayMetricsOf(timeline), [timeline]);
  const viewSky = useMemo(() => skyAt(inputs.viewUtc), [inputs.viewUtc]);

  // Hydrate saved launch vehicle configuration after mount so server and client HTML match.
  useEffect(() => {
    const stored = readStoredVehicle();
    if (stored) {
      setLaunchVehicleState(stored);
      setHasSelectedVehicle(true);
      setSpacecraftId(mapRocketToCatalogId(stored.id));
      setIsCustomVehicle(false);
    }
  }, []);

  const setLaunchVehicle = useCallback((v: LaunchVehicleConfig | null) => {
    setLaunchVehicleState(v);
    setHasSelectedVehicle(Boolean(v));
    if (v) {
      setSpacecraftId(mapRocketToCatalogId(v.id));
      setIsCustomVehicle(false);
    }
    try {
      if (v) window.localStorage.setItem(LV_STORAGE_KEY, JSON.stringify(v));
      else window.localStorage.removeItem(LV_STORAGE_KEY);
    } catch {
      // Storage can be unavailable; state still works in-memory.
    }
  }, []);

  /** Brand / "Moon" nav: return the home view to its start without clearing the mission setup. */
  const resetView = useCallback(() => {
    setShowRiskOverlay3D(false);
    setVehicleModalOpen(false);
    setSurfaceMode(null);
    setLandingPending(false);
    setTrajectoryShown(false);
    setHomeResetCount((c) => c + 1);
  }, []);

  /** Explicit "Home" button: clear the vehicle and stay dates too. */
  const resetToHome = useCallback(() => {
    setLaunchVehicle(null);
    setShowRiskOverlay3D(false);
    setVehicleModalOpen(false);
    setSurfaceMode(null);
    setLandingPending(false);
    setTrajectoryShown(false);
    setInputs((s) => ({ ...DEFAULT_INPUTS, point: s.point }));
    setHomeResetCount((c) => c + 1);
  }, [setLaunchVehicle]);

  const value = useMemo(
    () => ({
      point: inputs.point,
      selectPoint,
      setSiteId,
      earliestLaunchUtc: inputs.earliestLaunchUtc,
      setEarliestLaunchUtc,
      stayDays: inputs.stayDays,
      setStayDays,
      viewUtc: inputs.viewUtc,
      setViewUtc,
      site,
      siteId: site.id,
      trajectory,
      trajectoryLoading,
      timeline,
      stay,
      viewSky,
      spacecraftId,
      setSpacecraftId,
      hasSelectedVehicle,
      setHasSelectedVehicle,
      isCustomVehicle,
      setIsCustomVehicle,
      customVehicle,
      setCustomVehicle,
      vehicleModalOpen,
      setVehicleModalOpen,
      launchRequest,
      requestLaunch,
      launchVehicle,
      setLaunchVehicle,
      riskWeights,
      setRiskWeights,
      activeLayerId,
      setActiveLayerId,
      showRiskOverlay3D,
      setShowRiskOverlay3D,
      surfaceMode,
      setSurfaceMode,
      landingPending,
      setLandingPending,
      trajectoryShown,
      setTrajectoryShown,
      longTermAnalysis,
      setLongTermAnalysis,
      compareOpen,
      setCompareOpen,
      compareCount,
      setCompareCount,
      launchStatus,
      setLaunchStatus,
      trajectoryError,
      retryTrajectory,
      homeResetCount,
      resetToHome,
      resetView,
    }),
    [
      inputs,
      selectPoint,
      setSiteId,
      setEarliestLaunchUtc,
      setStayDays,
      setViewUtc,
      site,
      trajectory,
      trajectoryLoading,
      timeline,
      stay,
      viewSky,
      spacecraftId,
      hasSelectedVehicle,
      isCustomVehicle,
      customVehicle,
      vehicleModalOpen,
      launchRequest,
      requestLaunch,
      launchVehicle,
      setLaunchVehicle,
      riskWeights,
      activeLayerId,
      showRiskOverlay3D,
      surfaceMode,
      landingPending,
      trajectoryShown,
      longTermAnalysis,
      compareOpen,
      compareCount,
      launchStatus,
      trajectoryError,
      homeResetCount,
      resetToHome,
      resetView,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAppState() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAppState must be used inside <AppStateProvider>");
  return v;
}
