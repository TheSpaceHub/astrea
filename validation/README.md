# validation (W6)

Proof that our numbers are right: compare `/ephemeris` output with JPL Horizons for a few sites and dates.

```bash
# 1. Kernels for the API (DE440s — same family as modern Horizons)
cd services/api && python tools_download_kernels.py

# 2. Fetch Horizons reference tables (Sun + Earth, three sites, one day)
python validation/fetch_horizons.py

# 3. Compare (useTerrain=false; target well under 0.1°)
python validation/compare_horizons.py
```

Horizons is primarily for validation. The live API prefers local DE440 kernels; it
only calls Horizons if kernels cannot be loaded.

Reference JSON lives in `validation/reference/` (generated, not required for the app to run).
