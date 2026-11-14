# Gaia DR3 tiny catalog (W4)

## Source

- Dataset: Gaia Sky `gaia-dr3-tiny`, version 3
- Description: 2,552,302 stars, Gaia DR3 with strict parallax-error cuts plus Hipparcos stars
- Gaia Sky dataset page: <https://gaiasky.space/resources/datasets/>
- Dataset metadata: `raw/gaia/catalog-gaia-dr3-tiny/dataset.json`
- Epoch: 2016 (from `dataset.json`)
- Downloaded package size: about 197 MiB

The original 197 MiB Gaia Sky package stays under `pipeline/raw/gaia/catalog-gaia-dr3-tiny/`
and is ignored by Git. The compact processed catalog is included in the project at
`pipeline/data/gaia/`; its `source-dataset.json` preserves the downloaded source descriptor.

## Format and integration boundary

The package contains Gaia Sky's custom big-endian octree catalog format:

- `catalog/gaia-dr3-tiny/metadata.bin`
- `catalog/gaia-dr3-tiny/particles/particles_*.bin`

It is not CSV, FITS, GeoTIFF, or an image texture. The Gaia Sky metadata file describes its
octree; the particle files store Gaia Sky records in internal units. The documented record
format is versioned, so a converter must identify and validate the particle-file version,
decode its fields, convert the coordinates to a documented web coordinate/unit convention,
and emit a size-bounded web format. Do not treat raw bytes as XYZ triples.

Run `python steps/08_convert_gaia.py --out data/gaia` from `pipeline/` to decode the v3 records
and regenerate the checked-in `pipeline/data/gaia/gaia-dr3-tiny-v1.bin` plus its JSON sidecar.
The compact LPST v1 format has a
16-byte little-endian header (`LPST`, version, record count) followed by fixed 28-byte records:
XYZ float32 in light-years, apparent magnitude float32, RGBA8, and Gaia source ID uint64.
Coordinates are right-handed equatorial: +X points to RA=0/Dec=0, +Y to RA=90/Dec=0, and +Z
to the north celestial pole. The input Gaia Sky axes are remapped and internal units converted
to light-years. Use `--limit 100000` for a small preview.

The existing `apps/web/public/layers/manifest.json` is for static PNG map layers only. It
cannot describe 3D star data. The original tiny conversion remains under
`pipeline/data/gaia/`; the larger best catalog is published separately under
`apps/web/public/gaia/` for the live Explore starfield.

## Gaia DR3 best catalog

The additional `raw/catalog-gaia-dr3-best/` data pack contains 646,400 Gaia DR3/Hipparcos
stars at epoch 2016. Convert it with the same versioned LPST decoder, using
`--output-prefix gaia-dr3-best-v1`, then publish it with
`pipeline/steps/11_publish_gaia_best.mjs`. `/explore` loads this browser binary and draws
stars through apparent magnitude 9; the smaller checked-in visible catalog is the loading
fallback. Keep the Gaia Sky/ESA/Gaia/DPAC attribution with redistributed data.

## Reproducibility

Source package URL: <https://repository.gaiasky.space/catalog/dr3/011-tiny/v03_20240423/index.html>.
Dataset catalog page: <https://gaiasky.space/resources/datasets/>. Credits in the Gaia Sky base
data include the Gaia Sky development team and ESA/Gaia/DPAC. Confirm the applicable reuse terms
before publishing the catalog outside this project. SHA-256 of the included converted binary:
`a7753c9a253965215ecb14693c0e8414b7b0a6e496804ef2ac279a3719dc76e3`.
