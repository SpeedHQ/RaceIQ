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
- F3–F5: Implementation and cross-repository verification remain pending.
