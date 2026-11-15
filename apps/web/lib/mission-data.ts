import type { LatLon, Layer, MapImageLayer } from "@lunar/contracts";
import {
  computeSystemState,
  daysSinceJ2000,
  type PhaseName,
} from "@lunar/scene3d";

const PHASE_LABELS: Record<PhaseName, string> = {
  new: "New Moon",
  waxingCrescent: "Waxing Crescent",
  firstQuarter: "First Quarter",
  waxingGibbous: "Waxing Gibbous",
  full: "Full Moon",
  waningGibbous: "Waning Gibbous",
  lastQuarter: "Last Quarter",
  waningCrescent: "Waning Crescent",
};

/**
 * Fixed terrestrial launch complex used for all Earth-to-Moon transfer calculations.
 * Matches the default launch pad coordinate in trajectory fixtures.
 */
export const FIXED_LAUNCH_SITE: LatLon & {
  id: string;
  name: string;
  shortName: string;
  location: string;
  operator: string;
} = {
  id: "ksc-lc39a",
  name: "Kennedy Space Center · Launch Complex 39A",
  shortName: "KSC LC-39A",
  location: "Cape Canaveral, Florida (USA)",
  operator: "NASA / SpaceX",
  latDeg: 28.573,
  lonDeg: -80.649,
};

/** /bodies sample times from departure to the end of the stay (at most ~120 samples, >= 12 h apart). */
export function stayBodiesUtcs(m: { departureUtc: string; surfaceEndUtc: string }): string[] {
  const spanMin = (Date.parse(m.surfaceEndUtc) - Date.parse(m.departureUtc)) / 60_000;
  const step = Math.max(720, Math.ceil(spanMin / 120 / 60) * 60);
  const out: string[] = [];
  for (let t = Date.parse(m.departureUtc); t <= Date.parse(m.surfaceEndUtc); t += step * 60_000) {
    out.push(new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z"));
  }
  return out;
}

export const DEFAULT_DEPARTURE_UTC = "2027-03-01T00:00:00Z";
export const DEFAULT_STAY_START_DATE = "2027-03-04";
export const DEFAULT_STAY_END_DATE = "2027-03-14";

const MS_PER_DAY = 86_400_000;

export interface StayWindowMetrics {
  startDate: string;
  endDate: string;
  stayDays: number;
  departureUtc: string;
  arrivalUtc: string;
  surfaceEndUtc: string;
  phaseLabel: string;
  shortLabel: string;
  illuminationBonus: number;
  deltaVPenaltyKmS: number;
  moonIllumPct: number;
  earthMoonDistKm: number;
  subSolar: LatLon;
  subEarth: LatLon;
  eclipseLabel: string | null;
}

function parseUtcDateMs(dateStr: string, fallback: string): { ms: number; isoDate: string } {
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : fallback;
  const parsed = Date.parse(`${clean}T00:00:00Z`);
  if (Number.isFinite(parsed)) return { ms: parsed, isoDate: clean };
  return { ms: Date.parse(`${fallback}T00:00:00Z`), isoDate: fallback };
}

function formatShortDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    timeZone: "UTC",
  });
}

/**
 * `timing` (optional): exact launch and landing instants from the mission setup. Without it the
 * stay starts at 00:00Z on `startDate` and launch is 3 days earlier (the original model).
 */
