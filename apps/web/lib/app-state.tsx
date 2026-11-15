"use client";
/**
 * App-wide state every page may read: Advanced Mode, selected site, selected/custom
 * spacecraft, configured launch vehicle architecture, launch window, and risk overlay.
 * Page-local playback state stays in the page.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Layer } from "@lunar/contracts";
import { isRocketId, type RocketId } from "@/data/rocketsData";
import {
  DEFAULT_DEPARTURE_UTC,
  DEFAULT_CUSTOM_VEHICLE,
  DEFAULT_RISK_WEIGHTS,
  DEFAULT_STAY_END_DATE,
  DEFAULT_STAY_START_DATE,
  type CustomVehicleSpec,
  type RiskWeights,
} from "./mission-data";
import { MISSION_VEHICLE_ID, sanitizeMission, type MissionParams } from "./mission";
import { RANGE_PRESETS, toUtcIso } from "./time-range";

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

interface AppState {
  advanced: boolean;
  setAdvanced(v: boolean): void;
  siteId: string;
  setSiteId(id: string): void;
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
  launchWindowIndex: number;
  setLaunchWindowIndex(index: number): void;
  stayStartDate: string;
  setStayStartDate(date: string): void;
  stayEndDate: string;
  setStayEndDate(date: string): void;
  /** Set both stay dates at once (vehicle selector: launch date + days on the Moon). */
  setStayDates(startDate: string, endDate: string): void;
  /** Exact launch instant (ISO UTC) chosen in the vehicle selector; the stay dates follow from it. */
  launchUtc: string;
  setLaunchUtc(utc: string): void;
  showRiskOverlay3D: boolean;
  setShowRiskOverlay3D(show: boolean): void;
  surfaceMode: SurfaceMode;
  setSurfaceMode(mode: SurfaceMode): void;
  landingPending: boolean;
  setLandingPending(pending: boolean): void;
  arrivalUtc: string | null;
  setArrivalUtc(utc: string | null): void;
  timeIndex: number;
  setTimeIndex(i: number): void;
  startUtc: string;
  endUtc: string;
  stepMinutes: number;
  setTimeWindow(startUtc: string, endUtc: string, stepMinutes: number): void;
  applyPreset(presetId: (typeof RANGE_PRESETS)[number]["id"]): void;
  homeResetCount: number;
  resetToHome(): void;
  resetView(): void;
}

