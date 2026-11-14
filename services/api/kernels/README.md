Put SPICE kernels here (not committed, see .gitignore). Download with:

```bash
cd services/api
python tools_download_kernels.py
```

Uses the **DE440s** short planetary SPK plus DE440 lunar orientation — the same
modern JPL family Horizons serves for recent dates (DE441 is the integrated
sibling; differences at the milli-degree level for our use).

| File | Role |
|---|---|
| `de440s.bsp` | Sun / Earth / Moon (short span, ~32 MB) |
| `moon_pa_de440_200625.bpc` | Lunar principal-axis orientation |
| `moon_de440_250416.tf` | Frame definitions (`MOON_ME`, …) |
| `pck00011.tpc` | Planetary constants |

Base URL: https://naif.jpl.nasa.gov/pub/naif/generic_kernels

`/ephemeris` auto-downloads these on first use if missing. If that fails, it
falls back to the JPL Horizons HTTP API.
