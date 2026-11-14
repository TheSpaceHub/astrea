# Conventions

| Thing | Convention |
|---|---|
| Time | ISO 8601 UTC string ending in `Z`, e.g. `2027-03-01T00:00:00Z`. No local time, no Julian dates in payloads. |
| Angles | Degrees in every payload. Radians only inside your own maths. |
| Lunar coordinates | Selenographic latitude/longitude in the Moon mean-Earth/polar-axis frame (MOON_ME). Longitude east-positive, -180..180. |
| Moon radius | 1737.4 km reference sphere. Elevations are metres above it. |
| Earth coordinates | Geodetic latitude/longitude, east-positive. |
| Azimuth | Degrees clockwise from local north through east, 0..360. |
| Elevation | Degrees above the ideal local horizontal plane (body centre). The terrain skyline is reported separately in `horizon`. |
| `visible` | Upper limb of the apparent disk above the terrain skyline at that azimuth (above 0° if `useTerrain` is false or no skyline). Uses IAU radii for Sun/Earth angular semi-diameter. |
| Space positions | km, Earth-centred inertial J2000 (`ECI_J2000`). |
| Surface positions | metres, local East-North-Up at the site. |
| Polar map rasters | South polar stereographic, metres, true scale at the pole, same projection as the LOLA polar grids. |
| JSON keys | camelCase with the unit as suffix: `latDeg`, `rangeKm`, `tS`, `ispS`, `dryMassKg`. |

## three.js axes

| Scene | Scale | Mapping | Helper |
|---|---|---|---|
| Space scene | 1 unit = 1000 km | ECI (x, y, z) -> three (x, z, -y), so Y is up (north) | `eciToScene` |
| Surface scene | 1 unit = 1 m | ENU (e, n, u) -> three (e, u, -n), so Y is up and -Z is north | `enuToScene` |

Other helpers in `src/conventions.ts`: `azElToEnu`, `latLonToMoonFixed`.

## Changing the contract

See CONTRIBUTING.md rule 2. Files that must change together:
`src/schemas.ts`, `services/api/app/models.py`, `fixtures/*.json`.
