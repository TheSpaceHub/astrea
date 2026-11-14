/**
 * THE CONTRACT. Every payload that crosses a module boundary is defined here.
 * Python mirror: services/api/app/models.py. Both are checked against fixtures/*.json.
 * Changing this file = changing the contract: see CONTRIBUTING.md, rule 2.
 */
import { z } from "zod";

export const Utc = z.string().datetime(); // ISO 8601, always UTC, always ending in Z
const Vec3 = z.tuple([z.number(), z.number(), z.number()]);
export const LatLon = z.object({
  latDeg: z.number().min(-90).max(90),
  lonDeg: z.number().min(-180).max(180), // east-positive
});

/* ---------- catalog (packages/catalog) ---------- */
export const Site = LatLon.extend({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  category: z.enum(["apollo", "clps", "commercial", "international", "artemis_candidate", "custom"]),
  mission: z.string().optional(),
  year: z.number().int().optional(),
  verified: z.boolean(), // false = coordinates typed from memory, check before the demo
});
export const Spacecraft = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  dryMassKg: z.number().positive(),
  propellantMassKg: z.number().positive(),
  ispS: z.number().positive(),
  maxThrustN: z.number().positive().optional(),
  notes: z.string().optional(),
  verified: z.boolean(),
  /** Hours the lander survives without sunlight (battery + margins). */
  batteryAutonomyHours: z.number().positive().optional(),
  /** Max continuous hours without Earth line-of-sight. Default mission rule: 6 h. */
  maxCommsOutageHours: z.number().positive().optional(),
  /** Steepest local slope the lander can touch down on (degrees). */
  maxLandingSlopeDeg: z.number().positive().optional(),
  /** Tallest surface hazard / roughness amplitude the landing gear tolerates (metres). */
  maxRoughnessM: z.number().nonnegative().optional(),
  /** Landing position 3σ-style accuracy radius (metres); slope/roughness checked in this disk. */
  landingAccuracyM: z.number().positive().optional(),
  /** UI default for how long the crew/asset stays on the surface after t0. */
  defaultSurfaceStayHours: z.number().positive().optional(),
});

/* ---------- POST /risk : landing viability at a site / instant ---------- */
export const RiskGateId = z.enum(["slope", "roughness", "power", "comms"]);
export const RiskFactorResult = z.object({
  score: z.number().min(0).max(100),
  gateFailed: z.boolean(),
  worst: z.number(),
  limit: z.number(),
});
export const RiskOverrides = z
  .object({
    batteryAutonomyHours: z.number().positive().optional(),
    maxCommsOutageHours: z.number().positive().optional(),
    maxLandingSlopeDeg: z.number().positive().optional(),
    maxRoughnessM: z.number().nonnegative().optional(),
    landingAccuracyM: z.number().positive().optional(),
  })
  .optional();
export const RiskEvaluateRequest = z.object({
  site: LatLon,
  /** Landing epoch t0 (UTC). Travel time from Earth is computed elsewhere. */
  landingUtc: Utc,
  surfaceStayHours: z.number().positive(),
  spacecraftId: z.string(),
  overrides: RiskOverrides,
});
export const RiskEvaluateResponse = z.object({
  /** 0 = unsuitable (gate fail), 100 = best margins. */
  viability: z.number().min(0).max(100),
  /** 100 - viability (convenient for red=bad palettes). */
  risk: z.number().min(0).max(100),
  suitable: z.boolean(),
  failedGates: z.array(RiskGateId),
  factors: z.object({
    slope: RiskFactorResult,
    roughness: RiskFactorResult,
    power: RiskFactorResult,
    comms: RiskFactorResult,
  }),
  weights: z.object({
    slope: z.number(),
    roughness: z.number(),
    power: z.number(),
    comms: z.number(),
  }),
  diskRadiusM: z.number().nonnegative(),
  /** true while DEM / illumination / Earth-vis series are still stubs. */
  placeholder: z.boolean(),
  notes: z.string().optional(),
});

