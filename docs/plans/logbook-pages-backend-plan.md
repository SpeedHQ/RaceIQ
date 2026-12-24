# Logbook pages: backend plan

Contract: [logbook-pages-contract.md](logbook-pages-contract.md). Can run in parallel with the [UI plan](logbook-pages-ui-plan.md).

ADR: [Decision record](../adr/0026-driving-history-first-track-and-car-pages.md)

## Tasks

1. Use the shared response types in `packages/shared/racing/laps/logbook.ts`.
2. Add one read query in `packages/backend-core/db/` joining `sessions` and `laps`, left joining `timeAttackRuns`.
3. Add and register the `/api/logbook` route, typed through `AppType` for Hono RPC.
4. Add `cornerCount` to every game branch of `/api/tracks` in `packages/tracks-catalogue/server/catalog-routes.ts`.

5. Add `year`, `make` and `model` to Forza rows of `/api/cars` in `packages/cars-catalogue/server/car-routes.ts`.

No schema change or migration.

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| Imported or rival session (`ownership` not `mine`) | Excluded in SQL | B2 |
| Session with no completed laps | Omitted | B2 |
| Only invalid laps | Returned with `valid: false`; the UI shows no best time | B1 |
| Time attack or sprint laps | Excluded | B2 |
| Track without mapped corners | `cornerCount: null` | B4 |

## Acceptance and end-to-end checks

| ID | Criterion | Scenario |
|---|---|---|
| B1 | Visits, order and laps match the contract | Seed two visits, request the running app, compare the body |
| B2 | Excluded sessions and laps never appear | Seed a rival session, an empty session and a time attack run |
| B3 | Missing or invalid game returns 400 | Request without `X-Game-Id` |
| B4 | `cornerCount` is right or `null` | Spa in Forza returns 19; Fujimi Kaido returns `null` |

Run the new integration tests, then `bun run typecheck`. Completion also needs the shared Playwright scenarios in the UI plan.
