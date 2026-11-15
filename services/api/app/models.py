"""Python mirror of packages/contracts/src/schemas.ts.

Field names are camelCase on purpose: the JSON is identical on both sides and nobody
maintains a name mapping. If you change a model here, change schemas.ts and the fixtures
in the same pull request (CONTRIBUTING.md, rule 2). tests/test_contract.py enforces it.
"""
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

Vec3 = tuple[float, float, float]
Quat = tuple[float, float, float, float]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class LatLon(Model):
    latDeg: float = Field(ge=-90, le=90)
    lonDeg: float = Field(ge=-180, le=180)


# ---- /ephemeris
class EphemerisRequest(Model):
    site: LatLon
    heightM: float = 0
    startUtc: str
    endUtc: str
    stepMinutes: float = Field(gt=0)
    useTerrain: bool = True


class BodyAngles(Model):
    azDeg: float
    elDeg: float
    rangeKm: float
    visible: bool


class EphemerisSample(Model):
    utc: str
    sun: BodyAngles
    earth: BodyAngles


class Horizon(Model):
    azDeg: list[float]
    elDeg: list[float]


class EphemerisSummary(Model):
    sunlitFraction: float = Field(ge=0, le=1)
    earthVisibleFraction: float = Field(ge=0, le=1)
    nextSunsetUtc: Optional[str]
    nextEarthsetUtc: Optional[str]


class EphemerisResponse(Model):
    site: LatLon
    samples: list[EphemerisSample]
    horizon: Optional[Horizon]
    summary: EphemerisSummary


# ---- /bodies
class BodiesRequest(Model):
    utc: list[str] = Field(min_length=1)


class BodiesSample(Model):
    utc: str
    moonPosKm: Vec3
    sunPosKm: Vec3
    moonQuat: Quat


class BodiesResponse(Model):
    frame: Literal["ECI_J2000"] = "ECI_J2000"
    samples: list[BodiesSample]


# ---- /trajectory
class MassOverrides(Model):
    dryMassKg: Optional[float] = Field(default=None, gt=0)
    propellantMassKg: Optional[float] = Field(default=None, gt=0)
    payloadMassKg: Optional[float] = Field(default=None, ge=0)


class TrajectoryRequest(Model):
    launch: LatLon
    landing: LatLon
    departureUtc: str
    spacecraftId: str
    overrides: Optional[MassOverrides] = None


class TrajectoryPoint(Model):
    tS: float
    posKm: Vec3
    velKmS: Vec3


EventName = Literal["launch", "parking_orbit", "tli", "midcourse", "loi", "descent", "landing"]


class TrajectoryEvent(Model):
    name: EventName
    tS: float


class TrajectoryResponse(Model):
    frame: Literal["ECI_J2000"] = "ECI_J2000"
    departureUtc: str
    arrivalUtc: str
    points: list[TrajectoryPoint]
    events: list[TrajectoryEvent]
    moonPosAtArrivalKm: Vec3
    totalDeltaVKmS: float
    propellantUsedKg: float
    feasible: bool
    solver: str


# ---- /launch-windows (services/api/app/core/launch_windows.py)
class LaunchWindowsRequest(Model):
    launch: LatLon
    landing: LatLon
    landingUtc: str


class LaunchWindow(Model):
    openUtc: str
    closeUtc: str
    bestUtc: str
    azimuthDeg: float
    inclinationDeg: float
    tliUtc: str
    parkingCoastH: float
    transferH: float


class LaunchWindowsResponse(Model):
    landingUtc: str
    arrivalUtc: str
    nominalTliUtc: str
    moonRaDeg: float
    moonDecDeg: float
    moonRangeKm: float
    tliDeltaVKmS: float
    lunarOrbitInclinationMinDeg: float
    freeReturnPossible: bool
    windows: list[LaunchWindow]


