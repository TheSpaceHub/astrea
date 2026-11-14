"""Rocket equation + catalog load."""
from app.core.spacecraft import load_spacecraft, max_delta_v_km_s, propellant_for_delta_v_km_s
from app.models import MassOverrides


def test_load_placeholder_lander():
    c = load_spacecraft("placeholder-lander")
    assert c.dryMassKg == 2000
    assert c.propellantMassKg == 6000
    assert max_delta_v_km_s(c) > 4.0  # Isp 320 s, mass ratio 4 → ~4.35 km/s


def test_payload_override_increases_dry_mass():
    c = load_spacecraft("placeholder-lander", MassOverrides(payloadMassKg=500))
    assert c.dryMassKg == 2500


def test_propellant_for_dv_within_tank():
    c = load_spacecraft("placeholder-lander")
    used = propellant_for_delta_v_km_s(c, 3.0)
    assert 0 < used < c.propellantMassKg
