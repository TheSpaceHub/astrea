# Mock data for checking relative positions

Regenerated with DE440 (`tools_write_fixtures.py`). Default UI site: **Apollo 11**.

## How to check

1. `npm run dev` → http://localhost:3000  
2. Stay on **Apollo 11** (default).  
3. **Home:** grey = Moon, blue = Earth (origin), yellow = Sun direction. Slider moves time. Panel shows surface az/el.  
4. **Explore → Start:** drag to look. **Green** = north (az 0°), **red** = east (az 90°). Yellow disc = Sun, blue = Earth — match the HUD az/el.

## Ephemeris fixture (Apollo 11, 2027-03-15, no terrain)

| | Azimuth | Elevation | Visible |
|---|---|---|---|
| **Sun** | ~89.3° (almost due east) | ~+18.7° | yes |
| **Earth** | ~255.7° | ~+61.7° | yes |

- Earth high in the sky all day (near side) — expected.  
- Sun up in this window (`sunlitFraction` = 1).  
- Earth range ~ lunar distance (~400 000 km).

## Bodies fixture

Moon distance ~390–405 000 km across samples; Sun ~1 AU. Slider on Home should move the grey Moon.

## Trajectory

Still placeholder path; `moonPosAtArrivalKm` is the real DE440 Moon.
