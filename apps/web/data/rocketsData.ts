/**
 * Launch vehicle database for the "NAVE" selector. Owner: W1 (UI) / W6 (content).
 *
 * Units: metres, tonnes (t), kilonewtons (kN). Figures are the ones the team agreed on;
 * they are rounded public values, good for comparison and a lift-off TWR estimate, not
 * for trajectory work.
 */

export type Agency = string;

/** Every vehicle the drawings know about (historic set + lunar architectures). */
export const ROCKET_IDS = [
  "mercury-redstone",
  "saturn-v",
  "sls-block-1",
  "falcon-9",
  "starship",
  "falcon-9-clps",
  "vulcan-vc6",
  "new-glenn",
  "starship-hls",
  "custom-vehicle",
] as const;
export type RocketId = (typeof ROCKET_IDS)[number];

export function isRocketId(v: unknown): v is RocketId {
  return typeof v === "string" && (ROCKET_IDS as readonly string[]).includes(v);
}

export interface StageSpec {
  /** Short stage name as engineers would label it on a console. */
  name: string;
  engines: string;
  propellant: string;
  /** Stage thrust at lift-off in kN, when the source gives it. */
  thrustKN?: number;
  note?: string;
}

export interface LaunchSite {
  name: string;
  latDeg: number;
  lonDeg: number;
}

export interface RocketSpec {
  id: RocketId;
  /** Console identifier shown in the telemetry bar. */
  code: string;
  name: string;
  agency: Agency;
  role: string;
  heightM: number;
  /** Shown instead of heightM when the source gives a range. */
  heightLabel?: string;
  diameterM: number;
  diameterNote?: string;
  /** Nominal lift-off mass, tonnes. Basis for the mass customiser. */
  massT: number;
  massNote?: string;
  /** Total lift-off thrust used for the TWR calculation, kN. */
  thrustKN: number;
  /** Shown instead of thrustKN when the source gives a range. */
  thrustLabel?: string;
  stageCount: number;
  stagesSummary: string;
  stages: StageSpec[];
  /** Payload to low Earth orbit, tonnes; null when the vehicle cannot reach orbit. */
  leoT: number | null;
  leoLabel: string;
  /** Payload towards the Moon, tonnes; null when not given. */
  lunarT: number | null;
  lunarLabel: string;
  missionProfile: string;
  reusable: string;
  crewed: boolean;
  launchSite: LaunchSite;
}

/** Standard gravity, m/s². */
export const G0 = 9.80665;

