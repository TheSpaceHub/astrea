# @lunar/catalog (W6)

Hand-curated data, validated against the contract when imported.

- `src/sites.json`: landing sites, 15 entries. Verified 2026-11-15 against primary sources (planetocentric, Mean Earth/Polar Axis, longitude east-positive):
  - Apollo 11–17: NASA NSSDC LRO-based table, https://nssdc.gsfc.nasa.gov/planetary/lunar/lunar_sites.html
  - Chang'e 3, 5, 6: LROC lander positions (lroc.asu.edu posts 724, 1172, 1374). Chang'e 4: CAS/NAOC reconstruction (LROC gives 45.457° S, 177.589° E, ~1.4 km away).
  - Chandrayaan-3: IAU/USGS Gazetteer "Statio Shiv Shakti" (feature 16272). SLIM: LROC post 1358 (JAXA: 13.31549° S, 25.24889° E).
  - IM-1: NASA LRO release (80.13° S, 1.44° E). Shackleton connecting ridge: illumination study site 89°28′ S, 136°40′ W (DLR / Acta Astronautica 2012).
  - `south-pole` stays `verified: false`: a convenience point 89.9° S (~3 km from the pole), not a mission site.
- `src/spacecraft.json`: vehicles. Seeded with two invented placeholders. Replace with real vehicles (dry mass, propellant mass, specific impulse) from official press kits and user guides.

`npm test` fails if an entry breaks the schema or an id repeats.
