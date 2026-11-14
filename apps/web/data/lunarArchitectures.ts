/**
 * Lunar mission architectures (launcher + lander) for the lunar South Pole. Owner: W1 / W6.
 * Used by <VehicleSelectorModal>. Units: metres, tonnes (t), kilonewtons (kN), degrees.
 *
 * Figures are the ones the team agreed on: rounded public values, good for comparing
 * architectures and for a lift-off TWR / payload-margin estimate, not for mission design.
 */
import type { RocketSpec } from "./rocketsData";

export interface Range {
  min: number;
  max: number;
}

export interface LunarArchitecture extends RocketSpec {
  /** Agency / manufacturer as shown in the identification bar. */
  agencyLabel: string;
  /** Payload sent on trans-lunar injection, tonnes (null when not given). */
  tliT: Range | null;
  tliLabel: string;
  /** Payload delivered to the lunar surface, tonnes (null when it depends on another vehicle). */
  surfaceT: Range | null;
  surfaceLabel: string;
  /**
   * Lunar payload used as the basis for the margin estimate, tonnes: TLI capacity where
   * given, otherwise surface capacity. Mid-point of the published range.
   */
  lunarBasisT: number;
  lunarBasisLabel: "TLI" | "Surface";
  /** Maximum tolerable landing slope at the South Pole, degrees (null = set by the HLS lander). */
  maxSlopeDeg: Range | null;
  slopeLabel: string;
  transferLabel: string;
  trajectoryProfile: string;
  /** Lander or spacecraft carried by the architecture. */
  lander: string;
  crew: number;
}

const mid = (r: Range) => (r.min + r.max) / 2;

const tli = {
  f9: { min: 3.5, max: 4 },
  vc6: { min: 11.5, max: 12 },
  ng: { min: 13, max: 20 },
};

