# Logbook pages: UI plan

Contract: [logbook-pages-contract.md](logbook-pages-contract.md). Can run in parallel with the [backend plan](logbook-pages-backend-plan.md), using contract-shaped fixtures until integration.

ADR: [Decision record](../adr/0026-driving-history-first-track-and-car-pages.md)

## Tasks

All new UI lives in `apps/client/src/components/logbook/`.

1. Pure derivation module for the contract's derived values.
2. Shared pieces: filmstrip, pace chart, detail lists, corner-colored track map.
3. Tracks: replace `TrackCircuits` in the circuits route. Free-roam, Time Attack and Sprints tabs stay above it for games that have them.
4. Cars: one logbook page fed by a small adapter per game, replacing the page switch in `routes/$gameid/cars.tsx`. Remove the old car pages, their dialogs and compare, with their unused messages.
5. Messages in every supported locale, responsive cases and release note.

## Wiring the mockup's controls

| Control | Action |
|---|---|
| Review best lap | Opens that lap in Analyse |
| Open track, "New to you" and "If you like" rows | Opens the track page |
| View setups | Opens Setups for that game; hidden where Setups is unsupported |
| View 3D model | Opens the model page; hidden when the car has no model |

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| No driving yet | Strip and detail are replaced by one line; "New to you" or makers follow | U3 |
| Search has no match | The mockup's message | U2 |
| No valid lap | "No valid lap yet"; review button hidden | U4 |
| One lap only | Chart shows the single marked point | U4 |
| No outline, photo, PI or spec for a game | That element is left out; no invented values | U5 |
| Driven track or car missing from the catalog | Shown by its resolved name | U5 |
| Imperial units | Existing unit formatters | U5 |
| Loading or request failure | Existing loading and error patterns | U3 |

## Acceptance and end-to-end checks

| ID | Criterion | Playwright scenario |
|---|---|---|
| U1 | Matches mockup 4a at 1440 px and 390 px | Same content in both, side-by-side screenshots reviewed |
| U2 | Strip selection and search work | Select a second item, search a match and a non-match |
| U3 | Empty, loading and error states | Fresh database; failed request |
| U4 | Best lap, gain, visits and chart follow the contract | Seeded visits with known laps, including invalid only |
| U5 | Every game renders with only the data it has | Open both pages for each game |
| U6 | Buttons reach their pages through TanStack Router | Click each control, check the URL and no reload |
| C1, C2 | Real backend integration | Seeded app, then switch game |

Extend `packages/cars-catalogue/test/e2e/` and the tracks-catalogue equivalent. Update existing specs that assert the old pages. Run focused specs, `bun run typecheck`, lint and `bun run screenshots` for the affected cases.

## Risks

- Forza's class and drivetrain filters, spec table, car detail dialog and compare are removed, as approved. Old `?compare=` links open the plain Cars page.
- Setup and guide counts leave the track list. They remain on each track's page.
