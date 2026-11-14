"""Terrain skyline loading and visibility."""
from app.models import Horizon
from app.core.terrain import is_visible, skyline_el_at_az


def test_skyline_interpolation_and_wrap():
    h = Horizon(azDeg=[0.0, 90.0, 180.0, 270.0], elDeg=[10.0, 20.0, 10.0, 0.0])
    assert abs(skyline_el_at_az(h, 45.0) - 15.0) < 1e-6
    # wrap 270 -> 0 (+360): 0 elev to 10
    assert abs(skyline_el_at_az(h, 315.0) - 5.0) < 1e-6


def test_visible_with_and_without_terrain():
    h = Horizon(azDeg=[0.0, 180.0], elDeg=[5.0, 5.0])
    assert is_visible(6.0, 0.0, h, use_terrain=True) is True
    assert is_visible(4.0, 0.0, h, use_terrain=True) is False
    assert is_visible(0.1, 0.0, None, use_terrain=True) is True
    assert is_visible(-0.1, 0.0, None, use_terrain=False) is False
