# Rules

These exist so that six people can work for 48 hours without blocking each other.

1. **Stay in your folder.** You may edit only the folders you own (README.md table). Need a
   change elsewhere? Ask the owner, or open a small PR and tag them.

2. **The contract is the only shared thing.** `packages/contracts` defines every payload, unit
   and coordinate frame. To change it: post the proposed change in the team chat, get a thumbs-up
   from every affected owner, then change in ONE pull request: `src/schemas.ts`,
   `services/api/app/models.py`, and the fixtures (`python tools_write_fixtures.py` from
   `services/api`). CI fails if the three disagree. Adding an optional field is cheap; renaming
   or removing one is expensive, so avoid it.

3. **Units and frames come from `packages/contracts/CONVENTIONS.md`.** Degrees, east-positive
   longitude, UTC ISO strings ending in `Z`, km in space, metres on the surface. Never convert
   by hand: use the helpers in `conventions.ts`.

4. **Build against mocks, not against people.** The frontend runs entirely on fixtures when
   `NEXT_PUBLIC_API_URL` is empty. Never wait for someone else's module to be finished.

5. **Packages are pure.** `scene3d` and `firstperson` export React components that take props.
   No fetching, no global state, no importing each other, no reading `process.env`.
   Wiring happens only in `apps/web`.

6. **Keep the signatures.** Every stub has a fixed function signature or props interface.
   Replace the inside, not the outside. If the outside must change, that is a contract change
   (rule 2).

7. **No big files in git.** Nothing over 5 MB. Raw downloads live in `pipeline/raw/`, outputs in
   `pipeline/out/` (both ignored). Publishable outputs go to `apps/web/public/layers` if small,
   otherwise to the object store, and are always listed in `manifest.json`.

8. **Branches.** `main` always builds and deploys. Work on `w<number>/<short-topic>`
   (for example `w2/moon-textures`), open a PR, merge when CI is green. Merge small and often:
   at least every few hours. Do not keep a branch alive overnight.

9. **New dependencies.** Add them to your own package only (`npm install <pkg> -w @lunar/<name>`).
   Tell the team before adding anything heavy or anything that changes `three`, `react` or `next`
   versions: those must stay identical across packages.

10. **Label what is fake.** Placeholder numbers must be visibly labelled in code (`PLACEHOLDER`)
    and, where a user could see them, in the UI. Unverified catalog entries keep
    `"verified": false`.
