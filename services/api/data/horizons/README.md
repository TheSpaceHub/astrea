# Terrain skylines

| Path | Meaning |
|---|---|
| `*.json` here (root) | Real LOLA skylines (`"source": "lola"`) from `pipeline/steps/04_horizons.py --copy-api` |
| `demo/*.json` | Synthetic crater only — UI/dev fallback, not science |

The API prefers `source: lola` over demo when both match a site.
