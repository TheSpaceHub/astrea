"""Terrain skyline loading and angular visibility."""
from app.models import Horizon
from app.core.angular import is_body_visible, semi_diameter_deg
from app.core.terrain import skyline_el_at_az


def test_skyline_interpolation_and_wrap():
    h = Horizon(azDeg=[0.0, 90.0, 180.0, 270.0], elDeg=[10.0, 20.0, 10.0, 0.0])
    assert abs(skyline_el_at_az(h, 45.0) - 15.0) < 1e-6
    assert abs(skyline_el_at_az(h, 315.0) - 5.0) < 1e-6


def test_limb_visibility_uses_semi_diameter():
    h = Horizon(azDeg=[0.0, 180.0], elDeg=[5.0, 5.0])
    semi = semi_diameter_deg(695_700.0, 1.5e8)  # ~0.27°
    # Center well below ridge → still hidden even with limb
    assert is_body_visible(5.0 - semi - 0.05, 0.0, 1.5e8, "sun", h, use_terrain=True) is False
    # Center just below ridge by less than semi → upper limb clears
    assert is_body_visible(5.0 - semi + 0.01, 0.0, 1.5e8, "sun", h, use_terrain=True) is True
    # Below geometric horizon but upper limb above 0°
    assert is_body_visible(-0.1, 0.0, 1.5e8, "sun", None, use_terrain=False) is True
