# Online cloud consent handoff contract

Status: implementation complete; isolated cross-repository browser E2E, focused Cloud API gates, and desktop checks passed. Full Cloud consent E2E remains blocked by a public leaderboard 404 response body that Playwright reports received but cannot read within 15 seconds. Production rollout remains blocked until the operator approves publication and aligns website documents with active API policy versions.

Desktop UI plan: [desktop consent handoff](online-cloud-consent-ui-plan.md)
Cloud website UI plan: [website consent UI](../../../../../projects/raceiq%20cloud/docs/plans/online-cloud-consent-ui-plan.md)
Cloud backend plan: [website consent backend](../../../../../projects/raceiq%20cloud/docs/plans/online-cloud-consent-backend-plan.md)

## Boundary and decisions

- The UI is a browser SPA served on loopback. It navigates the current tab to the Cloud website; no new tab or native app callback. No bearer token, refresh token, OAuth code, or account identifier crosses boundary.
- Canonical website: `https://raceiq.snazzie.space`; consent route `/flows/consent`; no legacy `/account?consent=required` alias. SPA adds one `browserReturnTo=<encoded absolute current URL>` when launching consent. After current acceptance is confirmed, Cloud redirects same tab to that URL. No `raceiq://` callback or app deep link.
- Existing `GET /api/v1/me/consent` and `PUT /api/v1/me/consent` remain authoritative. First-time account must explicitly accept current Terms and acknowledge Privacy through `PUT`. Until then, all authenticated Online endpoints return `CONSENT_REQUIRED`, except consent read/accept and account-deletion controls. Local/offline features and public browsing remain available. The desktop OAuth callback treats `CONSENT_REQUIRED` from the protected identity read as a consent handoff, not failed authentication or connected Online access; it opens the Cloud consent flow while preserving current app URL state. Returning from Cloud reloads local account state; protected Online activity proceeds only after consent is confirmed. A prior acceptance advances automatically to active policy versions through authenticated app use. Existing JSON shapes, bearer auth, exact current version validation on explicit `PUT`, and errors remain unchanged. API implementation: cloud `apps/raceiq/src/consent.rs`.
- Terms/privacy document links stay canonical `/tos` and `/privacy`; do not overload policy document URLs as acceptance routes. SPA uses fixed site acceptance URL, not service-provided `termsUrl`.
- If browser has no Cloud session, `/flows/consent` uses existing Discord OAuth and preserves validated `browserReturnTo` through OAuth. Once authenticated, website reads current consent and policy. A first-time account sees current terms/privacy links, an explicit accept control, and a **Delete my account** link beside it; successful explicit acceptance persists through `PUT`. An account with prior acceptance transparently advances to the active versions during its authenticated read/use; no new-version confirmation panel appears.
- If already current or advanced from a prior acceptance, website redirects to validated `browserReturnTo` without duplicate `PUT`. If no valid browser return target exists, show current accepted status.
- `browserReturnTo` is one bounded absolute HTTP(S) URL whose host is `localhost`, `127.0.0.1`, or `[::1]`; its origin must match the initiating page's `document.referrer` origin. Strip auth keys `access_token`, `refresh_token`, `token`, `code`, and `state` from query and fragment. Persist only validated target in session storage across OAuth; if referrer is absent/mismatched or target invalid, do not redirect. Cloud never redirects to arbitrary external hosts.
- Desktop SPA routes Settings as `?settings=<SectionId>` and onboarding as `/onboarding?welcome=true&step=<stepId>`; onboarding may also retain router-owned `redirect` query state. Preserve full same-origin URL through consent handoff. Allowed IDs come from `client/src/components/settings/navigation.ts` and `client/src/components/onboarding/OnboardingModal.tsx`; invalid IDs use each view's existing safe default.
- Example: `/flows/consent?browserReturnTo=http%3A%2F%2Flocalhost%3A3117%2F%3Fsettings%3Dgeneral` redirects same tab to `http://localhost:3117/?settings=general`. Wizard example: `http://localhost:3117/onboarding?welcome=true&step=online-permissions`.

