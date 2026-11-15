/**
 * Launch vehicle ids, the RocketSpec shape and the lift-off TWR helper. Owner: W1 (UI) / W6 (content).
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

/** Lift-off thrust-to-weight ratio for a given mass in tonnes. */
export function liftoffTWR(thrustKN: number, massT: number): number {
  if (massT <= 0) return 0;
  return (thrustKN * 1000) / (massT * 1000 * G0);
}
