# validation (W6)

Proof that our numbers are right: compare `/ephemeris` output with JPL Horizons for a few sites and dates.

```bash
# 1. Kernels for the API
cd services/api && python tools_download_kernels.py

# 2. Fetch Horizons reference tables (Sun + Earth, three sites, one day)
python validation/fetch_horizons.py

# 3. Compare (useTerrain=false; target well under 0.1°)
python validation/compare_horizons.py
```

Horizons is for validation only. Never call it from the running app.

Reference JSON lives in `validation/reference/` (generated, not required for the app to run).
