# Online audit corrections: backend

Contract: [shared correction contract](online-audit-corrections-contract.md). UI: [UI plan](online-audit-corrections-ui-plan.md).

## Scope and ownership

- Desktop worker: `packages/online/server/{adapter,service,routes,auth-page}.ts`, related contracts only if required by existing internal types, targeted tests/fixtures, and desktop release notes. Also owns the desktop UI integration from the UI plan and `Cloud/scripts/e2e-cloud-consent-spa.ts` for cross-repo regression coverage.
- Cloud archive worker: `Cloud/apps/lap-processor/src/archive.ts`, directly affected archive callers/cleanup, archive regression fixtures, and Cloud changelog. Do not change unrelated retention scheduling or repair the broad retention suite.
- Coordinator: shared plans/contract, final gates and integration evidence. Workers do not run builds/tests/lint/formatters or modify shared plans.

## Implementation

1. F1: Reuse existing attempt/fencing and archive recovery patterns. Establish a deterministic stale-producer/successor fixture, then fence publication and cleanup by attempt ownership. Verify local/S3 lifecycle, quota/reservation cleanup, interrupted publication, and references to retained files.
2. F2: Restore exact permanent upload error classification ahead of generic HTTP mapping. Keep uncertain acceptance and transient errors on their existing retry path. Add a regression through real adapter/dispatcher storage, not merely a mapping assertion.
3. F3/F4: Reuse guarded ownership-claim logic for pending-consent recovery. Ensure the successful current login clears its sign-out barrier without permitting stale callback/token/account work. Cover first claim, existing owner mismatch, cancellation, restart and token refresh.
4. F5 backend: Return validated sanitized SPA URL with the transient marker defined by the contract; preserve callback host checks, CSP, no-store and secret handling. UI consumes marker independently; no new API or remote origin allowance.
5. Update applicable user-facing release notes once per repository. Desktop release notes describe net branch behavior, not separate fixes for defects introduced within this branch.

## Acceptance and verification

F1 maps to E1; F2 to E2; F3 to E3; F4 to E4; callback half of F5 to E5 in the shared contract. Every edge case and expected outcome is defined there. Run targeted archive and desktop Online tests, both repo typechecks, affected build gates, and actual E1–E5 application scenarios after workers finish. Existing failed retention suite is not a passing gate and is not silently repaired outside scope.

## Current verification

- F2/E2: Real adapter/dispatcher/SQLite conflict integration and focused adapter/dispatcher tests passed (38 tests across three files). The terminal row persists and repeated dispatch does not resend the conflict.
- F3/F4/E3/E4: Auth smoke passed after reproducing the missing owner claim before the fix. The final real browser integration also passed cancellation/relogin, consent acceptance, immutable owner persistence and backend restart with live credential-backed `/me` success. Existing auth smoke covers stale callback and mismatched-owner rejection.
- F5/E5: Callback route tests passed (11 tests). Final built desktop/Cloud browser integration passed exact Settings/onboarding return and referrer checks; see [UI evidence and limitations](online-audit-corrections-ui-plan.md#current-verification). The earlier `login_required` failure came from implicit legacy fixture setup; supported explicit no-login setup resolved it without changing production authentication semantics.
- F1/E1: Passed three real F1 recording/SQLite/archive scenarios: local takeover, failed-attempt retry, and S3 takeover (34 assertions). They verify successor ZIP checksum, parsed lap, reservation survival, and stale object cleanup. Three focused local/S3 cleanup tests also passed. Cloud workspace typecheck passed; existing website deprecation warnings remain.
- Astra's archive findings were corrected, including the final directory-sync caller. The subsequent local/S3 runtime tests and Cloud typecheck passed.
- Astra found no actionable production defects in F2–F6 or the opt-in isolated durable credential fixture. Final desktop build and all 37 affected typecheck tasks passed. Thirteen isolated platform tests passed.

## Remaining verification limitations

- The broader Cloud consent suite remains failed outside the corrected deletion scenario: public leaderboard 404 response-body stall. The earlier broad retention suite also timed out; neither is reported as passing.
- Production Discord, deployed S3 credentials and deployment were not exercised. S3 recovery now requires bucket-list permission.
- Existing dashboard `setup()` leaves the authentication-method row implicit; first owner claim can activate the legacy Discord fallback. The explicit no-login fixture uses the supported `disable()` operation. Changing that production setup policy is outside these six fixes.