- Live policy status observed 2026-10-24: public API and hosted `/tos` report deployed `terms-2026-10-12` and `privacy-2026-10-12`. Cloud source documents were revised on 2026-10-26 to draft versions `terms-2026-10-26` and `privacy-2026-10-26`; legal review/publication and effective dates are pending. The active API remains on 2026-10-12. Never activate or claim acceptance for draft versions in production without operator/legal publication approval. Isolated E2E MAY use the draft pair with throwaway API config/database solely to exercise integration; this is not legal approval or production evidence.
- Production ingress is defined by Cloud `cloudflared.docker.yml`: `/api`, `/api/*`, `/docs`, and `/healthz` use the Rust API; website paths, including `/flows/consent`, use the Bun website service directly. Consent HTML and browser return remain website-owned; do not add a Rust consent-page route.

## Operations and shapes

1. SPA-to-website navigation: current browser tab navigates to `GET https://raceiq.snazzie.space/flows/consent?browserReturnTo=<percent-encoded absolute loopback URL>`. Optional for direct website entry. No request body, headers, or desktop credentials. Browser handles Cloud authentication.
2. Website policy read: `GET /api/v1/me/consent`, `Authorization: Bearer <website Supabase access token>`. Existing response is `{ policy: { available: boolean, termsVersion: string | null, termsUrl: string | null, privacyVersion: string | null, privacyUrl: string | null }, currentAcceptance: { termsVersion: string, privacyVersion: string, acceptedAt: string } | null, accepted: boolean }`; cloud Rust serializes `current_acceptance` as `currentAcceptance` (`apps/raceiq/src/consent.rs:209-215`). If an older acceptance exists and current policy is active, this authenticated read advances the stored versions and timestamp to current versions. A missing acceptance remains missing.
3. Website acceptance: `PUT /api/v1/me/consent`, same bearer, JSON `{ termsVersion: string, privacyVersion: string }`. Exact current versions only. This remains required only for first acceptance. Success returns `{ termsVersion: string, privacyVersion: string, acceptedAt: string }`; cloud Rust returns `ConsentAcceptance` after commit (`apps/raceiq/src/consent.rs:278-335`). Invalid body returns 400 `INVALID_REQUEST`/`INVALID_CONSENT`; unauthenticated 401; blocked/deleted account 403; stale policy 409 `CONSENT_VERSION_MISMATCH`; unavailable policy 503 `CONSENT_POLICY_UNAVAILABLE`; internal failures 500. `GET` returns 401/403/500/503 as defined in the same source. No new endpoint or schema required.
4. Any authenticated Online feature request that encounters a changed policy advances only a pre-existing acceptance to the active policy pair before continuing. Requests with no prior acceptance remain blocked with `CONSENT_REQUIRED`, except consent and account deletion endpoints. `acceptedAt` records time of use-based advancement.

No pagination or ordering changes. Consent DB/API remain Cloud-owned. `GET` and consent-gated use now advance prior acceptance records; first-time acceptance remains explicit. Browser return reloads the SPA, which reads consent from its own authenticated local API state; website identity is never forwarded.

5. Website-to-SPA return: after API confirms current acceptance, Cloud redirects the same tab to validated `browserReturnTo`; there is no app callback. Target is bounded HTTP(S), loopback host only, and must match initiating `document.referrer` origin. Cloud accepts one value, stores only validated URL in same-tab `sessionStorage` across OAuth, strips auth query keys, and refuses redirect if referrer is absent/mismatched or value is malformed. No redirect before acceptance.

## Acceptance criteria

