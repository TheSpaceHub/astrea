#!/usr/bin/env bash
# Deploy this API to Google Cloud Run (the backup behind NEXT_PUBLIC_BACKUP_API_URL).
#
#   services/api/deploy-cloudrun.sh [service] [region]     (defaults: lunar-planner-api us-central1)
#
# The image needs the spacecraft catalog, which lives outside services/api; it is copied in for the
# build and removed again afterwards, whatever happens. Needs `gcloud auth login` and a project set.
set -euo pipefail
cd "$(dirname "$0")"
SERVICE="${1:-lunar-planner-api}"
REGION="${2:-us-central1}"
cp ../../packages/catalog/src/spacecraft.json app/spacecraft.json
trap 'rm -f app/spacecraft.json' EXIT
gcloud run deploy "$SERVICE" --source . --region "$REGION"
