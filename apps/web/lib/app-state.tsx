"use client";
/**
 * App-wide state: Advanced Mode, site, spacecraft, timeline index, date window and the
 * configured launch vehicle. Page-local state stays in the page.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { isRocketId, type RocketId } from "@/data/rocketsData";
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
  /** Lift-off thrust, kN (stored by the South Pole selector). */
  thrustKN?: number;
  /** Maximum tolerable landing slope, degrees. */
  maxSlopeDeg?: number;
  /** True when the user-editable custom vehicle was chosen. */
  custom?: boolean;
  lunar?: LunarViability;
}

const LV_STORAGE_KEY = "lunar-planner.launchVehicle.v1";

interface AppState {
  advanced: boolean;
  setAdvanced(v: boolean): void;
  siteId: string;
  setSiteId(id: string): void;
  spacecraftId: string;
  setSpacecraftId(id: string): void;
  launchVehicle: LaunchVehicleConfig | null;
  setLaunchVehicle(v: LaunchVehicleConfig | null): void;
  timeIndex: number;
  setTimeIndex(i: number): void;
  startUtc: string;
  endUtc: string;
  stepMinutes: number;
  setTimeWindow(startUtc: string, endUtc: string, stepMinutes: number): void;
  applyPreset(presetId: (typeof RANGE_PRESETS)[number]["id"]): void;
}

const Ctx = createContext<AppState | null>(null);

function readStoredVehicle(): LaunchVehicleConfig | null {
  try {
    const raw = window.localStorage.getItem(LV_STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<LaunchVehicleConfig>;
    if (!isRocketId(v.id) || typeof v.massT !== "number" || !Number.isFinite(v.massT)) return null;
    const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
    return {
      id: v.id,
      massT: v.massT,
      thrustKN: num(v.thrustKN),
      maxSlopeDeg: num(v.maxSlopeDeg),
      custom: v.custom === true,
      lunar: v.lunar,
    };
  } catch {
    return null;
  }
}

const defaultPreset = RANGE_PRESETS[0]; // 1 month — matches dense mock fixtures better
function windowFromPreset(days: number, stepMinutes: number, anchor = new Date(Date.UTC(2027, 2, 1))) {
  const start = new Date(anchor);
  const end = new Date(anchor.getTime() + days * 86_400_000);
  return { startUtc: toUtcIso(start), endUtc: toUtcIso(end), stepMinutes };
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const initial = windowFromPreset(defaultPreset.days, defaultPreset.stepMinutes);
  const [advanced, setAdvanced] = useState(false);
  const [siteId, setSiteId] = useState("apollo-11");
  const [spacecraftId, setSpacecraftId] = useState("placeholder-lander");
  const [launchVehicle, setLaunchVehicleState] = useState<LaunchVehicleConfig | null>(null);

  // Read the saved vehicle after mount so server and client render the same HTML.
  useEffect(() => {
    setLaunchVehicleState(readStoredVehicle());
  }, []);

  const setLaunchVehicle = useCallback((v: LaunchVehicleConfig | null) => {
    setLaunchVehicleState(v);
    try {
      if (v) window.localStorage.setItem(LV_STORAGE_KEY, JSON.stringify(v));
      else window.localStorage.removeItem(LV_STORAGE_KEY);
    } catch {
      // Storage can be unavailable (private mode, blocked cookies); state still works.
    }
  }, []);

  const [timeIndex, setTimeIndex] = useState(0);
  const [startUtc, setStartUtc] = useState(initial.startUtc);
  const [endUtc, setEndUtc] = useState(initial.endUtc);
  const [stepMinutes, setStepMinutes] = useState(initial.stepMinutes);

  function setTimeWindow(nextStart: string, nextEnd: string, nextStep: number) {
    setStartUtc(nextStart);
    setEndUtc(nextEnd);
    setStepMinutes(nextStep);
    setTimeIndex(0);
  }

  function applyPreset(presetId: (typeof RANGE_PRESETS)[number]["id"]) {
    const p = RANGE_PRESETS.find((x) => x.id === presetId) ?? RANGE_PRESETS[0];
    const w = windowFromPreset(p.days, p.stepMinutes);
    setTimeWindow(w.startUtc, w.endUtc, w.stepMinutes);
  }

  const value = useMemo(
    () => ({
      advanced,
      setAdvanced,
      siteId,
      setSiteId,
      spacecraftId,
      setSpacecraftId,
      timeIndex,
      setTimeIndex,
      startUtc,
      endUtc,
      stepMinutes,
      setTimeWindow,
      applyPreset,
      launchVehicle,
      setLaunchVehicle,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [advanced, siteId, spacecraftId, timeIndex, startUtc, endUtc, stepMinutes, launchVehicle, setLaunchVehicle],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAppState() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAppState must be used inside <AppStateProvider>");
  return v;
}