- CC-01: CTA navigates same tab to fixed HTTPS consent route with current absolute loopback URL; no local acceptance mutation; E2E-CC-1/8.
- CC-02: Consent page keeps validated return target through signed-out OAuth; sign-in alone does not accept a first-time account; E2E-CC-2.
- CC-03: First-time account must explicitly accept current Terms and acknowledge Privacy, or choose account deletion; every authenticated Online feature stays blocked until acceptance succeeds. Local/offline features and public browsing remain available. E2E-CC-2/14.
- CC-04: Prior acceptance advances to active versions on authenticated consent read or protected Online use without new confirmation; already-current acceptance is idempotent; explicit first acceptance still handles stale-version 409; E2E-CC-3/4/15.
- CC-05: API/policy unavailability leaves acceptance unchanged and blocks protected authenticated Online activity/redirect; unavailable or mismatched policy diagnostics are not rendered to users; E2E-CC-5/13.
- CC-06: Cloud never redirects to arbitrary external host; return URL is bounded, loopback-only, referrer-origin-bound, and has auth query keys stripped; E2E-CC-9.
- CC-07: SPA reload after browser return reads current consent from its own account; wrong website identity leaves gate active; E2E-CC-7.
- CC-08: Consent launch preserves current SPA origin/path/query/fragment through OAuth; first acceptance returns same tab to exact safe URL; E2E-CC-8.
- CC-09: Settings section and onboarding wizard step are URL-backed and restore after redirect; unknown section/step falls back safely; E2E-CC-8.
- CC-10: Malformed, external, mismatched, duplicate, or oversized return targets never redirect. A valid loopback target containing forbidden auth keys may redirect only after those keys are stripped from query and fragment; E2E-CC-9/10.
- CC-11: Secret stripping handles adjacent forbidden keys, mixed-case keys, and benign-first query-shaped fragments before any website request or OAuth redirect is constructed.
- CC-12: A new referrer-validated handoff replaces an abandoned cached target; OAuth continuation still rejects altered targets. Storage failure and OAuth cancellation never accept a first-time account or redirect unsafely.
- CC-13: Built website policy versions must match API versions before explicit first acceptance or automatic return. A mismatch causes no user-facing diagnostic, no acceptance update for first-time accounts, and no redirect.
- CC-14: First-time consent panel shows a working **Delete my account** control beside explicit policy acceptance; the delete action stays reachable when policy documents cannot be shown; deletion flow works without consent.
- CC-15: Existing acceptance transparently advances on authenticated `GET /api/v1/me/consent` and continued authenticated Online use; no action is needed beyond continued app use.
- CC-16: Revised Terms state that a user declining an update must discontinue using RaceIQ and may request account deletion without acceptance; Privacy Notice remains aligned; E2E-CC-16.

## Edge cases and handling

| Case | Required behavior | Criteria |
|---|---|---|
| Website session absent | Keep `/flows/consent` and validated browser return through OAuth; a first-time account must explicitly accept or choose deletion after sign-in. | CC-02, CC-03, CC-14 |
| Website identity differs from local SPA identity | Never transfer/equate identities; only website authenticated account gets acceptance. Reloaded SPA stays gated unless its own account reports accepted status. | CC-03, CC-07 |
| First-time desktop OAuth callback | Protected identity read returns `CONSENT_REQUIRED`; treat it as a consent handoff, preserve the app return URL, and keep protected features unavailable until Cloud confirms acceptance. Offline/local use remains available. | CC-03, CC-07 |
| Declining a revised policy | Stop using RaceIQ; account deletion route remains available without current acceptance and does not advance acceptance. | CC-14, CC-16 |
| Prior acceptance and policy revision | Authenticated consent GET or any protected Online request advances existing acceptance to active pair; no new confirmation panel. | CC-04, CC-15 |
| Policy changed between first-time read and submit | Preserve API 409; reload current policy and require fresh explicit confirmation. | CC-04 |
| API unavailable/policy missing | Keep acceptance unchanged; do not redirect or allow gated activity. Hide unavailable/mismatch diagnostics; leave deletion controls available. | CC-05, CC-13 |
| Hostile query/return URL | Accept only bounded loopback URL matching initial referrer origin; strip auth query keys; invalid target stays on consent page. | CC-06, CC-10 |
| Settings open | Preserve full absolute URL including `?settings=`; returned SPA restores Settings and section. | CC-08, CC-09 |
| Onboarding wizard open | Preserve full absolute URL including step and router redirect state; returned SPA restores wizard step. | CC-08, CC-09 |
| Direct web consent entry | No `browserReturnTo`; after first acceptance remain on page and show accepted status. | CC-10 |
| Browser closed before first acceptance | No Cloud acceptance change; SPA remains gated when reopened. | CC-03, CC-07 |
| Return referrer absent/mismatched | Reject automatic redirect; never reveal or use unverified target. | CC-06, CC-10 |
| Site/API policy mismatch | First-time acceptance remains blocked, no mismatch diagnostic is rendered, and no redirect occurs. Previously accepted users advance only when API policy is active. | CC-05, CC-13 |
| Adjacent or benign-first credential parameters | Sanitize a snapshot of all query keys and every query-shaped fragment before browser navigation; retain ordinary state. | CC-06, CC-11 |
| Abandoned handoff followed by a different route | Prefer a freshly referrer-validated target; use exact cached matching only for OAuth continuation. | CC-08, CC-12 |
| Browser storage unavailable or OAuth cancelled | Preserve first-acceptance requirement, keep delete route available, and never perform an unverified redirect. | CC-02, CC-03, CC-12, CC-14 |


