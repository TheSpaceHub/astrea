#!/usr/bin/env bash
# Deploy this API to Google Cloud Run (the backup behind NEXT_PUBLIC_BACKUP_API_URL).
#
#   services/api/deploy-cloudrun.sh [service] [region]     (defaults: lunar-planner-api us-central1)
#
# The image needs two things from outside services/api, copied into the build context and removed
# again afterwards, whatever happens:
#   app/spacecraft.json  the spacecraft catalog (packages/catalog/src/spacecraft.json)
#   mapdata/             a low-resolution map pack for /mission/*: pipeline steps 12-15, the terrain
#                        rasters, the stride-10 skyline pack (step 15 --coarse 10) and the long-term
#                        map, all from pipeline/out (~850 MB). Missing files stop the deploy.
# Needs `gcloud auth login` and a project set.
set -euo pipefail
cd "$(dirname "$0")"
SERVICE="${1:-lunar-planner-api}"
REGION="${2:-us-central1}"
PIPE=../../pipeline
STRIDE=10
FILES=(
  steps/12_visibility.py steps/13_global_horizons.py steps/14_mission_window.py steps/15_prepare_horizons.py
  out/terrain/moon_terrain_32ppd.tif out/terrain/surface_32ppd.tif out/terrain/landable_fraction_32ppd.tif
  out/horizons_coarse_s$STRIDE/meta.json
  out/mission_window/long_term/long_term_20260101_6798.38d_s5.npy
  out/mission_window/long_term/long_term_20260101_6798.38d_s5.json
)
for f in "${FILES[@]}"; do
  [ -e "$PIPE/$f" ] || { echo "missing $PIPE/$f (the coarse pack: python pipeline/steps/15_prepare_horizons.py --coarse $STRIDE)" >&2; exit 1; }
done

trap 'rm -rf app/spacecraft.json mapdata' EXIT
cp ../../packages/catalog/src/spacecraft.json app/spacecraft.json
rm -rf mapdata
for f in "${FILES[@]}" out/horizons_coarse_s$STRIDE; do
  mkdir -p "mapdata/$(dirname "$f")"
  cp -cR "$PIPE/$f" "mapdata/$f" 2>/dev/null || cp -R "$PIPE/$f" "mapdata/$f"   # clone on APFS, copy elsewhere
done

# 4 GiB: each of the 2 workers peaks at ~1.4 GB on a stay map.
gcloud run deploy "$SERVICE" --source . --region "$REGION" --cpu 2 --memory 4Gi