export const ROCKETS: RocketSpec[] = [
  {
    id: "mercury-redstone",
    code: "MRLV",
    name: "Mercury-Redstone",
    agency: "NASA",
    role: "Lanzador suborbital diseñado para los primeros vuelos tripulados de Estados Unidos (Proyecto Mercury).",
    heightM: 25.4,
    diameterM: 1.78,
    massT: 30,
    thrustKN: 350,
    stageCount: 1,
    stagesSummary: "1 etapa · 1 × A-7",
    stages: [
      {
        name: "Etapa única",
        engines: "1 × Rocketdyne A-7",
        propellant: "Alcohol etílico / LOX",
        thrustKN: 350,
      },
    ],
    leoT: null,
    leoLabel: "No orbital",
    lunarT: null,
    lunarLabel: "—",
    missionProfile:
      "Salto parabólico fuera de la atmósfera con la cápsula Mercury de 1,8 t. Sin potencia para alcanzar órbita.",
    reusable: "No",
    crewed: true,
    launchSite: { name: "LC-5 · Cabo Cañaveral", latDeg: 28.44, lonDeg: -80.573 },
  },
  {
    id: "saturn-v",
    code: "SAT-V",
    name: "Saturno V",
    agency: "NASA",
    role: "Lanzador superpesado desechable creado para las misiones lunares Apolo y la estación espacial Skylab.",
    heightM: 110.6,
    diameterM: 10,
    massT: 2950,
    thrustKN: 33000,
    stageCount: 3,
    stagesSummary: "3 etapas · S-IC / S-II / S-IVB",
    stages: [
      { name: "S-IC", engines: "5 × F-1", propellant: "RP-1 / LOX", thrustKN: 33000 },
      { name: "S-II", engines: "5 × J-2", propellant: "LH2 / LOX" },
      { name: "S-IVB", engines: "1 × J-2", propellant: "LH2 / LOX", note: "Inyección translunar" },
    ],
    leoT: 140,
    leoLabel: "140 t",
    lunarT: 43.5,
    lunarLabel: "43,5 t",
    missionProfile: "Misiones lunares Apolo (inyección translunar con la S-IVB) y lanzamiento de la estación Skylab.",
    reusable: "No",
    crewed: true,
    launchSite: { name: "LC-39A · Centro Espacial Kennedy", latDeg: 28.608, lonDeg: -80.604 },
  },
  {
    id: "sls-block-1",
    code: "SLS-B1",
    name: "SLS · Space Launch System",
    agency: "NASA",
    role: "Cohete superpesado desechable del programa Artemis para enviar la cápsula Orion y carga pesada a la Luna.",
    heightM: 98,
    diameterM: 8.4,
    diameterNote: "Etapa central",
    massT: 2610,
    massNote: "Block 1",
    thrustKN: 39000,
    stageCount: 2,
    stagesSummary: "Etapa central + 2 SRB + ICPS",
    stages: [
      { name: "Etapa central", engines: "4 × RS-25", propellant: "LH2 / LOX" },
      {
        name: "SRB × 2",
        engines: "2 propulsores de 5 segmentos",
        propellant: "Combustible sólido",
        note: ">75 % del empuje inicial",
      },
      { name: "ICPS", engines: "1 × RL10", propellant: "LH2 / LOX" },
    ],
    leoT: 95,
    leoLabel: "95 t",
    lunarT: 27,
    lunarLabel: ">27 t",
    missionProfile: "Programa Artemis: lanzamiento de la cápsula tripulada Orion y carga pesada hacia la Luna y el espacio profundo.",
    reusable: "No",
    crewed: true,
    launchSite: { name: "LC-39B · Centro Espacial Kennedy", latDeg: 28.627, lonDeg: -80.621 },
  },
  {
    id: "falcon-9",
    code: "F9-B5",
    name: "Falcon 9",
    agency: "SPACEX",
    role: "Lanzador orbital de carga media parcialmente reutilizable (satélites, Starlink, Crew Dragon).",
    heightM: 70,
    diameterM: 3.7,
    massT: 549,
    thrustKN: 7600,
    stageCount: 2,
    stagesSummary: "2 etapas · 9 × Merlin 1D + MVac",
    stages: [
      {
        name: "1ª etapa",
        engines: "9 × Merlin 1D",
        propellant: "RP-1 / LOX",
        thrustKN: 7600,
        note: "Reutilizable · patas + aletas de rejilla",
      },
      { name: "2ª etapa", engines: "1 × Merlin Vacuum", propellant: "RP-1 / LOX", note: "Desechable" },
    ],
    leoT: 22.8,
    leoLabel: "22,8 t (desech.) · 17,5 t (recup.)",
    lunarT: null,
    lunarLabel: "—",
    missionProfile: "Satélites comerciales, constelación Starlink y transporte de astronautas con Crew Dragon.",
    reusable: "Parcial",
    crewed: true,
    launchSite: { name: "LC-39A / SLC-40 · Florida", latDeg: 28.608, lonDeg: -80.604 },
  },
  {
    id: "starship",
    code: "SS-SH",
    name: "Starship",
    agency: "SPACEX",
    role: "Sistema de lanzamiento superpesado 100 % reutilizable en ambas etapas para órbita, Luna y Marte.",
    heightM: 123,
    heightLabel: "121–124",
    diameterM: 9,
    massT: 5000,
    massNote: "Acero inoxidable",
    thrustKN: 75000,
    thrustLabel: "70 000–80 000",
    stageCount: 2,
    stagesSummary: "Super Heavy (33 Raptor) + Ship (6 Raptor)",
    stages: [
      {
        name: "Super Heavy",
        engines: "33 × Raptor",
        propellant: "CH4 / LOX",
        thrustKN: 75000,
        note: "72 m · captura en torre",
      },
      {
        name: "Ship",
        engines: "6 × Raptor (3 atm + 3 vac)",
        propellant: "CH4 / LOX",
        note: "52 m · escudo térmico cerámico",
      },
    ],
    leoT: 100,
    leoLabel: ">100 t (reutilizable)",
    lunarT: null,
    lunarLabel: "Con reabastecimiento orbital",
    missionProfile: "Grandes cargas en órbita y misiones tripuladas a la Luna y Marte con reabastecimiento en órbita.",
    reusable: "Total",
    crewed: true,
    launchSite: { name: "Starbase · Texas", latDeg: 25.997, lonDeg: -97.157 },
  },
];

export function rocketById(id: string | null | undefined): RocketSpec | undefined {
  return ROCKETS.find((r) => r.id === id);
}

/** Lift-off thrust-to-weight ratio for a given mass in tonnes. */
export function liftoffTWR(thrustKN: number, massT: number): number {
  if (massT <= 0) return 0;
  return (thrustKN * 1000) / (massT * 1000 * G0);
}

/** Net vertical acceleration at lift-off, m/s² (negative means it stays on the pad). */
export function liftoffAccel(thrustKN: number, massT: number): number {
  if (massT <= 0) return 0;
  return (thrustKN * 1000) / (massT * 1000) - G0;
}

/** Limits for the mass customiser, as fractions of the nominal mass. */
export const MASS_RANGE = { min: 0.6, max: 1.4 } as const;

export function massStep(nominalT: number): number {
  if (nominalT < 100) return 0.1;
  if (nominalT < 1000) return 0.5;
  return 1;
}

/**
 * Engineering number format: SI thin-space thousands grouping and decimal comma,
 * e.g. 2610 -> "2 610", 43.5 -> "43,5".
 */
export function fmt(value: number, decimals = 0, signed = false): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value < 0 ? "−" : signed && value > 0 ? "+" : "";
  const [int, frac] = Math.abs(value).toFixed(decimals).split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return sign + grouped + (frac ? "," + frac : "");
}