## Shared E2E strategy and ownership

Use existing desktop Playwright Online suite and cloud real Rust API + website journey harness. The cloud scenario uses isolated SQLite, actual API process and browser/site build; only Supabase identity provider is fixture-controlled. Do not mock the application API or replace the website acceptance component.

- E2E-CC-1: Seed consent-required SPA state; click CTA; observe same-tab navigation to exact consent URL with full safe absolute return URL; assert local consent remains pending.
- E2E-CC-2: Start actual consent page from deterministic loopback SPA fixture with matching referrer; authenticate through OAuth fixture; assert first-time user remains unaccepted and sees current policies, explicit accept, and Delete my account. Verify desktop OAuth callback treats `CONSENT_REQUIRED` as a consent handoff, not connection success or failed sign-in; preserve app return state and block protected API features until acceptance. Verify private account features and personalized leaderboard data are blocked while public leaderboard page loads; the isolated fixture may return its normal empty-board 404, which must not be `CONSENT_REQUIRED`. Confirm and read back acceptance; verify personalized/private features then work; observe same-tab redirect only after API success.
- E2E-CC-3: Seed prior acceptance for active versions; GET consent and assert no write/duplicate update; visit consent route and assert same-tab redirect. Direct entry without return target shows accepted status.
- E2E-CC-4: Change policy between first-time read and submit; assert 409 refresh, no accepted record, refreshed policies, and fresh explicit confirmation required.
- E2E-CC-5: Stop actual API; assert no acceptance/redirect and no user-facing unavailable diagnostic. Disable API policy while site/API differ; assert no first acceptance/redirect and no unavailable diagnostic; restore and reload.
- E2E-CC-7: After same-tab redirect, actual SPA reload reads exact-current acceptance for its own account; mismatched website account leaves consent gate visible.
- E2E-CC-8: Open consent from Settings and in-progress onboarding; assert full URL including route state is preserved through OAuth and returned SPA renders same view/step.
- E2E-CC-9: Supply malformed, external, non-loopback, referrer-mismatched, duplicate and oversized return URLs; assert no redirect and remain on consent page. For otherwise-valid secret-bearing targets, assert only the sanitized URL is retained and used for OAuth and return.
- E2E-CC-10: Exercise adjacent, mixed-case, and benign-first fragment secrets; observe outgoing website/OAuth URLs and final return, with no secret value surviving.
- E2E-CC-11: Interrupt a handoff, launch from a different route, and finish first acceptance; assert return to the new route. Also exercise storage failure, OAuth cancellation/retry, and tampered callback target.
- E2E-CC-12: Configure actual API policy transition for a previously accepted account; authenticated GET must advance stored versions/timestamp with no PUT, and protected Online requests must proceed. A first-time account remains blocked from every protected Online endpoint until explicit acceptance.
- E2E-CC-13: Configure unavailable and built/API-mismatched policy for first-time and previously accepted accounts; assert no user-facing diagnostics, no first acceptance, no redirect, and protected Online activity stays blocked unless prior account can safely advance against active API policy. Assert Delete my account remains reachable and public browsing remains available.
- E2E-CC-14: In actual first-time consent panel, assert Delete my account control is adjacent to acceptance; navigate into existing owner deletion flow without any acceptance record. Repeat under unavailable/mismatched policy and assert delete action remains reachable.
- E2E-CC-15: Use real authenticated API requests after a policy revision; assert prior acceptance auto-advances once, timestamp reflects use, and repeated GET/protected requests remain idempotent. Assert first-time users receive `CONSENT_REQUIRED` on representative authenticated read and write endpoints.
- E2E-CC-16: Open current `/tos` and `/privacy`; assert revised policy wording says decline means discontinue use and account deletion remains available. Use first-time/deletion journey to reach `/user/deleteme` without recording acceptance.
- Final integration owner exercises actual localhost SPA and Cloud website/API in one browser journey, using production-equivalent split ingress and controlled external identity only. Validate first-time acceptance/deletion, revision auto-acceptance, refusal language, private account and personalized-feature gate, public browsing, Settings, onboarding, exact safe return, and different-account isolation. Record unavailable production auth/publication prerequisites.

