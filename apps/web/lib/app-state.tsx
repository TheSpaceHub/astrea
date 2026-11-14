"use client";
/**
 * App-wide state: Advanced Mode, site, spacecraft, timeline index, and date window.
 */
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { RANGE_PRESETS, toUtcIso } from "./time-range";

interface AppState {
  advanced: boolean;
  setAdvanced(v: boolean): void;
  siteId: string;
  setSiteId(id: string): void;
  spacecraftId: string;
  setSpacecraftId(id: string): void;
  timeIndex: number;
  setTimeIndex(i: number): void;
  startUtc: string;
  endUtc: string;
  stepMinutes: number;
  setTimeWindow(startUtc: string, endUtc: string, stepMinutes: number): void;
  applyPreset(presetId: (typeof RANGE_PRESETS)[number]["id"]): void;
  /** Set by Plan a launch when the flight animation lands; /explore plays the touchdown. */
  landingPending: boolean;
  setLandingPending(v: boolean): void;
  /** Arrival time of the last computed trajectory (TrajectoryResponse.arrivalUtc). */
  arrivalUtc: string | null;
  setArrivalUtc(utc: string | null): void;
}

const Ctx = createContext<AppState | null>(null);

const defaultPreset = RANGE_PRESETS[0]; // 1 month — matches dense mock fixtures better
function windowFromPreset(days: number, stepMinutes: number, anchor = new Date(Date.UTC(2027, 2, 1))) {
  const start = new Date(anchor);
  const end = new Date(anchor.getTime() + days * 86_400_000);
  return { startUtc: toUtcIso(start), endUtc: toUtcIso(end), stepMinutes };
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const initial = windowFromPreset(defaultPreset.days, defaultPreset.stepMinutes);
  const [advanced, setAdvanced] = useState(false);
  const [siteId, setSiteId] = useState("apollo-17");
  const [spacecraftId, setSpacecraftId] = useState("placeholder-lander");
  const [timeIndex, setTimeIndex] = useState(0);
  const [startUtc, setStartUtc] = useState(initial.startUtc);
  const [endUtc, setEndUtc] = useState(initial.endUtc);
  const [stepMinutes, setStepMinutes] = useState(initial.stepMinutes);
  const [landingPending, setLandingPending] = useState(false);
  const [arrivalUtc, setArrivalUtc] = useState<string | null>(null);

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
      landingPending,
      setLandingPending,
      arrivalUtc,
      setArrivalUtc,
    }),
    [advanced, siteId, spacecraftId, timeIndex, startUtc, endUtc, stepMinutes, landingPending, arrivalUtc],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAppState() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAppState must be used inside <AppStateProvider>");
  return v;
}
