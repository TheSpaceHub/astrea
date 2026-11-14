"""Load spacecraft mass / Isp from the shared catalog (packages/catalog, also used by the web app).

Catalog lookup, first match wins:
  LUNAR_SPACECRAFT_CATALOG             explicit path
  <repo>/packages/catalog/src/...      when the API runs inside the monorepo
  services/api/data/spacecraft.json    bundled copy for standalone deploys; a test keeps it
                                       identical to the shared catalog
"""
from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass
from pathlib import Path

from ..models import MassOverrides
from .paths import API_ROOT, repo_root

BUNDLED_CATALOG = API_ROOT / "data" / "spacecraft.json"


def catalog_path() -> Path:
    env = os.environ.get("LUNAR_SPACECRAFT_CATALOG")
    if env:
        return Path(env)
    repo = repo_root()
    if repo is not None:
        shared = repo / "packages" / "catalog" / "src" / "spacecraft.json"
        if shared.is_file():
            return shared
    return BUNDLED_CATALOG

# Standard gravity for rocket equation (km/s²) so Δv in km/s matches propellant in kg.
G0_KM_S2 = 9.80665e-3


@dataclass(frozen=True)
class Spacecraft:
    id: str
    name: str
    dryMassKg: float
    propellantMassKg: float
    ispS: float
    maxThrustN: float | None = None


def load_spacecraft(spacecraft_id: str, overrides: MassOverrides | None = None) -> Spacecraft:
    entries = json.loads(catalog_path().read_text(encoding="utf-8"))
    raw = next((e for e in entries if e["id"] == spacecraft_id), None)
    if raw is None:
        raise ValueError(f"unknown spacecraftId: {spacecraft_id}")
    dry = float(raw["dryMassKg"])
    prop = float(raw["propellantMassKg"])
    isp = float(raw["ispS"])
    thrust = float(raw["maxThrustN"]) if raw.get("maxThrustN") is not None else None
    if overrides:
        if overrides.dryMassKg is not None:
            dry = overrides.dryMassKg
        if overrides.propellantMassKg is not None:
            prop = overrides.propellantMassKg
        if overrides.payloadMassKg is not None:
            dry = dry + overrides.payloadMassKg
    return Spacecraft(
        id=raw["id"],
        name=raw["name"],
        dryMassKg=dry,
        propellantMassKg=prop,
        ispS=isp,
        maxThrustN=thrust,
    )


def propellant_for_delta_v_km_s(craft: Spacecraft, delta_v_km_s: float) -> float:
    """Rocket equation: propellant used for a given Δv (impulsive, all stages lumped)."""
    if delta_v_km_s <= 0:
        return 0.0
    ve = craft.ispS * G0_KM_S2
    m0 = craft.dryMassKg + craft.propellantMassKg
    mf = m0 * math.exp(-delta_v_km_s / ve)
    return max(0.0, m0 - mf)


def max_delta_v_km_s(craft: Spacecraft) -> float:
    """Δv available if all propellant is burned."""
    m0 = craft.dryMassKg + craft.propellantMassKg
    mf = craft.dryMassKg
    if mf <= 0 or m0 <= mf:
        return 0.0
    return craft.ispS * G0_KM_S2 * math.log(m0 / mf)
