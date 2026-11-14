# Mock data (regenerated from DE440 physics)

Response fixtures were rebuilt with `services/api/tools_write_fixtures.py` so
`npm run dev` (no API URL) shows **real-shaped** numbers, not the old toy orbits.

## Ephemeris — Shackleton ridge (−89.45°, −137°), March 2027

| Field | Value | Why it makes sense |
|---|---|---|
| Samples | 59 (every 12 h for 30 days) | Request window |
| Horizon bins | 180 | Demo skyline (synthetic crater) |
| Sun at t0 | el ≈ −0.16°, **not visible** | Grazing / below terrain at south pole |
| Earth at t0 | el ≈ −6.7°, range ≈ 402 000 km | Near mean lunar distance |
| Mid-month Earth | el ≈ +5° | Libration brings Earth above the ridge sometimes |
| `sunlitFraction` | **0** | This window: Sun never clears the demo skyline |
| `earthVisibleFraction` | ~0.39 | Earth up ~40% of the samples |
| `nextEarthsetUtc` | 2027-03-19 | First Earth set in the window |

## Bodies — space scene (Earth-centred)

| Date | Moon distance | Sun distance | Note |
|---|---|---|---|
| 2027-03-01 | ~402 000 km | ~1.00 AU | Normal |
| 2027-03-04 | ~405 000 km | ~1.00 AU | Moon moves |
| 2027-03-07 | ~399 000 km | ~1.00 AU | |
| 2027-03-10 | ~389 000 km | ~1.00 AU | Closer in this stretch |

`moonQuat` changes every sample (tidal lock + libration). Use it when SpaceScene applies orientation.

## Trajectory — KSC → Shackleton (placeholder path)

| Field | Value | Why it makes sense |
|---|---|---|
| Departure → arrival | 2027-03-01 → 03-04 | 3-day coast placeholder |
| `moonPosAtArrivalKm` | same Moon as bodies on 03-04 (~405 000 km) | **Real DE440**, not a circle |
| `solver` | `placeholder` | Chord path until Lambert lands |
| Δv / propellant | 5.9 km/s → ~7200 kg | Above the placeholder lander’s tank |
| `feasible` | **false** | Intentional: rocket equation says “no” |

## How to regenerate

```bash
cd services/api
python tools_download_kernels.py   # if needed
python tools_write_fixtures.py
```
