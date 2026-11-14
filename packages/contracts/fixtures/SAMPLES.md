# Mock fixtures vs live windows

## Mock (`npm run dev` without API)

Fixed **Apollo 11**, March 2027, 12 h steps (~59 samples). Date slider works inside that window only.

## Live (any site, up to ~10 years)

```bash
cd services/api && uvicorn app.main:app --reload --port 8000
# apps/web/.env.local:
# NEXT_PUBLIC_API_URL=http://localhost:8000
```

In the UI: pick a site, then **1 month / 1 year / 10 years** (or custom from–to). The step auto-raises if you’d exceed ~4000 samples (API hard cap 5000). Slider then scrubs that window; Moon + Sun/Earth az/el move together.