export function computeStayWindowMetrics(
  startDate: string,
  endDate: string,
  timing?: { launchUtc: string; arrivalUtc: string },
): StayWindowMetrics {
  const start = parseUtcDateMs(startDate, DEFAULT_STAY_START_DATE);
  const endRaw = parseUtcDateMs(endDate, DEFAULT_STAY_END_DATE);
  const endMs = Math.max(start.ms, endRaw.ms);
  const endIso = new Date(endMs).toISOString().slice(0, 10);

  const stayDays = Math.max(1, Math.round((endMs - start.ms) / MS_PER_DAY) + 1);
  const exactLaunch = timing ? Date.parse(timing.launchUtc) : NaN;
  const exactArrival = timing ? Date.parse(timing.arrivalUtc) : NaN;
  const exact = Number.isFinite(exactLaunch) && Number.isFinite(exactArrival);
  const departureMs = exact ? exactLaunch : start.ms - 3 * MS_PER_DAY;
  const arrivalMs = exact ? exactArrival : start.ms;
  const surfaceEndMs = exact ? arrivalMs + stayDays * MS_PER_DAY : Math.max(start.ms + MS_PER_DAY, endMs + MS_PER_DAY);

  const departureUtc = new Date(departureMs).toISOString().replace(".000Z", "Z");
  const arrivalUtc = new Date(arrivalMs).toISOString().replace(".000Z", "Z");
  const surfaceEndUtc = new Date(surfaceEndMs).toISOString().replace(".000Z", "Z");

  // Evaluate astronomical lunar ephemeris at arrival and sample across the stay window
  const arrState = computeSystemState(daysSinceJ2000(new Date(start.ms)));
  const phaseName = PHASE_LABELS[arrState.phase];

  const sampleCount = Math.min(12, Math.max(2, stayDays));
  const spanMs = Math.max(MS_PER_DAY, endMs - start.ms);
  let illumSum = 0;
  let maxLunarEclipse = 0;
  let anySolarEclipse = false;

  for (let i = 0; i < sampleCount; i++) {
    const tMs = start.ms + (i / (sampleCount - 1)) * spanMs;
    const st = computeSystemState(daysSinceJ2000(new Date(tMs)));
    illumSum += st.moonIllum;
    if (st.lunarEclipse > maxLunarEclipse) maxLunarEclipse = st.lunarEclipse;
    if (st.solarEclipseSomewhere) anySolarEclipse = true;
  }

  const meanMoonIllum = illumSum / sampleCount;
  const moonIllumPct = Math.round(arrState.moonIllum * 100);
  const earthMoonDistKm = Math.round(arrState.earthMoonDistKm);
  const eclipseLabel =
    maxLunarEclipse > 0.01
      ? `Lunar Eclipse (${Math.round(maxLunarEclipse * 100)}%)`
      : anySolarEclipse
        ? "Solar Eclipse"
        : null;

  const illuminationBonus = Math.round((meanMoonIllum - 0.5) * 12);
  const deltaVPenaltyKmS = Number((((arrState.earthMoonDistKm - 384400) / 384400) * 0.12).toFixed(3));

  return {
    startDate: start.isoDate,
    endDate: endIso,
    stayDays,
    departureUtc,
    arrivalUtc,
    surfaceEndUtc,
    phaseLabel: `${stayDays}d stay · ${phaseName}`,
    shortLabel: `${formatShortDate(start.ms)} → ${formatShortDate(endMs)} (${stayDays}d)`,
    illuminationBonus,
    deltaVPenaltyKmS,
    moonIllumPct,
    earthMoonDistKm,
    subSolar: arrState.subSolar,
    subEarth: arrState.subEarth,
    eclipseLabel,
  };
}

export interface CustomVehicleSpec {
  name: string;
  dryMassKg: number;
  propellantMassKg: number;
  ispS: number;
  maxThrustN: number;
  payloadMassKg: number;
}

export const DEFAULT_CUSTOM_VEHICLE: CustomVehicleSpec = {
  name: "Custom Lunar Explorer Mk-I",
  dryMassKg: 4200,
  propellantMassKg: 14500,
  ispS: 345,
  maxThrustN: 58000,
  payloadMassKg: 650,
};

export interface RiskWeights {
  illumination: number;
  earthVisibility: number;
  slopeSafety: number;
  deltaV: number;
}

export const DEFAULT_RISK_WEIGHTS: RiskWeights = {
  illumination: 30,
  earthVisibility: 25,
  slopeSafety: 30,
  deltaV: 15,
};

export interface RiskLayerMeta {
  id: Layer["id"];
  title: string;
  description: string;
  units: string;
  legendLow: string;
  legendHigh: string;
  gradientCss: string;
  isPlaceholder: boolean;
  /** Image in the live /mission/map `images` list that replaces this layer when an API is configured. */
  apiImageLayer?: MapImageLayer;
  liveDescription?: string;
  liveUnits?: string;
}

