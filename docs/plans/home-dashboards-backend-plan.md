# Home dashboards backend plan

[Contract](home-dashboards-contract.md); sibling [UI plan](home-dashboards-ui-plan.md).

| Task | Deliverable | Owner and write scope | Needs |
|---|---|---|---|
| B0 | Contract types in `packages/shared/racing/sessions/dashboard.ts` | Coordinator, then handed to B1 | none |
| B1 | Reducer, SQL, route names, tests (H5) | Backend agent: `dashboard.ts`, `packages/backend-core/db/dashboard-*.ts`, `apps/backend/src/routes/dashboard-routes.ts`, `apps/backend/test/**/dashboard*` | B0 |
| B2 | E2, E3 | Coordinator | B1, UI plan U3 |

Edge cases:

- Dirty or unpublished summaries: use the same published/dirty split as the existing totals so numbers never double count (H5).
- Unknown track length: excluded from distance, not counted as zero-length evidence (H3).
- Personal best ties: an equal time is not a new PB (H5).
- `isPersonalBest`: the all-time history statement also returns the holder of each track or route and car best, so recent sessions need no extra statement. Ties go to the earlier session start, then the lower session id, then the earlier lap. Faster invalid or non-pace laps never count (H5, E3).
- Free-roam `isPersonalBest`: SQL lists each run and flags it for its own route. The shared reducer lists whole visits, so it flags a visit by the route of its best lap; the two are tested separately (H5, E3).
- Missing or stale `lap_metrics`: compute through the existing batch store, which caches the result (H5).
- No schema change is expected. If one is needed, stop and report.
