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
| 8 | `steps/08_convert_gaia.py` | `catalog-gaia-dr3-tiny/` | `out/gaia/gaia-dr3-tiny-v1.bin` + metadata JSON, compact 3D star point cloud |
| 9 | `steps/09_prepare_scene_textures.mjs` | NASA CGI Moon Kit TIFFs | browser Moon color/elevation maps |
| 10 | `steps/10_prepare_esqueleton_site.mjs` | Gaia Sky 8k Moon maps + Site 04 5 m DEM under `raw/` | `apps/web/public/textures/moon-site04/*` |
| 11 | `steps/11_publish_gaia_best.mjs` | `out/gaia/gaia-dr3-best-v1.*` | `apps/web/public/gaia/*` for `/explore` |
| 12 | `steps/12_prepare_apollo17_assets.mjs` | LROC color, LOLA global DEM, Apollo 17 NAC DTM | `apps/web/public/textures/apollo17/*` |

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

The Gaia catalog is a separate 3D point-cloud product, not a map layer. The tiny catalog and
its source descriptor remain under `data/gaia/`. To regenerate the newly supplied best catalog
and publish it for the viewer, run:

```
python steps/08_convert_gaia.py --source raw/catalog-gaia-dr3-best/catalog/gaia-dr3-best/particles --out out/gaia --output-prefix gaia-dr3-best-v1 --source-label "Gaia Sky gaia-dr3-best v1 / Gaia DR3 plus Hipparcos"
node steps/11_publish_gaia_best.mjs
```

Run `node steps/10_prepare_esqueleton_site.mjs` to prepare the Gaia Sky 8k Moon albedo,
height and normal maps and crop the supplied Site 04 elevation raster around its four ROI
centers. The `/explore` mesh uses that 5 m/pixel float DEM at `esqueleton-point`.

For Taurus–Littrow, run `node steps/12_prepare_apollo17_assets.mjs`. It converts the
available LROC 4k global color map and LOLA 4 px/degree height map. These global maps are
for background use; the DEM is about 7.6 km/pixel and cannot shape a local landscape. The
Apollo 17 label `raw/NAC_DTM_APOLLO17.LBL` describes a local 5 m/pixel DEM, but the image
it references (`raw/NAC_DTM_APOLLO17.TIF`) is not currently present. When that TIFF is
added, the same step crops a 4 km float32 terrain tile around the Apollo 17 landing site.
No high-resolution Apollo 17 surface mesh can be generated from the label alone.
