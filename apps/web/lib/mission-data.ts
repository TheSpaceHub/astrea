import type { LatLon, Layer, MapImageLayer, Site } from "@lunar/contracts";
import { RISK_SCALE_CSS } from "@lunar/contracts";
import {
  computeSystemState,
  daysSinceJ2000,
  localSky,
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

export interface LaunchWindowOption {
  id: string;
  index: number;
  label: string;
  shortLabel: string;
  departureUtc: string;
  arrivalUtc: string;
  phaseLabel: string;
  illuminationBonus: number;
  deltaVPenaltyKmS: number;
}

export const LAUNCH_WINDOWS: LaunchWindowOption[] = [
  {
    id: "win-1",
    index: 0,
    label: "Mar 01 – Mar 04",
    shortLabel: "Mar 01",
    departureUtc: "2027-03-01T00:00:00Z",
    arrivalUtc: "2027-03-04T00:00:00Z",
    phaseLabel: "Waxing Gibbous · Optimal Polar Sun",
    illuminationBonus: 4,
    deltaVPenaltyKmS: 0.0,
  },
  {
    id: "win-2",
    index: 1,
    label: "Mar 04 – Mar 07",
    shortLabel: "Mar 04",
    departureUtc: "2027-03-04T00:00:00Z",
    arrivalUtc: "2027-03-07T00:00:00Z",
    phaseLabel: "Full Moon · Max Earth Link",
    illuminationBonus: 2,
    deltaVPenaltyKmS: 0.12,
  },
  {
    id: "win-3",
    index: 2,
    label: "Mar 07 – Mar 10",
    shortLabel: "Mar 07",
    departureUtc: "2027-03-07T00:00:00Z",
    arrivalUtc: "2027-03-10T00:00:00Z",
    phaseLabel: "Waning Gibbous · Minimum Δv",
    illuminationBonus: -3,
    deltaVPenaltyKmS: -0.08,
  },
  {
    id: "win-4",
    index: 3,
    label: "Mar 10 – Mar 13",
    shortLabel: "Mar 10",
    departureUtc: "2027-03-10T00:00:00Z",
    arrivalUtc: "2027-03-13T00:00:00Z",
    phaseLabel: "Last Quarter · Low Sun Grazing",
    illuminationBonus: -7,
    deltaVPenaltyKmS: 0.18,
  },
];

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

export interface SiteRiskProfile {
  /** PLACEHOLDER scores (0..100, higher = safer / better landing suitability). */
  illuminationScore: number;
  earthVisibilityScore: number;
  slopeSafetyScore: number;
  deltaVScore: number;
  region: string;
  terrainSummary: string;
  scienceHighlight: string;
  /** CSS gradient placeholder while real surface photos / DEM previews are uploaded. */
  surfaceGradient: string;
}

/**
 * PLACEHOLDER landing suitability & risk profiles for each catalog site.
 * Real values will come from W4 LOLA slope/illumination rasters and W3 delta-V solver.
 */
export const SITE_RISK_PROFILES: Record<string, SiteRiskProfile> = {
  "shackleton-ridge": {
    region: "South Pole · Shackleton–de Gerlache Connecting Ridge",
    illuminationScore: 92,
    earthVisibilityScore: 84,
    slopeSafetyScore: 76,
    deltaVScore: 78,
    terrainSummary: "Elevated ridge with peaks of near-continuous sunlight and close access to permanently shadowed regions (PSRs).",
    scienceHighlight: "Prime Artemis candidate balancing solar power, Earth link availability, and water-ice proximity.",
    surfaceGradient: "radial-gradient(circle at 75% 28%, rgba(255,244,214,0.35), transparent 42%), linear-gradient(155deg, #1b2436 0%, #0d121d 60%, #07090f 100%)",
  },
  "im-1": {
    region: "South Pole · Malapert A Crater",
    illuminationScore: 80,
    earthVisibilityScore: 88,
    slopeSafetyScore: 79,
    deltaVScore: 80,
    terrainSummary: "Moderately undulating polar terrain with strong direct line-of-sight visibility to Earth.",
    scienceHighlight: "Proven by IM-1 Odysseus to characterize polar communications and regolith behavior.",
    surfaceGradient: "radial-gradient(circle at 65% 25%, rgba(168,216,255,0.28), transparent 45%), linear-gradient(150deg, #1d2332 0%, #0e131e 100%)",
  },
  "chandrayaan-3": {
    region: "Southern Highlands · Shiv Shakti Point",
    illuminationScore: 78,
    earthVisibilityScore: 90,
    slopeSafetyScore: 84,
    deltaVScore: 83,
    terrainSummary: "Relatively stable highland plain near ~69° S between ancient craters with gentle slopes.",
    scienceHighlight: "First soft landing in the southern subpolar region; key thermal and compositional benchmark.",
    surfaceGradient: "radial-gradient(circle at 30% 30%, rgba(255,214,153,0.24), transparent 48%), linear-gradient(160deg, #212530 0%, #0c0f16 100%)",
  },
  "apollo-11": {
    region: "Mare Tranquillitatis · Equatorial",
    illuminationScore: 68,
    earthVisibilityScore: 98,
    slopeSafetyScore: 95,
    deltaVScore: 96,
    terrainSummary: "Flat basaltic mare plain with low hazard slope density and permanent Earth visibility.",
    scienceHighlight: "Historic site with minimal topographic risk and lowest orbital transfer cost.",
    surfaceGradient: "radial-gradient(circle at 70% 35%, rgba(143,199,255,0.22), transparent 50%), linear-gradient(155deg, #1b1f27 0%, #090b10 100%)",
  },
  "apollo-12": {
    region: "Oceanus Procellarum",
    illuminationScore: 68,
    earthVisibilityScore: 97,
    slopeSafetyScore: 93,
    deltaVScore: 95,
    terrainSummary: "Broad volcanic plain with clear horizon visibility and proven pinpoint landing heritage.",
    scienceHighlight: "Young Oceanus Procellarum basalts and low descent complexity.",
    surfaceGradient: "linear-gradient(155deg, #1b2029 0%, #0b0d13 100%)",
  },
  "apollo-15": {
    region: "Palus Putredinis · Montes Apenninus",
    illuminationScore: 70,
    earthVisibilityScore: 95,
    slopeSafetyScore: 78,
    deltaVScore: 90,
    terrainSummary: "Valley bordered by Hadley Rille and towering massifs of major geological value.",
    scienceHighlight: "Combines a flat landing corridor with access to deep lunar crust exposures.",
    surfaceGradient: "linear-gradient(155deg, #1f242f 0%, #0c0e15 100%)",
  },
  "apollo-17": {
    region: "Taurus-Littrow Valley",
    illuminationScore: 70,
    earthVisibilityScore: 94,
    slopeSafetyScore: 74,
    deltaVScore: 91,
    terrainSummary: "Narrow valley flanked by steep massifs requiring precision final approach.",
    scienceHighlight: "Volcanic pyroclastic deposits and exceptional mineralogical diversity.",
    surfaceGradient: "linear-gradient(155deg, #21252f 0%, #0b0d14 100%)",
  },
  "south-pole": {
    region: "Geometric South Pole · Shackleton Rim",
    illuminationScore: 88,
    earthVisibilityScore: 72,
    slopeSafetyScore: 62,
    deltaVScore: 77,
    terrainSummary: "Steep crater rim with extreme thermal gradients and demanding slope constraints.",
    scienceHighlight: "Closest proximity to permanently shadowed volatile ice reservoirs.",
    surfaceGradient: "radial-gradient(circle at 80% 20%, rgba(255,255,255,0.26), transparent 40%), linear-gradient(160deg, #161d2b 0%, #06080d 100%)",
  },
  "apollo-14": {
    region: "Fra Mauro Formation",
    illuminationScore: 68,
    earthVisibilityScore: 97,
    slopeSafetyScore: 86,
    deltaVScore: 94,
    terrainSummary: "Gently rolling hills formed by Imbrium basin impact ejecta.",
    scienceHighlight: "Key sample site for dating major lunar basin-forming impacts.",
    surfaceGradient: "linear-gradient(155deg, #1c2028 0%, #0a0c12 100%)",
  },
  "apollo-16": {
    region: "Descartes Highlands",
    illuminationScore: 69,
    earthVisibilityScore: 96,
    slopeSafetyScore: 83,
    deltaVScore: 93,
    terrainSummary: "Ancient anorthositic highlands with moderate relief.",
    scienceHighlight: "Foundational benchmark for ancient lunar highlands geology.",
    surfaceGradient: "linear-gradient(155deg, #1e222b 0%, #0b0d13 100%)",
  },
  "change-3": {
    region: "Northern Mare Imbrium",
    illuminationScore: 71,
    earthVisibilityScore: 92,
    slopeSafetyScore: 89,
    deltaVScore: 88,
    terrainSummary: "Expansive basaltic plain with scattered small craters.",
    scienceHighlight: "Relatively young lava flows across wide, clear terrain.",
    surfaceGradient: "linear-gradient(155deg, #1b202b 0%, #090c12 100%)",
  },
  "change-4": {
    region: "Far Side · Von Kármán Crater",
    illuminationScore: 72,
    earthVisibilityScore: 8,
    slopeSafetyScore: 81,
    deltaVScore: 76,
    terrainSummary: "Far-side crater floor requiring an orbital relay satellite (Queqiao) for Earth comms.",
    scienceHighlight: "Direct access to the South Pole-Aitken basin and shielded radio astronomy.",
    surfaceGradient: "linear-gradient(155deg, #1b1d26 0%, #07080d 100%)",
  },
  "change-5": {
    region: "Mons Rümker · Oceanus Procellarum",
    illuminationScore: 70,
    earthVisibilityScore: 91,
    slopeSafetyScore: 87,
    deltaVScore: 87,
    terrainSummary: "Volcanic mare complex offering favorable landing stability.",
    scienceHighlight: "Youngest basaltic regolith samples returned to date.",
    surfaceGradient: "linear-gradient(155deg, #1c212b 0%, #0a0c12 100%)",
  },
  "change-6": {
    region: "Far Side · Apollo Basin",
    illuminationScore: 72,
    earthVisibilityScore: 6,
    slopeSafetyScore: 75,
    deltaVScore: 74,
    terrainSummary: "Southern far-side terrain without direct Earth line-of-sight (requires orbital relay).",
    scienceHighlight: "First sample return mission from the lunar far side.",
    surfaceGradient: "linear-gradient(155deg, #1a1b24 0%, #07080c 100%)",
  },
  slim: {
    region: "Shioli Crater · Mare Nectaris",
    illuminationScore: 69,
    earthVisibilityScore: 95,
    slopeSafetyScore: 64,
    deltaVScore: 93,
    terrainSummary: "Sloped terrain (~15°) suited for validating pinpoint precision landing.",
    scienceHighlight: "Exposed lunar mantle outcrops surrounding Shioli crater.",
    surfaceGradient: "linear-gradient(155deg, #21242d 0%, #0a0c11 100%)",
  },
};

export interface ComputedSiteScore {
  totalScore: number;
  riskScore: number; // 0 = best, 1 = worst (matches manifest units)
  riskLevel: "LOW" | "MODERATE" | "HIGH";
  riskLabel: string;
  profile: SiteRiskProfile;
  sunlitPct: number;
  earthVisPct: number;
  meanSunElDeg: number;
  meanEarthElDeg: number;
}

const FALLBACK_PROFILE: SiteRiskProfile = {
  region: "Lunar region",
  illuminationScore: 70,
  earthVisibilityScore: 75,
  slopeSafetyScore: 75,
  deltaVScore: 80,
  terrainSummary: "Topographic relief modeled from global LOLA DEM data.",
  scienceHighlight: "Site of interest for lunar exploration.",
  surfaceGradient: "linear-gradient(155deg, #1b202b 0%, #080a10 100%)",
};

function clampScore(value: number): number {
  return Math.round(Math.min(99, Math.max(10, value)));
}

export function computeSiteScore(
  site: Site,
  weights: RiskWeights = DEFAULT_RISK_WEIGHTS,
  windowIndex = 0,
  maxSlopeDeg: number | null = null,
  stayDates?: { startDate: string; endDate: string },
): ComputedSiteScore {
  const baseProfile = SITE_RISK_PROFILES[site.id] ?? FALLBACK_PROFILE;
  const win = LAUNCH_WINDOWS[windowIndex] ?? LAUNCH_WINDOWS[0];
  const stay = stayDates ? computeStayWindowMetrics(stayDates.startDate, stayDates.endDate) : null;

  const isPolar = Math.abs(site.latDeg) >= 75;
  // Stays exceeding 14 Earth days force non-polar sites through lunar night (~354h darkness)
  const nightPenalty = stay && stay.stayDays > 14 && !isPolar ? Math.min(28, (stay.stayDays - 14) * 2.2) : 0;
  const dvAdjust = (stay ? stay.deltaVPenaltyKmS : win.deltaVPenaltyKmS) * 25;

  // Sample real local sky (Sun & Earth elevation/visibility) across the stay or launch window
  const sampleStartMs = stay
    ? parseUtcDateMs(stay.startDate, DEFAULT_STAY_START_DATE).ms
    : Date.parse(win.departureUtc);
  const sampleEndMs = stay
    ? Math.max(sampleStartMs + MS_PER_DAY, parseUtcDateMs(stay.endDate, DEFAULT_STAY_END_DATE).ms)
    : sampleStartMs + 3 * MS_PER_DAY;
  const skySamples = 8;
  let sunlightSum = 0;
  let earthVisSum = 0;
  let sunElSum = 0;
  let earthElSum = 0;

  for (let i = 0; i < skySamples; i++) {
    const tMs = sampleStartMs + (i / (skySamples - 1)) * (sampleEndMs - sampleStartMs);
    const st = computeSystemState(daysSinceJ2000(new Date(tMs)));
    const sky = localSky(st, site.latDeg, site.lonDeg);
    sunlightSum += sky.sunlight;
    earthVisSum += sky.earthVisible ? 1 : 0;
    sunElSum += sky.sun.elDeg;
    earthElSum += sky.earth.elDeg;
  }

  const sunlitPct = Math.round((sunlightSum / skySamples) * 100);
  const earthVisPct = Math.round((earthVisSum / skySamples) * 100);
  const meanSunElDeg = Number((sunElSum / skySamples).toFixed(1));
  const meanEarthElDeg = Number((earthElSum / skySamples).toFixed(1));

  const slopeDelta =
    maxSlopeDeg !== null
      ? (maxSlopeDeg - 12) * 1.5 * Math.max(0.25, (100 - baseProfile.slopeSafetyScore) / 30)
      : 0;
  const profile: SiteRiskProfile = {
    ...baseProfile,
    illuminationScore: clampScore(0.55 * baseProfile.illuminationScore + 0.45 * sunlitPct - nightPenalty),
    earthVisibilityScore: clampScore(0.5 * baseProfile.earthVisibilityScore + 0.5 * earthVisPct),
    slopeSafetyScore: clampScore(baseProfile.slopeSafetyScore + slopeDelta),
    deltaVScore: clampScore(baseProfile.deltaVScore - dvAdjust),
  };

  const weightSum = weights.illumination + weights.earthVisibility + weights.slopeSafety + weights.deltaV;
  const totalScore =
    weightSum > 0
      ? Math.round(
          (profile.illuminationScore * weights.illumination +
            profile.earthVisibilityScore * weights.earthVisibility +
            profile.slopeSafetyScore * weights.slopeSafety +
            profile.deltaVScore * weights.deltaV) /
            weightSum,
        )
      : 0;

  const riskScore = Number((1 - totalScore / 100).toFixed(2));
  const riskLevel: ComputedSiteScore["riskLevel"] =
    totalScore >= 80 ? "LOW" : totalScore >= 60 ? "MODERATE" : "HIGH";
  const riskLabel =
    riskLevel === "LOW" ? "Low Risk" : riskLevel === "MODERATE" ? "Moderate Risk" : "High Risk";

  return {
    totalScore,
    riskScore,
    riskLevel,
    riskLabel,
    profile,
    sunlitPct,
    earthVisPct,
    meanSunElDeg,
    meanEarthElDeg,
  };
}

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
    // Risk scoring scale, reversed because this placeholder runs low risk (left) to high risk (right).
    gradientCss: RISK_SCALE_CSS.replace("90deg", "270deg"),
    isPlaceholder: true,
    apiImageLayer: "viability",
    liveDescription:
      "Expected landing viability (0–100, same gates and margins as Landing Viability) for this craft's battery, comms, slope and terrain relief limits during the stay, averaged over a normal landing dispersion with σ = the landing standard deviation.",
    liveUnits: "expected viability 0–100",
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
    title: "Terrain relief (1 km)",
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

export const SITE_CATEGORY_LABELS: Record<Site["category"], string> = {
  artemis_candidate: "Artemis Candidate",
  apollo: "Apollo",
  clps: "Commercial CLPS",
  international: "International",
  commercial: "Commercial",
  custom: "Custom",
};