E2E-CC-7 validates reload and local account refresh; Cloud harness exercises actual site/API with deterministic loopback destination and referrer. Do not replace Cloud API persistence or consent UI with mocks.

- Desktop owner runs E2E-CC-1 and E2E-CC-7/8/15; Cloud website owner runs E2E-CC-2 through E2E-CC-6 and E2E-CC-9 through E2E-CC-16. Both plans link shared scenarios; final integration exercises Cloud acceptance and local SPA reload.

## Executed integration evidence

- `bun run e2e:cloud-consent-spa` in the Cloud repository, with `RACEIQ_DESKTOP_REPO` and `RACEIQ_E2E_BROWSER_BINARY` set to the real desktop repository and its compiled browser server: passed Settings return, onboarding step return, and website/local-account isolation. The browser used the canonical HTTPS website origin through an owned local proxy; the real localhost SPA/backend, Bun static website, and Rust API ran with isolated data. Only the external identity provider was controlled. This covers CC-01, CC-03, and CC-07 through CC-09 across the actual integration.
- Focused Cloud API integration tests passed: `consent_gate_covers_identity_and_social_routes_and_exempts_account_controls` and `community_import_advances_existing_consent_but_never_creates_first_acceptance`.
- Cloud `bun run typecheck` passed. Desktop `bun run typecheck`, `bun run build`, and `bun test ./packages/online/test/fixtures/online-auth-smoke.ts` passed. Full desktop Playwright scenario: 6 tests passed with retries disabled, including consent callback and URL restoration.
- `bun run e2e:cloud-consent` did not pass: its real public leaderboard request returned 404 with `content-length: 52`, but Playwright `response.text()` did not resolve within 15 seconds. The harness recorded no request failure. CC-02 through CC-06 and CC-08 through CC-13 therefore remain incompletely verified by this broad suite; do not infer they passed from focused tests.
- No production deployment, live Discord sign-in, or legal-policy publication was performed. Draft policy versions remain pending legal review and operator publication.

## Dashboard consent and Community discovery follow-up

See the [UI plan](online-cloud-consent-ui-plan.md) and [backend plan](online-cloud-consent-backend-plan.md).

- A1: First-time dashboard sign-in preserves the initiating browser flow across explicit website consent. A browser without a website session signs in separately on the website. No credentials cross origins. `POST /api/auth/discord/finish` with the initiating cookie returns `202 {"status":"consent_required"}` after a successful exchange requiring consent. After website return, `{"afterConsent":true}` requests a fresh protected identity check using the original desktop session. This flag supplies no authorization. The dashboard grants access only to the verified original owner. Existing accepted accounts finish directly. Cancellation, expiry, replay and account mismatch never grant access.
- A2: `GET /api/online/leaderboard/tracks?gameId=<id>` lists the tracks with public Cloud boards and `GET /api/online/leaderboard/laps?gameId=<id>&trackId=<id>` lists their laps with the car of each lap. A game or track without boards returns an empty list. Missing selectors return 400; upstream failures return 503, not an empty catalogue. Reading a leaderboard does not authorize replay import.
- E2E-A1: Start with a fresh browser, dashboard and provider subject. Complete dashboard Discord authorization; confirm no dashboard session exists while consent is pending. Sign into the website if necessary, accept and return to the dashboard. Assert the original browser alone has a session. Repeat with existing acceptance and with cancellation, expiry, replay and a different subject; only the accepted same-owner cases succeed.
- E2E-A2: Publish a genuine lap to isolated Cloud. With no local laps, select the track on the Leaderboard page, import the lap and verify replay and original identity. An empty track has no public choices; changing tracks invalidates selection. Revoked sharing must still deny import.