/**
 * POST /risk/map — full south-polar viability raster for the chosen craft + mission window.
 * Real impl fills DEM/ephemeris; until then `placeholder: true` and synthetic fields.
 * Provide at least one of: `url`, `pngBase64`, `values` (row-major, length width*height).
 */
export const RiskMapRequest = z.object({
  landingUtc: Utc,
  surfaceStayHours: z.number().positive(),
  spacecraftId: z.string(),
  overrides: RiskOverrides,
  /** Optional coarser grid for previews (metres). Default ~ pipeline placeholder. */
  resolutionM: z.number().positive().optional(),
});
export const RiskMapResponse = z.object({
  projection: z.literal("SOUTH_POLAR_STEREO"),
  extentM: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  resolutionM: z.number().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  valueMin: z.number(),
  valueMax: z.number(),
  units: z.string(),
  /** Published static/object-store path relative to layers base, if any. */
  url: z.string().optional(),
  /** Inline PNG (no alpha); preferred for ephemeral parametric maps. */
  pngBase64: z.string().optional(),
  /** Row-major viability samples; use -1 for outside the polar disk / nodata. */
  values: z.array(z.number()).optional(),
  placeholder: z.boolean(),
  notes: z.string().optional(),
});

/* ---------- POST /ephemeris : Sun and Earth as seen from a site ---------- */
export const EphemerisRequest = z.object({
  site: LatLon,
  heightM: z.number().default(0), // antenna / panel height above the surface
  startUtc: Utc,
  endUtc: Utc,
  stepMinutes: z.number().positive(),
  useTerrain: z.boolean().default(true), // false = smooth-sphere horizon (0 deg)
});
export const BodyAngles = z.object({
  azDeg: z.number(), // clockwise from local north through east, 0..360
  elDeg: z.number(), // above the ideal horizontal plane, -90..90
  rangeKm: z.number(),
  visible: z.boolean(), // upper limb above terrain skyline (or 0° if no terrain)
});
export const EphemerisSample = z.object({ utc: Utc, sun: BodyAngles, earth: BodyAngles });
export const EphemerisResponse = z.object({
  site: LatLon,
  samples: z.array(EphemerisSample),
  /** Terrain skyline, same length arrays; null when useTerrain = false or no DEM coverage. */
  horizon: z.object({ azDeg: z.array(z.number()), elDeg: z.array(z.number()) }).nullable(),
  summary: z.object({
    sunlitFraction: z.number().min(0).max(1),
    earthVisibleFraction: z.number().min(0).max(1),
    nextSunsetUtc: Utc.nullable(), // null = no sunset inside the window
    nextEarthsetUtc: Utc.nullable(),
  }),
});

/* ---------- POST /bodies : Moon and Sun around Earth, for the space scene ---------- */
export const BodiesRequest = z.object({ utc: z.array(Utc).min(1) });
export const BodiesResponse = z.object({
  frame: z.literal("ECI_J2000"),
  samples: z.array(
    z.object({
      utc: Utc,
      moonPosKm: Vec3,
      sunPosKm: Vec3,
      /** Rotation MOON_ME -> J2000 as [x, y, z, w]. */
      moonQuat: z.tuple([z.number(), z.number(), z.number(), z.number()]),
    }),
  ),
});

/* ---------- POST /trajectory : Earth launch site -> lunar landing site ---------- */
export const TrajectoryRequest = z.object({
  launch: LatLon, // on Earth, geodetic
  landing: LatLon, // on the Moon, selenographic
  departureUtc: Utc,
  spacecraftId: z.string(),
  overrides: z
    .object({
      dryMassKg: z.number().positive().optional(),
      propellantMassKg: z.number().positive().optional(),
      payloadMassKg: z.number().nonnegative().optional(),
    })
    .optional(),
});
export const TrajectoryResponse = z.object({
  frame: z.literal("ECI_J2000"),
  departureUtc: Utc,
  arrivalUtc: Utc,
  points: z.array(z.object({ tS: z.number(), posKm: Vec3, velKmS: Vec3 })), // tS = seconds since departure
  events: z.array(
    z.object({ name: z.enum(["launch", "parking_orbit", "tli", "midcourse", "loi", "descent", "landing"]), tS: z.number() }),
  ),
  moonPosAtArrivalKm: Vec3, // for the translucent "final Moon"
  totalDeltaVKmS: z.number(),
  propellantUsedKg: z.number(),
  feasible: z.boolean(), // false = the chosen vehicle cannot fly it
  solver: z.string(), // e.g. "placeholder", "patched-conic", "lambert+rk"
});

