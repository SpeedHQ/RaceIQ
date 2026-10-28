# Online audit corrections contract

Scope: fix the six findings from the Astra audit without changing unrelated behavior or existing uncommitted work. Implementation targets are the current RaceIQ `Snazzie/online` working tree and `/Users/acoop/orca/projects/raceiq cloud` working `main`, not the temporary remote-main audit snapshot. No deployment, policy publication, commits, or checkpoints are authorized.

Plans: [backend](online-audit-corrections-backend-plan.md), [UI](online-audit-corrections-ui-plan.md). Existing consent semantics remain authoritative in the [consent contract](online-cloud-consent-contract.md). The coordinator owns this contract and integration verification. The existing Cloud working tree already has protected identity consent gating; preserve it.

## Agreed boundaries

- Keep all existing API request/response shapes, authentication, consent policy versions, and deletion exemptions. No new public endpoint or database schema is required.
- Upload HTTP errors retain their semantic error codes before generic status mapping. A known permanent ownership/identity rejection settles the local upload once; transient failures and uncertain acceptance retain existing reconciliation and idempotency behavior. Cloud's `409 { "error": { "code": "LAP_OWNER_CONFLICT", ... } }` maps to local `lap_owner_conflict`, not `policy_changed`.
- A completed OAuth exchange may retain a local consent-pending session but never bypass immutable installation ownership. Successful guarded ownership verification must precede connected/authorized state, including after consent, restart, cancellation, and delayed responses. Cancellation or explicit sign-out must still invalidate older work. A newer successful OAuth attempt must clear only its own sign-out barrier.
- Consent handoff must navigate from a committed document on the original SPA origin, so the existing Cloud referrer-origin check remains effective. The callback returns to the already validated, sanitized original SPA URL with transient query marker `onlineConsent=required`. The SPA removes the marker before navigating the same tab to the canonical consent URL using the existing safe-return helper. The return URL must contain the original path/query/fragment, not the marker. No token, OAuth code/state, or account ID crosses this boundary. Preserve current OAuth popup behavior; do not add popup/opener trust or weaken origin validation.
- Cloud deletion-mode OAuth returns to `/user/deleteme`. Account and existing validated leaderboard returns retain their current behavior; an arbitrary external `returnTo` never overrides the safe destination.
- Archive output and cleanup belong to the producing attempt. An expired worker cannot overwrite/delete a successor's committed archive or release its reservation. Retained DB references must continue to resolve to verified bytes. Preserve crash recovery, storage quotas, local/S3 behavior, and existing valid archives.

## Acceptance criteria and end-to-end scenarios

| ID | Observable acceptance | Scenario: setup → action → expected result |
|---|---|---|
| F1 | Successor archive and its reservation survive stale producer cleanup. | E1: Isolated real SQLite and recording files; pause A after archive output begins, transfer lease to B, publish B, resume A. Assert referenced ZIP remains readable/valid and original lap can be imported. Also fail A before publication with no successor: only A-owned artifacts are removed; retry succeeds. |
| F2 | Permanent upload conflict becomes one durable rejection, not repeated reservations. | E2: Real desktop dispatcher/storage with isolated HTTP rejection fixture matching Cloud schema; dispatch eligible winner twice. Assert terminal result after first conflict and no second transport. Exercise transient 5xx and accepted-upload reconciliation to preserve retry behavior. |
| F3 | Consent return verifies/claims immutable local owner before access. | E3: Real desktop service/worker and Cloud API with isolated data; first OAuth gets `CONSENT_REQUIRED`, accept on Cloud, refresh. Assert owner matches authenticated identity before upload authorization. Existing different owner must reject; cancellation while claim is pending must not commit. |
| F4 | Cancel → new OAuth → consent acceptance recovers without another sign-in. | E4: Cancel initial attempt, complete a new first-time login, accept consent, reload SPA. Assert connected account and owner; repeat after backend restart. A stale cancelled callback and explicit sign-out still cannot restore access. |
| F5 | Interactive OAuth preserves verified same-tab consent return. | E5: Existing cross-repo browser harness with actual SPA/backend, built Cloud website/API and controlled external identity. Commit a provider-origin document before redirecting to desktop callback. Start from Settings and onboarding, accept consent, assert exact sanitized return and restored route. Assert mismatched/external target rejection and no marker loop or auth secrets. |
| F6 | Deletion-mode page-level sign-in returns to deletion controls. | E6: Existing Cloud browser harness, signed out at `/user/deleteme`; click page-level Discord sign-in, complete controlled OAuth, assert final deletion route and controls with no acceptance. Account and safe leaderboard return behavior remain unchanged; external return input remains rejected. |

E1–E6 must execute after implementation; focused regression tests/typechecks/builds supplement them. Use existing harnesses and real app integrations, with isolated fixtures only for external identity/network rejection and deterministic concurrency control. Record actual outcomes and limitations; no planned or skipped scenario counts as passed. The coordinator owns final cross-repository verification. Production Discord login and deployment remain outside scope.

## Execution outcome

The six corrections have targeted passing runtime evidence. See [backend results and remaining limitations](online-audit-corrections-backend-plan.md#current-verification) and [browser results and remaining limitations](online-audit-corrections-ui-plan.md#current-verification). Both repository typechecks passed; the final desktop build passed. Astra reviewed the corrections and the isolated credential fixture. No deployment or agent-issued commit was performed.

This is not a full-suite qualification: the broader Cloud consent and retention commands have separately documented failures, and production identity/storage permissions were not tested.
