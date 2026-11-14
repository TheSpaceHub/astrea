Put SPICE kernels here (not committed, see .gitignore). Download with:

```bash
cd services/api
python tools_download_kernels.py
```

Base URL: https://naif.jpl.nasa.gov/pub/naif/generic_kernels

Needed (matched DE421 set used by Skyfield `MOON_ME_DE421`):

| File | Role |
|---|---|
| `de421.bsp` | Planetary ephemeris (Sun, Earth, Moon) |
| `moon_pa_de421_1900-2050.bpc` | Lunar principal-axis orientation |
| `moon_080317.tf` | Frame definitions (`MOON_ME`, `MOON_PA`, …) |
| `pck00010.tpc` | Planetary constants (radii) |

Skyfield also writes small timescale files (`delaunay.txt`, leap-second data) into this folder on first run.
