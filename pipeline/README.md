# pipeline (W4)

Offline Python scripts that turn NASA elevation data into small static files the website reads.
Nothing here runs in production. Run on a laptop or a notebook service, publish the outputs.

```
raw/      downloads (git-ignored)
out/      generated files (git-ignored)
steps/    one script per step, run in order
```

| Step | Script | Input | Output |
|---|---|---|---|
| 1 | `steps/01_download.py` | `downloads` in `sources.json` | `raw/*` (resumable; `--list` shows sizes, pass an id or group to fetch just that) |
| 2 | `steps/02_height_tiles.py` | LOLA polar DEM | `out/elevation/...` 16-bit PNG height tiles + global low-res heightmap |
| 3 | `steps/03_slope.py` | DEM | `out/slope.png` |
| 4 | `steps/04_horizons.py` | DEM | `out/horizons/<site-id>.json` skyline (azDeg[], elDeg[]) per catalog site, plus a coarse grid |
| 5 | `steps/05_illumination.py` | PGDA average illumination / Earth visibility rasters (or your own from step 4) | `out/illumination.png`, `out/earth_visibility.png` |
| 6 | `steps/06_risk.py` | steps 3 and 5 | `out/risk.png` = one score from sunlight, Earth visibility and slope |
| 7 | `steps/07_publish.py` | `out/*` | copies to `apps/web/public/layers` (or uploads to the object store) and writes `manifest.json` |

Already wired into step 1: `wac_cshade`, the LROC WAC colour shaded relief (topographic map) of the
whole Moon at 100 m/px, as 10 GeoTIFF tiles (about 14 GB). Eight tiles cover 60°S to 60°N in a simple lat/lon grid;
the two polar tiles (60° to 90°) are polar stereographic. Fetch it with `python steps/01_download.py wac_cshade`.

The output contract is `LayerManifest` in `packages/contracts/src/schemas.ts`. A placeholder
`manifest.json` and `risk_placeholder.png` are already in `apps/web/public/layers`, so the
frontend can build the overlay before any real data exists.

Suggested order of work: step 5 and 6 from the ready-made PGDA rasters first (a real risk map in
hours), then height tiles for W2, then horizons for W3.

All polar rasters stay in south polar stereographic metres. Do not reproject to lat/lon: the
frontend converts with the manifest's `extentM`.