const Ctx = createContext<AppState | null>(null);

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [advanced, setAdvanced] = useState(false);
  const [siteId, setSiteId] = useState("shackleton-ridge");
  const [spacecraftId, setSpacecraftId] = useState("starship-hls");
  const [hasSelectedVehicle, setHasSelectedVehicle] = useState(false);
  const [isCustomVehicle, setIsCustomVehicle] = useState(false);
  const [customVehicle, setCustomVehicle] = useState<CustomVehicleSpec>(DEFAULT_CUSTOM_VEHICLE);
  const [vehicleModalOpen, setVehicleModalOpen] = useState(false);
  const [launchRequest, setLaunchRequest] = useState(0);
  const requestLaunch = useCallback(() => setLaunchRequest((n) => n + 1), []);
  const [launchVehicle, setLaunchVehicleState] = useState<LaunchVehicleConfig | null>(null);
  const [riskWeights, setRiskWeights] = useState<RiskWeights>(DEFAULT_RISK_WEIGHTS);
  const [activeLayerId, setActiveLayerId] = useState<Layer["id"]>("risk");
  const [launchWindowIndex, setLaunchWindowIndex] = useState(0);
  const [stayStartDate, setStayStartDateRaw] = useState(DEFAULT_STAY_START_DATE);
  const [stayEndDate, setStayEndDateRaw] = useState(DEFAULT_STAY_END_DATE);
  const [launchUtc, setLaunchUtc] = useState(DEFAULT_DEPARTURE_UTC);
  const [timeIndex, setTimeIndex] = useState(0);
  const [stepMinutes, setStepMinutes] = useState<number>(RANGE_PRESETS[0].stepMinutes);
  const [showRiskOverlay3D, setShowRiskOverlay3D] = useState(false);
  const [surfaceMode, setSurfaceMode] = useState<SurfaceMode>(null);
  const [landingPending, setLandingPending] = useState(false);
  const [arrivalUtc, setArrivalUtc] = useState<string | null>(null);
  const [homeResetCount, setHomeResetCount] = useState(0);

  // The /explore window is its own state (full ISO times), independent of the home stay dates.
  const [startUtc, setStartUtc] = useState(`${DEFAULT_STAY_START_DATE}T00:00:00Z`);
  const [endUtc, setEndUtc] = useState(
    toUtcIso(new Date(Date.parse(`${DEFAULT_STAY_START_DATE}T00:00:00Z`) + RANGE_PRESETS[0].days * 86_400_000)),
  );

  const setStayStartDate = useCallback(
    (date: string) => {
      if (!date) return;
      setStayStartDateRaw(date);
      setStayEndDateRaw((prevEnd) => (date > prevEnd ? date : prevEnd));
    },
    [],
  );

  const setStayEndDate = useCallback(
    (date: string) => {
      if (!date) return;
      setStayEndDateRaw(date < stayStartDate ? stayStartDate : date);
    },
    [stayStartDate],
  );

  const setStayDates = useCallback((startDate: string, endDate: string) => {
    if (!startDate || !endDate) return;
    setStayStartDateRaw(startDate);
    setStayEndDateRaw(endDate < startDate ? startDate : endDate);
  }, []);

  const setTimeWindow = useCallback((nextStart: string, nextEnd: string, nextStep: number) => {
    setStartUtc(nextStart);
    setEndUtc(Date.parse(nextEnd) < Date.parse(nextStart) ? nextStart : nextEnd);
    setStepMinutes(nextStep);
    setTimeIndex(0);
  }, []);

  const applyPreset = useCallback(
    (presetId: (typeof RANGE_PRESETS)[number]["id"]) => {
      const p = RANGE_PRESETS.find((x) => x.id === presetId) ?? RANGE_PRESETS[0];
      const baseMs = Date.parse(startUtc);
      const start = Number.isFinite(baseMs) ? new Date(baseMs) : new Date(Date.UTC(2027, 2, 1));
      const end = new Date(start.getTime() + p.days * 86_400_000);
      setTimeWindow(toUtcIso(start), toUtcIso(end), p.stepMinutes);
    },
    [startUtc, setTimeWindow],
  );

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
    setHomeResetCount((c) => c + 1);
  }, []);

  /** Explicit "Home" button: clear the vehicle and stay dates too. */
  const resetToHome = useCallback(() => {
    setLaunchVehicle(null);
    setShowRiskOverlay3D(false);
    setVehicleModalOpen(false);
    setSurfaceMode(null);
    setLandingPending(false);
    setArrivalUtc(null);
    setStayStartDateRaw(DEFAULT_STAY_START_DATE);
    setStayEndDateRaw(DEFAULT_STAY_END_DATE);
    setLaunchUtc(DEFAULT_DEPARTURE_UTC);
    setStepMinutes(RANGE_PRESETS[0].stepMinutes);
    setTimeIndex(0);
    setHomeResetCount((c) => c + 1);
  }, [setLaunchVehicle]);

  const value = useMemo(
    () => ({
      advanced,
      setAdvanced,
      siteId,
      setSiteId,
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
      launchWindowIndex,
      setLaunchWindowIndex,
      stayStartDate,
      setStayStartDate,
      stayEndDate,
      setStayEndDate,
      setStayDates,
      launchUtc,
      setLaunchUtc,
      showRiskOverlay3D,
      setShowRiskOverlay3D,
      surfaceMode,
      setSurfaceMode,
      landingPending,
      setLandingPending,
      arrivalUtc,
      setArrivalUtc,
      timeIndex,
      setTimeIndex,
      startUtc,
      endUtc,
      stepMinutes,
      setTimeWindow,
      applyPreset,
      homeResetCount,
      resetToHome,
      resetView,
    }),
    [
      advanced,
      siteId,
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
      launchWindowIndex,
      stayStartDate,
      setStayStartDate,
      stayEndDate,
      setStayEndDate,
      setStayDates,
      launchUtc,
      showRiskOverlay3D,
      surfaceMode,
      landingPending,
      arrivalUtc,
      timeIndex,
      startUtc,
      endUtc,
      stepMinutes,
      setTimeWindow,
      applyPreset,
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
