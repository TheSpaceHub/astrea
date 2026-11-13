# @lunar/catalog (W6)

Hand-curated data, validated against the contract when imported.

- `src/sites.json`: landing sites. Seeded with 15 entries, coordinates typed from memory: **all `verified: false`**. Check each against a primary source, then flip the flag.
- `src/spacecraft.json`: vehicles. Seeded with two invented placeholders. Replace with real vehicles (dry mass, propellant mass, specific impulse) from official press kits and user guides.

`npm test` fails if an entry breaks the schema or an id repeats.