# ---- /mission/site and /mission/map (services/api/app/core/mission_window.py, pipeline step 14)
class MissionConstraints(Model):
    minSunFraction: Optional[float] = Field(None, ge=0, le=1)
    maxDarkHours: Optional[float] = Field(None, ge=0)
    minEarthFraction: Optional[float] = Field(None, ge=0, le=1)
    maxBlackoutHours: Optional[float] = Field(None, ge=0)
    maxSlopeDeg: Optional[float] = Field(None, gt=0, le=90)  # maps only: skip cells with no flatter 60 m pixel
    maxRoughnessM: Optional[float] = Field(None, gt=0)  # maps only: roughness limit of the viability layers


class MissionSiteRequest(Model):
    site: LatLon
    startUtc: str
    days: float = Field(gt=0, le=400)
    constraints: Optional[MissionConstraints] = None


class RiseSet(Model):
    utc: str
    kind: Literal["rise", "set"]


class BodyWindow(Model):
    visibleFraction: float     # centre of the disc above the skyline (= at least half the disc)
    longestHiddenHours: float  # longest darkness (Sun) / comms blackout (Earth)
    hiddenPeriods: int
    events: list[RiseSet]


class SkylineInfo(Model):
    source: Literal["stored", "live"]
    maxDeg: float
    minDeg: float


class LandableAt(Model):
    maxSlopeDeg: float
    landablePct: float  # share of the cell's 59/60 m pixels at or below maxSlopeDeg


class SurfaceAt(Model):
    slopeMeanDeg: Optional[float] = None
    slopeMaxDeg: Optional[float] = None
    roughnessM: Optional[float] = None  # RMS height about the cell's best-fit plane


class MissionSiteResponse(Model):
    site: LatLon  # centre of the 1 km grid cell used
    heightM: float
    surface: Optional[SurfaceAt] = None  # the cell's slope and roughness (step 15 --surface), when present
    startUtc: str
    endUtc: str
    skyline: SkylineInfo
    sun: BodyWindow
    earth: BodyWindow
    landable: Optional[list[LandableAt]] = None
    meetsConstraints: Optional[bool] = None  # null when no constraints were given


class MapRegion(Model):
    latMinDeg: float = Field(ge=-90, le=90)
    latMaxDeg: float = Field(ge=-90, le=90)
    lonMinDeg: float = Field(ge=-180, le=180)
    lonMaxDeg: float = Field(ge=-180, le=180)


MapLayer = Literal["pass", "passSun", "passDark", "passEarth", "passBlackout", "passSlope",
                   "sunLitFraction", "sunLongestDarkHours", "earthVisibleFraction", "earthLongestBlackoutHours",
                   "slopeMeanDeg", "slopeMaxDeg", "roughnessM", "viability", "passProbability"]


class MissionMapRequest(Model):
    startUtc: str
    days: float = Field(gt=0, le=400)
    constraints: Optional[MissionConstraints] = None
    region: Optional[MapRegion] = None  # default: the whole Moon
    layer: MapLayer = "pass"
    top: int = Field(20, ge=0, le=200)
    spacingKm: float = Field(10, gt=0)
    maxImageWidth: int = Field(2048, ge=64, le=11520)
    # standard deviation of the normal landing dispersion, metres; the viability layers are its
    # expectation (none: each cell on its own)
    landingSigmaM: Optional[float] = Field(None, gt=0)


class MissionLongTermRequest(Model):
    """A long-term map: the window is fixed (one lunar nodal cycle, precomputed), the rest as /mission/map.
    Fractions are over the whole cycle; maxDarkHours / maxBlackoutHours apply to the longest period in it."""
    constraints: Optional[MissionConstraints] = None
    region: Optional[MapRegion] = None  # default: the whole Moon
    layer: MapLayer = "pass"
    top: int = Field(20, ge=0, le=200)
    spacingKm: float = Field(10, gt=0)
    maxImageWidth: int = Field(2048, ge=64, le=11520)
    landingSigmaM: Optional[float] = Field(None, gt=0)  # as MissionMapRequest


class MapLegend(Model):
    description: str
    min: Optional[float] = None
    max: Optional[float] = None
    note: Optional[str] = None
    colors: Optional[dict[str, str]] = None


class MapImage(Model):
    layer: MapLayer
    url: str  # relative to the API base URL
    description: str
    min: Optional[float] = None
    max: Optional[float] = None
    note: Optional[str] = None
    colors: Optional[dict[str, str]] = None


