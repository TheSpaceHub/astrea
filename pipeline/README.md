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
| 4 | `steps/04_horizons.py` | DEM | `out/horizons/<site-id>.json` skyline (Moon-fixed raycast, bilinear DEM). `"source": "lola"` or `"demo"`. `--copy-api` → `services/api/data/horizons/` (demo → `.../demo/`). Optional `_grid.json` |
| 5 | `steps/05_illumination.py` | PGDA average illumination / Earth visibility rasters (or your own from step 4) | `out/illumination.png`, `out/earth_visibility.png` |
| 6 | `steps/06_risk.py` | steps 3 and 5 (or synthetic) | `out/*_placeholder.png` + viability raster; `--publish` → `apps/web/public/layers`. Gates + weights match `packages/contracts/src/risk.ts` |
| 7 | `steps/07_publish.py` | `out/*` | copies to `apps/web/public/layers` (or uploads to the object store) and writes `manifest.json` |
| 8 | `steps/08_convert_gaia.py` | `catalog-gaia-dr3-tiny/` | `out/gaia/gaia-dr3-tiny-v1.bin` + metadata JSON, compact 3D star point cloud |
| 9 | `steps/09_moon_textures.py` | SVS CGI Moon Kit in `data/visualizacion de la luna/` (`lroc_color_poles_16k.tif`, `ldem_64_uint.tif`) | `apps/web/public/moon/` 8k/4k colour JPEG + relief (slope) PNG for the `/moon` globe |
| 12 | `steps/12_prepare_apollo17_assets.mjs` | LROC global maps + Apollo 17 NAC DTM + NASA SVS orthoimage/panorama | `apps/web/public/textures/apollo17/*` local and distant terrain LODs, albedo, reference panorama |

Already wired into step 1 (real elevation, every pixel is a height):

| Group | Data | Coverage | Resolution | Size |
|---|---|---|---|---|
| `dem_global` | SLDEM2015 (LOLA + Kaguya TC stereo), 32 tiles | 60°S to 60°N, simple cylindrical | 512 px/deg, about 59 m | 45 GB |
| `dem_global` | LOLA polar `LDEM_60N_60M`, `LDEM_60S_60M` | 60° to 90°, polar stereographic | 60 m | 3.9 GB |
| `dem_south_pole` | LOLA polar `LDEM_80S_20M`, `LDEM_85S_10M`, `LDEM_875S_5M` | 80°S, 85°S, 87.5°S to the pole | 20, 10, 5 m | 5.5 GB |

`python steps/01_download.py dem_south_pole` (or `dem_global`). Each DEM is a PDS `.IMG` plus a `.LBL`
label; open the `.LBL` with rasterio/GDAL. Units differ: SLDEM2015 is float32 kilometres, LOLA polar is
int16 with height in metres = DN × 0.5. Both are heights above a 1737.4 km sphere. GDAL's offset adds that
radius back, so for heights use `raw * scale` and ignore the offset.

The output contract is `LayerManifest` in `packages/contracts/src/schemas.ts`. A placeholder
`manifest.json` and `risk_placeholder.png` are already in `apps/web/public/layers`, so the
frontend can build the overlay before any real data exists.

Suggested order of work: step 5 and 6 from the ready-made PGDA rasters first (a real risk map in
hours), then height tiles for W2, then horizons for W3.

All polar rasters stay in south polar stereographic metres. Do not reproject to lat/lon: the
frontend converts with the manifest's `extentM`.

The Gaia catalog is a separate 3D point-cloud product, not a map layer. The prepared catalog
and its source descriptor are included under `data/gaia/`; the downloaded 197 MiB Gaia Sky
package stays in ignored `raw/gaia/`. Regenerate the checked-in data with
`python steps/08_convert_gaia.py --out data/gaia`. See `GAIA_DATA.md` for provenance and the
binary layout. The frontend does not consume this asset yet: `manifest.json` only describes
the existing raster layer types, so W2/W1 must wire the point cloud into the scene and deploy it.

## Apollo 17 surface assets

Run `node steps/12_prepare_apollo17_assets.mjs` to convert LROC global color and LOLA global
relief, crop the 5 m/pixel NAC DTM for Taurus–Littrow, and resample the NASA SVS NAC
orthomosaic onto that local mesh. It also publishes a 100 m distant LOD for the Taurus–Littrow
skyline and an Apollo 17 Station 1 panorama as a visual reference. The 442 MB DTM and source
images stay in ignored `raw/`. The global LDEM is only 4 px/degree (about 7.6 km/pixel) and is
for background/global use; the local scene uses NAC DTM heights and the orthomosaic color.