export const ARCHITECTURES: LunarArchitecture[] = [
  {
    id: "falcon-9-clps",
    code: "F9-CLPS",
    name: "Falcon 9 + CLPS robotic lander",
    agency: "SPACEX",
    agencyLabel: "SPACEX / NASA",
    role: "Launches light commercial robotic landers (e.g. Nova-C, Blue Ghost) to the South Pole on low-energy trajectories.",
    heightM: 70,
    diameterM: 3.7,
    massT: 549,
    thrustKN: 7600,
    stageCount: 2,
    stagesSummary: "2 stages + light lander",
    stages: [
      { name: "Stage 1", engines: "9 × Merlin 1D", propellant: "RP-1 / LOX", thrustKN: 7600, note: "Reusable · landing legs + grid fins" },
      { name: "Stage 2", engines: "1 × Merlin Vacuum", propellant: "RP-1 / LOX" },
      { name: "Lander", engines: "Light CLPS lander", propellant: "—", note: "e.g. Nova-C, Blue Ghost" },
    ],
    leoT: null,
    leoLabel: "—",
    lunarT: mid(tli.f9),
    lunarLabel: "~3.5–4 t",
    missionProfile: "Slow low-energy transfer of 2–4 months.",
    reusable: "Partial",
    crewed: false,
    launchSite: { name: "LC-39A / SLC-40 · Florida", latDeg: 28.608, lonDeg: -80.604 },
    tliT: tli.f9,
    tliLabel: "~3.5–4 t",
    surfaceT: { min: 0.1, max: 0.15 },
    surfaceLabel: "100–150 kg",
    lunarBasisT: mid(tli.f9),
    lunarBasisLabel: "TLI",
    maxSlopeDeg: { min: 10, max: 10 },
    slopeLabel: "< 10°",
    transferLabel: "2–4 months (low energy)",
    trajectoryProfile: "Low-energy trajectory. Needs very flat polar landing zones.",
    lander: "Light CLPS lander",
    crew: 0,
  },
  {
    id: "vulcan-vc6",
    code: "VC6-HVY",
    name: "Vulcan Centaur VC6 + heavy lander",
    agency: "ULA",
    agencyLabel: "ULA / NASA",
    role: "Heavy orbital launcher for medium robotic landers and polar exploration rovers (e.g. Peregrine, Griffin / VIPER).",
    heightM: 61.6,
    diameterM: 5.4,
    massT: 546,
    thrustKN: 16900,
    stageCount: 2,
    stagesSummary: "Core + 6 GEM 63XL + Centaur V",
    stages: [
      { name: "Core stage", engines: "2 × BE-4", propellant: "CH4 / LOX", thrustKN: 16900, note: "Total lift-off thrust with boosters" },
      { name: "Boosters × 6", engines: "6 × GEM 63XL", propellant: "Solid propellant" },
      { name: "Centaur V", engines: "2 × RL10C", propellant: "LH2 / LOX" },
      { name: "Lander", engines: "Medium robotic lander", propellant: "—", note: "e.g. Peregrine, Griffin / VIPER" },
    ],
    leoT: null,
    leoLabel: "—",
    lunarT: mid(tli.vc6),
    lunarLabel: "~11.5–12 t",
    missionProfile: "Direct transfer in 4–6 days.",
    reusable: "No",
    crewed: false,
    launchSite: { name: "SLC-41 · Cape Canaveral", latDeg: 28.583, lonDeg: -80.583 },
    tliT: tli.vc6,
    tliLabel: "~11.5–12 t",
    surfaceT: { min: 0.5, max: 1 },
    surfaceLabel: "500–1,000 kg",
    lunarBasisT: mid(tli.vc6),
    lunarBasisLabel: "TLI",
    maxSlopeDeg: { min: 12, max: 15 },
    slopeLabel: "12°–15°",
    transferLabel: "4–6 days (direct)",
    trajectoryProfile: "Direct transfer. High landing stability.",
    lander: "Medium robotic lander",
    crew: 0,
  },
  {
    id: "new-glenn",
    code: "NG-BM2",
    name: "New Glenn + Blue Moon lander",
    agency: "BLUE ORIGIN",
    agencyLabel: "BLUE ORIGIN",
    role: "Reusable heavy system with a high-precision cryogenic lander (Blue Moon MK1/MK2) for Artemis cargo and crew.",
    heightM: 98,
    diameterM: 7,
    massT: 1400,
    thrustKN: 17100,
    stageCount: 2,
    stagesSummary: "2 stages + Blue Moon lander",
    stages: [
      { name: "Stage 1", engines: "7 × BE-4", propellant: "CH4 / LOX", thrustKN: 17100, note: "Reusable" },
      { name: "Stage 2", engines: "2 × BE-3U", propellant: "LH2 / LOX" },
      { name: "Blue Moon", engines: "1 × BE-7", propellant: "LH2 / LOX", note: "Isp 450 s" },
    ],
    leoT: null,
    leoLabel: "—",
    lunarT: mid(tli.ng),
    lunarLabel: "~13–20 t",
    missionProfile: "Suited to rough terrain.",
    reusable: "Partial",
    crewed: true,
    launchSite: { name: "LC-36 · Cape Canaveral", latDeg: 28.471, lonDeg: -80.538 },
    tliT: tli.ng,
    tliLabel: "~13–20 t (with cislunar tug)",
    surfaceT: { min: 3, max: 20 },
    surfaceLabel: "3–20 t",
    lunarBasisT: mid(tli.ng),
    lunarBasisLabel: "TLI",
    maxSlopeDeg: { min: 12, max: 12 },
    slopeLabel: "up to 12°",
    transferLabel: "—",
    trajectoryProfile: "Low centre of gravity (16 m lander height) allows landing on crater rims.",
    lander: "Blue Moon MK1 / MK2",
    crew: 0,
  },
  {
    id: "sls-block-1",
    code: "SLS-B1",
    name: "SLS Block 1 + Orion + HLS",
    agency: "NASA",
    agencyLabel: "NASA",
    role: "Super heavy-lift rocket sending the crewed Orion capsule to polar lunar orbit (NRHO), where the crew transfers to a docked lander (HLS) to descend to the South Pole.",
    heightM: 98,
    diameterM: 8.4,
    diameterNote: "Core stage",
    massT: 2610,
    thrustKN: 39000,
    stageCount: 2,
    stagesSummary: "Core stage + 2 SRB + ICPS",
    stages: [
      { name: "Core stage", engines: "4 × RS-25", propellant: "LH2 / LOX" },
      { name: "SRB × 2", engines: "2 five-segment boosters", propellant: "Solid propellant", thrustKN: 39000, note: "Total lift-off thrust" },
      { name: "ICPS", engines: "1 × RL10", propellant: "LH2 / LOX" },
      { name: "Orion + HLS", engines: "Docked lander in lunar orbit", propellant: "—", note: "4 astronauts" },
    ],
    leoT: 95,
    leoLabel: "95 t",
    lunarT: 27,
    lunarLabel: ">27 t",
    missionProfile: "Fast direct access (3–4 days) to polar lunar orbit with crew.",
    reusable: "No",
    crewed: true,
    launchSite: { name: "LC-39B · Kennedy Space Center", latDeg: 28.627, lonDeg: -80.621 },
    tliT: { min: 27, max: 27 },
    tliLabel: ">27 t",
    surfaceT: null,
    surfaceLabel: "Set by the docked HLS",
    lunarBasisT: 27,
    lunarBasisLabel: "TLI",
    maxSlopeDeg: null,
    slopeLabel: "Set by the docked HLS",
    transferLabel: "3–4 days (to NRHO)",
    trajectoryProfile: "Direct transfer to polar lunar orbit (NRHO); descent with the docked HLS.",
    lander: "Orion + docked HLS",
    crew: 4,
  },
  {
    id: "starship-hls",
    code: "SS-HLS",
    name: "Starship HLS · integrated system",
    agency: "SPACEX",
    agencyLabel: "SPACEX",
    role: "Super heavy-lift system, fully reusable at launch; the lunar upper-stage variant (Starship HLS) refuels in Earth orbit and lands directly at the lunar South Pole.",
    heightM: 123,
    heightLabel: "121–124",
    diameterM: 9,
    massT: 5000,
    massNote: "Stainless steel",
    thrustKN: 74400,
    stageCount: 2,
    stagesSummary: "Super Heavy (33 Raptor) + Ship HLS (6 Raptor)",
    stages: [
      { name: "Super Heavy", engines: "33 × Raptor", propellant: "CH4 / LOX", thrustKN: 74400, note: "72 m" },
      { name: "Ship HLS", engines: "6 × Raptor + landing thrusters", propellant: "CH4 / LOX", note: "52 m · lunar landing variant" },
    ],
    leoT: 100,
    leoLabel: ">100 t",
    lunarT: 100,
    lunarLabel: ">100 t on the surface",
    missionProfile: "Highest payload and delta-v; requires orbital refuelling.",
    reusable: "Full",
    crewed: true,
    launchSite: { name: "Starbase · Texas", latDeg: 25.997, lonDeg: -97.157 },
    tliT: null,
    tliLabel: "—",
    surfaceT: { min: 100, max: 100 },
    surfaceLabel: ">100 t (with orbital refuelling)",
    lunarBasisT: 100,
    lunarBasisLabel: "Surface",
    maxSlopeDeg: { min: 6, max: 8 },
    slopeLabel: "< 6°–8°",
    transferLabel: "After orbital refuelling",
    trajectoryProfile: "Its great height requires very level polar plateaus.",
    lander: "Starship HLS",
    crew: 0,
  },
];