class MapCells(Model):
    total: int
    passing: int
    excludedBySlope: int
    viable: Optional[int] = None  # cells with expected viability > 0 (when viability layers were made)


class TopSite(Model):
    site: LatLon
    sunLitFraction: float
    sunLongestDarkHours: float
    earthVisibleFraction: float
    earthLongestBlackoutHours: float
    viability: Optional[float] = None        # expected viability 0-100 under the landing dispersion
    passProbability: Optional[float] = None  # probability of touching down in a passing cell


class MissionMapResponse(Model):
    startUtc: str
    endUtc: str
    layer: MapLayer
    region: MapRegion  # exact bounds of the image (equirectangular, north up)
    imageUrl: str      # relative to the API base URL
    imageWidth: int
    imageHeight: int
    legend: MapLegend
    images: list[MapImage]  # always: overall pass, one yes/no map per given condition, the four metrics, slope, roughness
    dataUrl: str            # GeoTIFF of the numbers per pixel (float32 bands, named)
    cells: MapCells
    backend: str
    seconds: float
    topSites: list[TopSite]
    landingSigmaM: Optional[float] = None  # the dispersion the viability layers were averaged over


# ---- /risk
RiskGateId = Literal["slope", "roughness", "power", "comms"]


class RiskOverrides(Model):
    batteryAutonomyHours: Optional[float] = Field(default=None, gt=0)
    maxCommsOutageHours: Optional[float] = Field(default=None, gt=0)
    maxLandingSlopeDeg: Optional[float] = Field(default=None, gt=0)
    maxRoughnessM: Optional[float] = Field(default=None, ge=0)
    landingAccuracyM: Optional[float] = Field(default=None, gt=0)


class RiskEvaluateRequest(Model):
    site: LatLon
    landingUtc: str
    surfaceStayHours: float = Field(gt=0)
    spacecraftId: str
    overrides: Optional[RiskOverrides] = None


class RiskMapRequest(Model):
    landingUtc: str
    surfaceStayHours: float = Field(gt=0)
    spacecraftId: str
    overrides: Optional[RiskOverrides] = None
    resolutionM: Optional[float] = Field(default=None, gt=0)


class RiskMapResponse(Model):
    projection: Literal["SOUTH_POLAR_STEREO"] = "SOUTH_POLAR_STEREO"
    extentM: tuple[float, float, float, float]
    resolutionM: float = Field(gt=0)
    width: int = Field(gt=0)
    height: int = Field(gt=0)
    valueMin: float
    valueMax: float
    units: str
    url: Optional[str] = None
    pngBase64: Optional[str] = None
    values: Optional[list[float]] = None
    placeholder: bool
    notes: Optional[str] = None


class RiskFactorResult(Model):
    score: float = Field(ge=0, le=100)
    gateFailed: bool
    worst: float
    limit: float


class RiskWeights(Model):
    slope: float
    roughness: float
    power: float
    comms: float


class RiskFactors(Model):
    slope: RiskFactorResult
    roughness: RiskFactorResult
    power: RiskFactorResult
    comms: RiskFactorResult


class RiskEvaluateResponse(Model):
    viability: float = Field(ge=0, le=100)
    risk: float = Field(ge=0, le=100)
    suitable: bool
    failedGates: list[RiskGateId]
    factors: RiskFactors
    weights: RiskWeights
    diskRadiusM: float = Field(ge=0)
    placeholder: bool
    notes: Optional[str] = None


# ---- static layer manifest (written by pipeline/)
class Layer(Model):
    id: Literal["risk", "illumination", "earth_visibility", "slope", "roughness", "elevation"]
    title: str
    url: str
    format: Literal["png8", "png16"]
    projection: Literal["SOUTH_POLAR_STEREO", "EQUIRECT"]
    extentM: Optional[tuple[float, float, float, float]]
    resolutionM: float = Field(gt=0)
    valueMin: float
    valueMax: float
    units: str


class LayerManifest(Model):
    version: int
    layers: list[Layer]
