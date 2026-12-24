# Outdated lap report UI plan

[Shared contract](outdated-lap-report-contract.md) owns the response shape (ORL-1), request matrix (ORL-2), replacement rule (ORL-3), client behaviour (ORL-5) and ORL-E scenarios. [Backend plan](outdated-lap-report-backend-plan.md) produces `outdated`.

## Scope

Show a saved lap report flagged `outdated: true` in the Analyse AI panel with a localized notice and a Regenerate action. Exclusions: no redesign of the panel, no change to the comparison panels or shared `AnalysisResultCard`/`AnalysisModalShell` behaviour for compare, no automatic regeneration, no display of version strings.

## Owned files

- `client/src/components/ai/AiPanel.tsx` (state, cached load, apply, render)
- New `client/src/components/ai/outdated-report-notice.tsx` (small presentational notice), only if `AiPanel.tsx` would otherwise duplicate the markup in summary and modal
- `client/messages/*.json` — all 16 locales (`de, en, es, fi, fr, hi, it, ja, ko, nl, pl, pt-BR, pt-PT, ru, uk, zh-CN`)
- `UNRELEASED.md` (user-visible entry under `### Fixes`, customer wording per `AGENTS.md`)
- New `playwright/tests/seeded/analyse/outdated-report.spec.ts`

## Tasks

| Task | Change | Acceptance |
| --- | --- | --- |
| ORL-U1 | Add `outdated?: boolean` to the cached-response type in `loadCachedAnalysis` and the shared `apply` payload; hold `reportOutdated` state set from `data.outdated === true`. Reset it with the other lap-scoped state (lap change effect, `clearAnalysis`, `clearAll`, `deleteAnalysis`) and set it to `false` when a streamed `result` is applied. | ORL-1, ORL-5 |
| ORL-U2 | When `analysis && reportOutdated`, render a notice inside the `AnalysisResultCard` children (above `AnalysisSummaryRow`) and at the top of the modal's analysis tab, each with a Regenerate button calling the existing `regenerateAnalysis`, disabled under the same `loading \|\| analysisDeleting` rule. Use existing tokens (`text-app-*`, status warning colours) and the `Button` component; do not change shared components used by compare. Keep the notice outside the `analysisRef` export area. | ORL-5 |
| ORL-U3 | Messages: add `aipanel_outdated_report` ("Generated from older lap evidence. Regenerate for an up-to-date report.") and reuse `label_regenerate` for the button. Translate into every locale. | ORL-5 |
| ORL-U4 | Seeded Playwright spec for ORL-E3 and ORL-E4. | ORL-E3, ORL-E4 |
| ORL-U5 | `UNRELEASED.md` `### Fixes` entry: saved lap reports remain visible after updates and can be regenerated. | — |

## Edge cases

| Case | Handling |
| --- | --- |
| Absent `outdated` | Treated as `false`; no notice. |
| Lap switched mid-request | Existing lap-scoped reset clears `reportOutdated`; a stale response for the previous lap is not applied differently than today. |
| Regenerate fails | `analysis` and `reportOutdated` are left as-is; existing error block shows; Retry issues a default POST, which the backend treats as a miss (ORL-2) and regenerates. |
| Regenerate succeeds | Streamed `result` replaces `analysis` and clears `reportOutdated`. |
| Run active on open | Existing status poll; final `cacheOnly` reload returns a current report. |
| Narrow panel / mobile | Notice wraps; Regenerate stays a reachable tap target (existing `Button` sizes). |
| Image export | Export captures the report only; notice is UI chrome outside `analysisRef`. |

## E2E scenarios (seeded Playwright, real backend)

Spec: `playwright/tests/seeded/analyse/outdated-report.spec.ts`, `test.describe.configure({ mode: "serial" })`. Use `getSeededLapTarget(request, "fm-2023")` and open the lap's replay route with `?ai=1` (the AI panel's open state is otherwise cookie-persisted). Seed the row with `createClient({ url: \`file:${resolve(runtime.seeded.dataDir, "app.db")}\` })` from `@libsql/client` (pattern from `playwright/tests/fresh-install/fresh-install.spec.ts`): `DELETE /api/laps/:id/analyse`, then insert a `lap_analyses` row with valid `AnalystOutputSchema` JSON, a distinctive verdict and `evidenceVersion: "0:e2e-outdated"`. Start a `node:http` OpenAI-compatible fixture upstream (same response shape as the route test fixture, verdict grounded with `[lap]`), save its URL through `PUT /api/settings` (`aiProvider: "openai-compatible"`, `aiModel: "fixture"`, `localEndpoint`), and restore the original settings, stop the fixture and delete the report in `finally`. Do not intercept RaceIQ `/api/laps/*/analyse` responses.

- **ORL-E3:** Open AI panel → outdated verdict visible in summary and modal, notice text visible. Click notice Regenerate → fixture verdict visible, notice gone, `POST ?cacheOnly=true` via `request` returns no `outdated`; reload page → new report, no notice.
- **ORL-E4:** Fixture returns HTTP 400 (a client error, so the provider does not retry). Click Regenerate → error state visible. Reload → outdated verdict and notice visible again.
- Control: a current report (generated through the fixture) shows no notice.

## Verification (main session, after freeze and backend landing)

```bash
bun run i18n:check-keys
bun run typecheck
bun run build   # compiled server for canonical E2E
PW_SERVER_SET=seeded bunx playwright test --config=playwright/playwright.config.ts --project=seeded-e2e playwright/tests/seeded/analyse/outdated-report.spec.ts
```

Also inspect the panel at desktop and phone widths once during the ORL-E3 run. Record outcomes in the contract's Verification results.