/** Colormap the API uses for its metric PNGs (low → high). */
export const LIVE_METRIC_GRADIENT_CSS =
  "linear-gradient(90deg, #333652 0%, #3b6fe0 40%, #f2a93b 75%, #fff1a0 100%)";

export const RISK_LAYER_OPTIONS: RiskLayerMeta[] = [
  {
    id: "risk",
    title: "Composite Global Risk",
    description:
      "Illustrative slope/solar/Earth blend only — it does not apply craft battery or comms gates. Landing Viability below is authoritative; green here is not a GO.",
    units: "illustrative 0 (lower) → 1 (higher)",
    legendLow: "0.0 Lower*",
    legendHigh: "1.0 Higher*",
    gradientCss: "linear-gradient(90deg, #22c55e 0%, #eab308 50%, #ef4444 100%)",
    isPlaceholder: true,
    apiImageLayer: "pass",
    liveDescription:
      "1 km cells that meet this craft's battery, comms and slope limits during the stay (all constraints solved exactly). Matching cells are ringed in green.",
  },
  {
    id: "illumination",
    title: "Solar Illumination",
    description: "Snapshot at the stay start: day/night from the sub-solar point on a smooth sphere, with synthetic polar shadow pockets. Not terrain-shadowed and not a time average.",
    units: "sunlit now (relative)",
    legendLow: "Night / shadow",
    legendHigh: "Full sun",
    gradientCss: "linear-gradient(90deg, #0f172a 0%, #f59e0b 55%, #fef08a 100%)",
    isPlaceholder: true,
    apiImageLayer: "sunLitFraction",
    liveDescription: "Fraction of the stay with the Sun's centre above the terrain skyline (1 km cells).",
    liveUnits: "fraction of the stay",
  },
  {
    id: "earth_visibility",
    title: "Direct Earth Visibility",
    description: "Earth above the horizon at the stay start, from the sub-Earth point (libration included) on a smooth sphere. Terrain is ignored, so polar craters and ridges are not modelled.",
    units: "Earth up now (smooth sphere)",
    legendLow: "Below horizon",
    legendHigh: "Earth up",
    gradientCss: "linear-gradient(90deg, #1e1b4b 0%, #2563eb 55%, #38bdf8 100%)",
    isPlaceholder: false,
    apiImageLayer: "earthVisibleFraction",
    liveDescription: "Fraction of the stay with Earth's centre above the terrain skyline (1 km cells).",
    liveUnits: "fraction of the stay",
  },
  {
    id: "slope",
    title: "Topographic Slope",
    description: "Slope from the LOLA 4K gradient texture, resampled to the map grid (≈1° cells), so local steep slopes are smoothed out.",
    units: "degrees (°)",
    legendLow: "0° Flat",
    legendHigh: ">20° Steep",
    gradientCss: "linear-gradient(90deg, #10b981 0%, #f97316 65%, #dc2626 100%)",
    isPlaceholder: false,
    apiImageLayer: "slopeMaxDeg",
    liveDescription: "Steepest 59/60 m slope inside each 1 km cell, from the DEM (time-independent).",
    liveUnits: "degrees",
  },
  {
    id: "roughness",
    title: "Roughness",
    description: "Not available offline — needs the live API.",
    units: "metres",
    legendLow: "Smooth",
    legendHigh: "Rough",
    gradientCss: "linear-gradient(90deg, #10b981 0%, #f97316 65%, #dc2626 100%)",
    isPlaceholder: true,
    apiImageLayer: "roughnessM",
    liveDescription:
      "RMS height about each 1 km cell's best-fit plane, from its 59/60 m elevations (time-independent).",
    liveUnits: "metres",
  },
  {
    id: "elevation",
    title: "Elevation (synthetic)",
    description: "Synthetic relief (maria and South Pole–Aitken basin blobs plus noise), not LOLA heights.",
    units: "relative (synthetic)",
    legendLow: "Low",
    legendHigh: "High",
    gradientCss: "linear-gradient(90deg, #312e81 0%, #0ea5e9 45%, #fde047 80%, #ffffff 100%)",
    isPlaceholder: true,
  },
];
