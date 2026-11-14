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
