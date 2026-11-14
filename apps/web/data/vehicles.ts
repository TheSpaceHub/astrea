/**
 * Vehicles for the lunar South Pole selector: five reference vehicles (read-only) and one
 * user-editable custom vehicle. Owner: W1 / W6. Units: metres, tonnes (t), kN, degrees.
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

export const VEHICLES: Vehicle[] = [
  {
    id: "falcon-9-clps",
    name: "Falcon 9",
    agency: "SPACEX / NASA",
    heightM: 70,
    diameterM: 3.7,
    massT: 549,
    thrustKN: 7600,
    slope: { min: 10, max: 10 },
    slopeLabel: "< 10°",
    transfer: "Low-energy trajectory (2–4 months)",
    profile: "Requires very flat polar plains due to tight landing fuel margins.",
    editable: false,
  },
  {
    id: "vulcan-vc6",
    name: "Vulcan Centaur VC6",
    agency: "ULA / NASA",
    heightM: 61.6,
    diameterM: 5.4,
    massT: 546,
    thrustKN: 16900,
    slope: { min: 12, max: 15 },
    slopeLabel: "12°–15°",
    transfer: "Direct transfer (4–6 days)",
    profile: "High landing stability suitable for polar rovers and medium terrain.",
    editable: false,
  },
  {
    id: "new-glenn",
    name: "New Glenn",
    agency: "BLUE ORIGIN",
    heightM: 98,
    diameterM: 7,
    massT: 1400,
    thrustKN: 17100,
    slope: { min: 12, max: 12 },
    slopeLabel: "< 12°",
    transfer: "Direct + cislunar transporter (4–7 days)",
    profile: "Low centre of gravity lander optimal for crater rims.",
    editable: false,
  },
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
  {
    id: "starship-hls",
    name: "Starship HLS",
    agency: "SPACEX",
    heightM: 123,
    heightLabel: "121–124",
    diameterM: 9,
    massT: 5000,
    thrustKN: 74400,
    slope: { min: 6, max: 8 },
    slopeLabel: "< 6°–8°",
    transfer: "After orbital refuelling (3–4 days)",
    profile: "Its great height requires very level polar plateaus.",
    editable: false,
  },
  {
    id: "custom-vehicle",
    name: "Custom Vehicle",
    agency: "CUSTOM",
    heightM: 75,
    diameterM: 5.5,
    massT: 800,
    thrustKN: 14000,
    slope: { min: 10, max: 10 },
    slopeLabel: "10°",
    transfer: "User defined",
    profile: "Editable vehicle: set lift-off mass, thrust and maximum landing slope.",
    editable: true,
  },
];

/** Limits for the custom vehicle controls. */
export const CUSTOM_LIMITS = {
  massT: { min: 100, max: 3000, step: 10 },
  thrustKN: { min: 2000, max: 50000, step: 100 },
  slopeDeg: { min: 2, max: 20, step: 0.5 },
} as const;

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
