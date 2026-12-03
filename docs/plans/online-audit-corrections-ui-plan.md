# Online audit corrections: UI

Contract: [shared correction contract](online-audit-corrections-contract.md). Backend: [backend plan](online-audit-corrections-backend-plan.md).

## Scope and ownership

- Desktop worker: existing Online hook/host integration and consent-return helper, minimal root integration if needed, and cross-repo `Cloud/scripts/e2e-cloud-consent-spa.ts`. This worker also owns desktop backend changes, avoiding competing edits.
- Cloud website worker: `Cloud/apps/account-website/src/ui/AccountApp.tsx`, deletion-mode browser coverage in the existing website/consent harness. Do not modify the cross-repo SPA harness or Cloud changelog; archive worker owns the shared Cloud changelog and receives the deletion bullet through coordinator messaging.
- Coordinator: shared contract, plans, final real browser verification. Cloud API consent semantics and existing local edits are preserved.

## Implementation

1. F5: Consume the agreed marker only after the real SPA document commits on its original origin. Remove marker using existing URL/navigation conventions, preserve Settings/onboarding query/fragment, then use the existing sanitized consent URL helper. Support split SPA/API ports without trusting the callback server origin. Preserve OAuth popup behavior and fail-closed remote referrer validation. Reject external/malformed returns, strip secrets, and prevent redirect loops.
2. Extend cross-repo browser coverage to commit an interactive provider-origin page before OAuth callback. Existing immediate-redirect-only fixtures are insufficient evidence for the referrer bug.
3. F6: Make deletion-mode page-level sign-in choose `/user/deleteme`; retain safe account and leaderboard return handling. Extend existing browser harness with signed-out deletion sign-in, authenticated deletion controls without acceptance, and hostile return URL coverage.
4. Report release-note wording for F6 to the Cloud archive owner; do not concurrently edit changelog.

## Acceptance and verification

F5 maps to E5 and F6 to E6 in the shared contract. F3/F4 also require the completed real browser consent return in E3/E4; the desktop owner extends the same harness rather than adding a parallel fake app. UI work may use contract-conforming provider fixtures while backend fixes proceed; final proof uses real SPA/backend, website and Cloud API.

Run affected UI/typecheck/build gates and E3–E6 after implementation. Record exact route/referrer/owner and consent observations, not merely page loads. No production login, desktop control, policy publication or deployment.

## Current verification

- F6/E6: Passed the real browser deletion OAuth scenario in `bun --no-env-file run e2e:cloud-consent`. The signed-out deletion page returned to deletion controls without acceptance, including hostile return input. The same scenario failed before the fix by returning to `/account` and then consent.
- The broader consent command remains failed: its later existing public leaderboard request returned 404 and response-body handling stalled. This is not evidence that the full suite passed.
- F3–F5/E3–E5: Passed `RACEIQ_DESKTOP_REPO=/Users/acoop/orca/workspaces/RaceIQ/online RACEIQ_E2E_BROWSER_BINARY=/Users/acoop/orca/workspaces/RaceIQ/online/dist/raceiq bun --no-env-file scripts/e2e-cloud-consent-spa.ts` from Cloud. The real built SPA/backend, Cloud website/API, and interactive controlled provider verified cancellation followed by first acceptance, exact Settings/onboarding return with matching referrer, owner persistence, live credential refresh after backend restart, and account isolation.
- The harness uses explicit no-login dashboard setup and an opt-in durable test credential file. Production authentication fallback and OS credential storage are unchanged. The temporary credential file is removed during teardown.
- The same-tab system flow was exercised; the existing UI popup launcher and split SPA/backend-origin matrix were not separately browser-driven. Route/security tests and Astra review supplement that integration evidence.
- Desktop build and all 37 affected typecheck tasks passed after the final fixture changes. Cloud typecheck passed with existing deprecation warnings. Astra reported no actionable production defects in F2–F6.

## Follow-up verification

The [authorized remaining corrections](online-audit-corrections-contract.md#authorized-remaining-corrections) add R1 and R3 verification on the existing browser surfaces. No redesign or new UI behavior is requested.

- R1 reuses the full Cloud consent suite rather than replacing its public/personalized leaderboard and account flows with mocks.
- R3 removes the explicit `disable()` workaround from the test initializer after real `setup()` persists the intended method. The compiled desktop/Cloud consent scenario must still pass first-owner claim and live restart authentication.
- `ConsentStallFix` owns Cloud consent script changes; `DashboardAuthModeFix` owns the desktop initializer change. The coordinator owns browser execution and final evidence, after the genuine backend dependencies are ready.

Follow-up browser verification is pending.