/* ---------- POST /launch-windows : launch windows on Earth for a landing site and time ---------- */
export const LaunchWindowsRequest = z.object({
  launch: LatLon, // on Earth, geodetic
  landing: LatLon, // on the Moon, selenographic
  landingUtc: Utc,
});
export const LaunchWindow = z.object({
  openUtc: Utc,
  closeUtc: Utc,
  bestUtc: Utc, // azimuth closest to due east
  azimuthDeg: z.number(),
  inclinationDeg: z.number(),
  tliUtc: Utc,
  parkingCoastH: z.number(),
  transferH: z.number(),
});
export const LaunchWindowsResponse = z.object({
  landingUtc: Utc,
  arrivalUtc: Utc,
  nominalTliUtc: Utc,
  moonRaDeg: z.number(),
  moonDecDeg: z.number(),
  moonRangeKm: z.number(),
  tliDeltaVKmS: z.number(),
  lunarOrbitInclinationMinDeg: z.number(),
  freeReturnPossible: z.boolean(),
  windows: z.array(LaunchWindow),
});

/* ---------- static map layers (written by pipeline/, read by the web app) ---------- */
export const LayerId = z.enum([
  "risk",
  "illumination",
  "earth_visibility",
  "slope",
  "roughness",
  "elevation",
]);
export const Layer = z.object({
  id: LayerId,
  title: z.string(),
  url: z.string(), // relative to NEXT_PUBLIC_LAYERS_URL
  format: z.enum(["png8", "png16"]),
  projection: z.enum(["SOUTH_POLAR_STEREO", "EQUIRECT"]),
  /** [xmin, ymin, xmax, ymax] in metres for polar stereo; null for global equirect. */
  extentM: z.tuple([z.number(), z.number(), z.number(), z.number()]).nullable(),
  resolutionM: z.number().positive(),
  /** Pixel 0 maps to valueMin, max pixel value maps to valueMax. */
  valueMin: z.number(),
  valueMax: z.number(),
  units: z.string(),
});
export const LayerManifest = z.object({ version: z.number().int(), layers: z.array(Layer) });

export type Site = z.infer<typeof Site>;
export type Spacecraft = z.infer<typeof Spacecraft>;
export type LatLon = z.infer<typeof LatLon>;
export type EphemerisRequest = z.input<typeof EphemerisRequest>;
export type EphemerisResponse = z.infer<typeof EphemerisResponse>;
export type EphemerisSample = z.infer<typeof EphemerisSample>;
export type BodiesRequest = z.infer<typeof BodiesRequest>;
export type BodiesResponse = z.infer<typeof BodiesResponse>;
export type TrajectoryRequest = z.infer<typeof TrajectoryRequest>;
export type TrajectoryResponse = z.infer<typeof TrajectoryResponse>;
export type LaunchWindowsRequest = z.infer<typeof LaunchWindowsRequest>;
export type LaunchWindow = z.infer<typeof LaunchWindow>;
export type LaunchWindowsResponse = z.infer<typeof LaunchWindowsResponse>;
export type RiskEvaluateRequest = z.input<typeof RiskEvaluateRequest>;
export type RiskEvaluateResponse = z.infer<typeof RiskEvaluateResponse>;
export type RiskMapRequest = z.input<typeof RiskMapRequest>;
export type RiskMapResponse = z.infer<typeof RiskMapResponse>;
export type Layer = z.infer<typeof Layer>;
export type LayerManifest = z.infer<typeof LayerManifest>;
