/**
 * English edition of the launch vehicle database, used by <VehicleSelectorModal>.
 * Same figures as rocketsData.ts; only the text is translated.
 */
import { ROCKETS, type RocketSpec } from "./rocketsData";

type TextFields = Pick<
  RocketSpec,
  "name" | "role" | "diameterNote" | "massNote" | "stagesSummary" | "stages" | "leoLabel" | "lunarLabel" | "missionProfile" | "reusable" | "launchSite"
>;

const TEXT: Partial<Record<RocketSpec["id"], TextFields>> = {
  "mercury-redstone": {
    name: "Mercury-Redstone",
    role: "Suborbital launcher built for the first US crewed flights (Project Mercury).",
    stagesSummary: "1 stage · 1 × A-7",
    stages: [{ name: "Single stage", engines: "1 × Rocketdyne A-7", propellant: "Ethyl alcohol / LOX", thrustKN: 350 }],
    leoLabel: "Not orbital",
    lunarLabel: "—",
    missionProfile: "Parabolic hop above the atmosphere carrying the 1.8 t Mercury capsule. Not powerful enough to reach orbit.",
    reusable: "No",
    launchSite: { name: "LC-5 · Cape Canaveral", latDeg: 28.44, lonDeg: -80.573 },
  },
  "saturn-v": {
    name: "Saturn V",
    role: "Expendable super heavy-lift launcher built for the Apollo Moon missions and the Skylab space station.",
    stagesSummary: "3 stages · S-IC / S-II / S-IVB",
    stages: [
      { name: "S-IC", engines: "5 × F-1", propellant: "RP-1 / LOX", thrustKN: 33000 },
      { name: "S-II", engines: "5 × J-2", propellant: "LH2 / LOX" },
      { name: "S-IVB", engines: "1 × J-2", propellant: "LH2 / LOX", note: "Trans-lunar injection" },
    ],
    leoLabel: "140 t",
    lunarLabel: "43.5 t",
    missionProfile: "Apollo lunar missions (trans-lunar injection by the S-IVB) and the launch of Skylab.",
    reusable: "No",
    launchSite: { name: "LC-39A · Kennedy Space Center", latDeg: 28.608, lonDeg: -80.604 },
  },
  "sls-block-1": {
    name: "SLS · Space Launch System",
    role: "Expendable super heavy-lift rocket of the Artemis programme, carrying the Orion capsule and heavy cargo to the Moon.",
    diameterNote: "Core stage",
    massNote: "Block 1",
    stagesSummary: "Core stage + 2 SRB + ICPS",
    stages: [
      { name: "Core stage", engines: "4 × RS-25", propellant: "LH2 / LOX" },
      { name: "SRB × 2", engines: "2 five-segment boosters", propellant: "Solid propellant", note: ">75 % of lift-off thrust" },
      { name: "ICPS", engines: "1 × RL10", propellant: "LH2 / LOX" },
    ],
    leoLabel: "95 t",
    lunarLabel: ">27 t",
    missionProfile: "Artemis programme: launches the crewed Orion capsule and heavy cargo to the Moon and deep space.",
    reusable: "No",
    launchSite: { name: "LC-39B · Kennedy Space Center", latDeg: 28.627, lonDeg: -80.621 },
  },
  "falcon-9": {
    name: "Falcon 9",
    role: "Partially reusable medium-lift orbital launcher (satellites, Starlink, Crew Dragon).",
    stagesSummary: "2 stages · 9 × Merlin 1D + MVac",
    stages: [
      { name: "Stage 1", engines: "9 × Merlin 1D", propellant: "RP-1 / LOX", thrustKN: 7600, note: "Reusable · legs + grid fins" },
      { name: "Stage 2", engines: "1 × Merlin Vacuum", propellant: "RP-1 / LOX", note: "Expendable" },
    ],
    leoLabel: "22.8 t (expended) · 17.5 t (recovered)",
    lunarLabel: "—",
    missionProfile: "Commercial satellites, the Starlink constellation and astronaut transport with Crew Dragon.",
    reusable: "Partial",
    launchSite: { name: "LC-39A / SLC-40 · Florida", latDeg: 28.608, lonDeg: -80.604 },
  },
  starship: {
    name: "Starship",
    role: "Super heavy-lift launch system designed to be fully reusable in both stages, for orbit, the Moon and Mars.",
    massNote: "Stainless steel",
    stagesSummary: "Super Heavy (33 Raptor) + Ship (6 Raptor)",
    stages: [
      { name: "Super Heavy", engines: "33 × Raptor", propellant: "CH4 / LOX", thrustKN: 75000, note: "72 m · caught by the tower" },
      { name: "Ship", engines: "6 × Raptor (3 sea-level + 3 vacuum)", propellant: "CH4 / LOX", note: "52 m · ceramic heat shield" },
    ],
    leoLabel: ">100 t (fully reusable)",
    lunarLabel: "With orbital refuelling",
    missionProfile: "Large payloads to orbit and crewed missions to the Moon and Mars, using in-orbit refuelling.",
    reusable: "Full",
    launchSite: { name: "Starbase · Texas", latDeg: 25.997, lonDeg: -97.157 },
  },
};

export const ROCKETS_EN: RocketSpec[] = ROCKETS.map((r) => ({ ...r, ...TEXT[r.id] }));

export function rocketByIdEn(id: string | null | undefined): RocketSpec | undefined {
  return ROCKETS_EN.find((r) => r.id === id);
}

/** English number format: comma thousands, decimal point (2,610 · 43.5). */
export function fmtEn(value: number, decimals = 0, signed = false): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value < 0 ? "−" : signed && value > 0 ? "+" : "";
  const [int, frac] = Math.abs(value).toFixed(decimals).split(".");
  return sign + int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac ? "." + frac : "");
}

/** Text ranges in the shared data use thin-space grouping; convert them to English style. */
export function enRange(label: string): string {
  return label.replace(/(\d)\s(?=\d{3})/g, "$1,").replace(/ /g, ",");
}
