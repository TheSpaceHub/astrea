# validation (W6)

Proof that our numbers are right: compare `/ephemeris` output with JPL Horizons for a few sites and dates.

1. Query Horizons (`GET https://ssd.jpl.nasa.gov/api/horizons.api`, docs: https://ssd-api.jpl.nasa.gov/doc/horizons.html)
   for the Sun and for Earth as seen from a topocentric site on the Moon; save the tables in `validation/reference/`.
2. Call our API for the same site and times.
3. Report the largest azimuth and elevation differences. Target: well under 0.1 degrees without terrain.

Horizons is for validation only. Never call it from the running app.
