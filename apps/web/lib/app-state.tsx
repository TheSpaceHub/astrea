"use client";
/**
 * App-wide state every page may read: Advanced Mode, the selected site, the selected
 * spacecraft. Page-local state stays in the page. Do not add a state library without
 * telling the team.
 */
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

interface AppState {
  advanced: boolean;
  setAdvanced(v: boolean): void;
  siteId: string;
  setSiteId(id: string): void;
  spacecraftId: string;
  setSpacecraftId(id: string): void;
}
const Ctx = createContext<AppState | null>(null);

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [advanced, setAdvanced] = useState(false);
  const [siteId, setSiteId] = useState("apollo-11"); // matches mock ephemeris fixture for position checks

  const [spacecraftId, setSpacecraftId] = useState("placeholder-lander");
  const value = useMemo(
    () => ({ advanced, setAdvanced, siteId, setSiteId, spacecraftId, setSpacecraftId }),
    [advanced, siteId, spacecraftId],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export function useAppState() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAppState must be used inside <AppStateProvider>");
  return v;
}
