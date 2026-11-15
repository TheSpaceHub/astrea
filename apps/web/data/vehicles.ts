/**
 * Vehicle for the lunar South Pole selector: SLS Block 1 only (read-only). The editable
 * part of the mission is the landing (lib/mission.ts). Owner: W1 / W6. Units: metres, tonnes (t), kN, degrees.
 */
import { G0, type RocketId } from "./rocketsData";

export interface SlopeRange {
  min: number;
  max: number;
}

export interface Vehicle {
  id: RocketId;
  name: string;
  agency: string;
  heightM: number;
  /** Shown instead of heightM when the source gives a range. */
  heightLabel?: string;
  diameterM: number;
  massT: number;
  thrustKN: number;
  /** Maximum tolerable landing slope, degrees. */
  slope: SlopeRange;
  slopeLabel: string;
  slopeNote?: string;
  transfer: string;
  profile: string;
  /** Only the custom vehicle can be edited. */
  editable: boolean;
}

/**
 * The mission flies SLS Block 1 only (team decision). The other reference vehicles were
 * removed from the selector; their drawings stay in rocketsData / RocketIllustrations.
 */
export const VEHICLES: Vehicle[] = [
  {
    id: "sls-block-1",
    name: "SLS Block 1",
    agency: "NASA",
    heightM: 98,
    diameterM: 8.4,
    massT: 2610,
    thrustKN: 39000,
    slope: { min: 10, max: 12 },
    slopeLabel: "10°–12°",
    slopeNote: "via docked HLS",
    transfer: "Direct to polar NRHO (3–4 days)",
    profile: "Delivers crew capsule to lunar orbit; dedicated HLS executes descent.",
    editable: false,
  },
];

export function vehicleById(id: string | null | undefined): Vehicle | undefined {
  return VEHICLES.find((v) => v.id === id);
}

/** Lift-off thrust-to-weight ratio. */
export function twr(thrustKN: number, massT: number): number {
  return massT > 0 ? thrustKN / (massT * G0) : 0;
}

/** English number format: comma thousands, decimal point. */
export function fmt(value: number, decimals = 0): string {
  if (!Number.isFinite(value)) return "—";
  const [int, frac] = Math.abs(value).toFixed(decimals).split(".");
  return (value < 0 ? "−" : "") + int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac ? "." + frac : "");
}
