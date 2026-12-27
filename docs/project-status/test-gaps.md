# Test Coverage Gaps

Track confirmed, unresolved gaps in behavioral coverage. This is not a general testing wishlist or a list of skipped tests. Passing tests do not prove behavior listed here.

Each entry must name the missing behavior, evidence or blocker, coverage that remains, and concrete acceptance criteria for closing the gap. Remove an entry once those criteria are exercised successfully; implementation history belongs in version control.

## AC Evo valid-session telemetry reuse

**Missing coverage:** Seeded browser coverage for AC Evo session review reusing base aligned telemetry across sector/view interactions and requesting higher-resolution telemetry only for a selected detail range.

**Evidence and blocker:** The AC Evo seed in `packages/test-support/src/data/seed-db-options.ts` uses `session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz`. Import produces four invalid laps:

- Partial-start lap: `start/end positions too far apart`.
- Two laps: `track limits`.
- Final lap: `incomplete`.

None qualifies for `/api/laps/review`. Other checked-in AC Evo recordings also yielded no valid complete laps during investigation. Do not bypass validity filtering or relabel invalid telemetry to satisfy the test.

**Existing coverage:** [`analyse-route.test.tsx`](../../packages/session-analyse/test/unit/analyse-route.test.tsx) verifies invalid-session status, exclusion from the default review selection, and the toolbar's invalid-lap mark for explicitly opened AC Evo laps. [`journey.spec.ts`](../../apps/e2e/tests/smoke/journey.spec.ts) covers the return from a lap to session review with F1 25. [`session-debrief.test.tsx`](../../packages/session-analyse/test/unit/session-debrief.test.tsx) covers base-telemetry reuse and [`session-coaching.test.tsx`](../../packages/session-analyse/test/unit/session-coaching.test.tsx) covers detail-range requests with ACC. None of these establishes AC Evo telemetry reuse.

**Close when:**

1. Add a real AC Evo recording containing a valid complete lap with replayable telemetry to the seed.
2. Add an active AC Evo telemetry-reuse scenario asserting the review-selected lap IDs, `step: 1` base requests, absence of semantic-telemetry requests across interactions, and bounded `step: 0.1` detail requests.
3. Run the focused seeded browser spec successfully, retaining invalid-session coverage against an all-invalid recording.

```sh
cd playwright
E2E_SERVER_MODE=dev PW_SERVER_SET=seeded bunx playwright test \
  --project=seeded-analyse tests/seeded/analyse/states.spec.ts --workers=1
```
