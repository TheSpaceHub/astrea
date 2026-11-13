"""Moon and Sun positions around Earth (ECI J2000, km). PLACEHOLDER: circular orbits."""
import math

from ..models import BodiesRequest, BodiesResponse, BodiesSample
from .timeutil import days_since_j2000, parse_utc

MOON_A_KM, MOON_PERIOD_D, MOON_INCL = 384_400.0, 27.321661, math.radians(23.4)
AU_KM, YEAR_D, OBLIQ = 149_597_870.7, 365.25636, math.radians(23.439)


def moon_position(d: float):
    th = 2 * math.pi * d / MOON_PERIOD_D
    return (MOON_A_KM * math.cos(th), MOON_A_KM * math.sin(th) * math.cos(MOON_INCL),
            MOON_A_KM * math.sin(th) * math.sin(MOON_INCL))


def compute(req: BodiesRequest) -> BodiesResponse:
    out = []
    for utc in req.utc:
        d = days_since_j2000(parse_utc(utc))
        ls = 2 * math.pi * d / YEAR_D + math.radians(280.46)
        sun = (AU_KM * math.cos(ls), AU_KM * math.sin(ls) * math.cos(OBLIQ), AU_KM * math.sin(ls) * math.sin(OBLIQ))
        half = math.pi * d / MOON_PERIOD_D  # tidally locked spin about +Z, as a quaternion
        out.append(BodiesSample(utc=utc, moonPosKm=tuple(round(v, 3) for v in moon_position(d)),
                                sunPosKm=tuple(round(v, 1) for v in sun),
                                moonQuat=(0.0, 0.0, round(math.sin(half), 6), round(math.cos(half), 6))))
    return BodiesResponse(samples=out)
