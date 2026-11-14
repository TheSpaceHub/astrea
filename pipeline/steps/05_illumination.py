"""Step 05: illumination + Earth visibility rasters.

TODO(W4): ingest PGDA average-illumination / Earth-visibility products (or build from
step 04 horizons + ephemeris). Until then, `06_risk.py` writes synthetic placeholders
for both layers so the web app has something to show.

    python steps/05_illumination.py
"""
from __future__ import annotations

raise SystemExit(
    "05_illumination.py: not wired to PGDA yet. "
    "Run steps/06_risk.py to generate illumination_placeholder.png and "
    "earth_visibility_placeholder.png for the UI."
)