export function architectureById(id: string | null | undefined): LunarArchitecture | undefined {
  return ARCHITECTURES.find((a) => a.id === id);
}

/** Result of the lunar payload-margin estimate for a given lift-off mass. */
export interface LunarMargin {
  /** Lunar payload still available, tonnes (basis minus the added mass). */
  marginT: number;
  /** marginT as a fraction of the basis, 0..1 (negative when exceeded). */
  fraction: number;
  /** Surface payload scaled by the remaining fraction, tonnes (null when not given). */
  surfaceT: number | null;
  status: "ample" | "reduced" | "exhausted";
}

/**
 * Simple, conservative estimate: any mass added above nominal is assumed to be carried
 * all the way to TLI (or to the surface for Starship), so it comes straight out of the
 * lunar payload. A lighter stack is assumed not to raise capacity (no credit for
 * off-loading propellant).
 */
export function lunarMargin(a: LunarArchitecture, massT: number): LunarMargin {
  const added = Math.max(0, massT - a.massT);
  const marginT = a.lunarBasisT - added;
  const fraction = marginT / a.lunarBasisT;
  const surfaceMid = a.surfaceT ? (a.surfaceT.min + a.surfaceT.max) / 2 : null;
  const surfaceT = surfaceMid === null ? null : Math.max(0, surfaceMid * Math.min(1, fraction));
  const status = fraction <= 0 ? "exhausted" : fraction < 0.5 ? "reduced" : "ample";
  return { marginT, fraction, surfaceT, status };
}
