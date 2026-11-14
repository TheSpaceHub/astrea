"use client";
/**
 * App-wide state every page may read: Advanced Mode, the selected site, the selected
 * spacecraft, and the shared timeline index for the date slider.
 */
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

interface AppState {
  advanced: boolean;
  setAdvanced(v: boolean): void;
  siteId: string;
  setSiteId(id: string): void;
  spacecraftId: string;
  setSpacecraftId(id: string): void;
  /** Shared index into aligned ephemeris/bodies samples. */
  timeIndex: number;
  setTimeIndex(i: number): void;
}
const Ctx = createContext<AppState | null>(null);

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [advanced, setAdvanced] = useState(false);
  const [siteId, setSiteId] = useState("apollo-11"); // matches mock ephemeris fixture
  const [spacecraftId, setSpacecraftId] = useState("placeholder-lander");
  const [timeIndex, setTimeIndex] = useState(0);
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
    }),
    [advanced, siteId, spacecraftId, timeIndex],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export function useAppState() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAppState must be used inside <AppStateProvider>");
  return v;
}
