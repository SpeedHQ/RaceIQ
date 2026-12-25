# Outdated lap report contract

[UI plan](outdated-lap-report-ui-plan.md) · [Backend plan](outdated-lap-report-backend-plan.md)

## Problem

Saved single-lap AI reports are written with `evidenceVersion: lapEvidenceVersion` (`packages/assistant/src/ai/lap-evidence.ts`). `generateLapAnalysis` (`packages/assistant/src/ai/generate-lap-analysis.ts`, cache block ~L140-160) serves a saved row only when its `evidenceVersion` equals the current constant. Every evidence-version bump therefore turns every saved report into a cache miss: `?cacheOnly=true` returns `analysis: null`, and the user's saved report disappears from the Analyse panel even though the row is still in `lap_analyses`.

Scope: `POST /api/laps/:id/analyse` read paths, the Analyse AI panel (`client/src/components/ai/AiPanel.tsx`), and how lap/compare chat consume saved lap reports. No database migration, no automatic regeneration, no change to comparison-input analyses (`/api/laps/:id1/compare/:id2/inputs-analyse`, separate cache), no change to the stored row format or to `lapEvidenceVersion` itself.

## Definitions

- **Current report:** a `lap_analyses` row for the lap whose `analysis` text passes `sanitizeAnalystOutput(row.analysis, setupContext, { requireMatchingProvenance: true })` and whose parsed `evidenceVersion === lapEvidenceVersion`.
- **Outdated report:** a row that passes the same sanitization but whose `evidenceVersion` differs from `lapEvidenceVersion`, including a missing `evidenceVersion` (rows written before the field existed) and a version string not produced by this build (for example after a downgrade). Versions are compared by string equality only; there is no ordering.
- **Miss:** no row, or a row that fails JSON parsing or `AnalystOutputSchema` validation. Malformed rows are never served, current or outdated.
- Setup provenance mismatch is **not** a miss. As today, `sanitizeAnalystOutput` with `requireMatchingProvenance` replaces `setup` with `[]` and stamps current provenance; the rest of the report is served. This applies identically to current and outdated reports.

## Requirements

- **ORL-1 (response shape):** The JSON success body of `POST /api/laps/:id/analyse` (the `LapAnalysisResult` type exported from `packages/assistant/src/ai/generate-lap-analysis.ts` and re-exported by `apps/backend/src/ai/generate-lap-analysis.ts`) gains one optional field:

  | Field | Type | Required | Semantics |
  | --- | --- | --- | --- |
  | `analysis` | `string \| null` | yes | Unchanged. Sanitized report JSON text. For an outdated report this is the sanitized stored report, including its original `evidenceVersion`. |
  | `cached` | `boolean` | yes | Unchanged meaning: `true` when the body is a saved report. `true` for both current and outdated reports. |
  | `outdated` | `boolean` | no | Present and `true` only when the served report is outdated. Absent for current reports, misses, generated results, preflight results and errors. Consumers treat absent as `false`. The server never emits `outdated: false`. |
  | `usage` | `AnalysisUsage` | no | Unchanged. For an outdated report: the stored row's tokens, cost, duration and model (the run that produced it). |
  | `cornerFracs`, `hasTune` | unchanged | yes | Computed from the current lap, as today. |
  | `error` | `string` | no | Unchanged; error bodies never carry `outdated`. |

  The NDJSON `result` event emitted by regeneration streams never carries `outdated`; a freshly generated report is always current.

- **ORL-2 (request matrix):** Behaviour of `POST /api/laps/:id/analyse` (`apps/backend/src/routes/laps/analysis-routes.ts`) by saved-row state:

  | Request | Current report | Outdated report | Miss |
  | --- | --- | --- | --- |
  | `?cacheOnly=true` (with or without `regenerate`) | 200 JSON, `cached: true` | 200 JSON, `cached: true`, `outdated: true` | 200 JSON, `analysis: null`, `cached: false` |
  | no query (default "Analyse lap" / Retry) | 200 JSON, `cached: true`, no model call | treated as a miss: preflight, then NDJSON generation stream; success replaces the row | preflight, then NDJSON generation stream |
  | `?regenerate=true` | bypass cache: preflight, then stream | same | same |

  `cacheOnly` never starts a model call, never reserves an analysis run, and never deletes or rewrites the row. Preflight (`{ regenerate: true, cacheOnly: true, preflight: true }`) is unchanged and never reads the cache. Lap-not-found (404) and other preflight errors (400) are unchanged. An active run still returns `409 { status: "active" }`. `GET /api/laps/:id/analyse/status` and `DELETE /api/laps/:id/analyse` are unchanged; DELETE removes current and outdated rows alike.

  The in-process `generateLapAnalysis(lapId, options)` service follows the same rules: it returns `outdated: true` only when `options.cacheOnly` is set and `options.regenerate` is not; with neither flag (as used by the `generate_lap_analysis` tool with `regenerate: false`) an outdated row is a miss and generation proceeds.

- **ORL-3 (replacement):** A successful regeneration upserts the row via the existing `saveAnalysis` path with `evidenceVersion: lapEvidenceVersion`; the next `cacheOnly` read returns a current report without `outdated`. A failed regeneration (provider error, invalid or ungrounded model output, stream error) leaves the outdated row untouched, so a later `cacheOnly` read still returns it with `outdated: true`.

- **ORL-4 (AI context):** An outdated report is not grounded evidence for the current evidence pipeline and is never supplied to models as such.
  - Lap chat (`apps/backend/src/routes/laps/chat-routes.ts`, POST `/api/laps/:id/chat`): the system prompt includes the saved report only when it is a current report; an outdated report is omitted exactly as if no report existed.
  - `get_lap_analysis` tool (`packages/assistant/src/mastra/tools/lap-analysis.ts`, used by lap chat, compare chat and compare engineer): for an outdated row returns `available: false`, `error: "Cached analysis is outdated"`, and a `readable` text telling the model the saved report was generated from older lap evidence and must not be used for lap-specific claims. `model` is included as for other unavailable rows.
  - `generate_lap_analysis` tool: unchanged call (`generateLapAnalysis(lapId, { regenerate })`); per ORL-2 an outdated row is a miss, so a call generates and replaces it. Existing agent instructions governing when that tool is called are unchanged.
  - Chat clear (`DELETE /api/laps/:id/chat?keepAnalysis=true`) keeps the row regardless of version, as today.

- **ORL-5 (client behaviour):** The Analyse AI panel renders an outdated report exactly like a current one (summary row, modal tabs, corner highlights, setup tab, usage) plus a localized notice stating it was generated from older lap evidence, with a Regenerate action that issues `?regenerate=true`. On successful regeneration the notice disappears and the new report replaces the old one. On failure the existing error state is shown; the outdated report and its notice remain available after reload. Current reports show no notice. Comparison panels are unaffected.

## Examples

Outdated report, `POST /api/laps/42/analyse?cacheOnly=true`:

```json
{
  "analysis": "{\"verdict\":\"Lost 0.4s in T3 braking\",\"pace\":[],\"handling\":[],\"corners\":[],\"technique\":[],\"setup\":[],\"evidenceVersion\":\"4:3:7\",\"setupProvenance\":{\"gameId\":\"fm-2023\",\"gameVersion\":null,\"carModel\":\"...\",\"carVersion\":null,\"trackName\":\"...\",\"setupVersion\":null,\"lapId\":42}}",
  "cached": true,
  "outdated": true,
  "usage": { "inputTokens": 5120, "outputTokens": 900, "costUsd": 0, "durationMs": 41000, "model": "qwen3" },
  "cornerFracs": [{ "label": "T1", "startFrac": 0.08, "endFrac": 0.12 }],
  "hasTune": false
}
```

Current report, same request: identical shape without `outdated`. Miss: `{ "analysis": null, "cached": false, "cornerFracs": [...], "hasTune": false }`.

## Edge cases

| Case | Expected | Handling owner |
| --- | --- | --- |
| Row has no `evidenceVersion` (legacy) | Outdated | Backend (ORL-2 comparison is `!==`) |
| Row version newer than build (downgrade) | Outdated | Backend |
| Row JSON malformed / schema-invalid | Miss, never served | Backend (unchanged) |
| Provenance mismatch | Served (current or outdated) with `setup: []` | Backend (unchanged sanitizer) |
| Default POST (no query) with outdated row | Generates and replaces; never returns the outdated row | Backend route condition |
| Regenerate fails | Outdated row retained; UI shows error, reload shows outdated report again | Backend (no write on failure), UI |
| Run already active when panel opens | Status poll, then `cacheOnly` reload returns the new current report | Existing flow |
| Lap switched while a `cacheOnly` request is pending | Notice state is lap-scoped and reset with the analysis | UI |
| Lap deleted | Row cascades away; 404 as today | Unchanged |

## End-to-end evidence

Run real RaceIQ routes and SQLite. Control only the upstream model (an OpenAI-compatible fixture server configured through real settings) and the stored row's `evidenceVersion` (written directly to the isolated database). Page-level interception of RaceIQ API responses does not count as evidence. The main session records commands and actual results here.

- **ORL-E1 (ORL-1/2/3, backend route + real DB):** In `apps/backend/test/integration/routes/lap-analysis-route.test.ts`, insert a session/lap, configure the fixture upstream, generate a report, then rewrite the row's `evidenceVersion` (and separately strip it) in the test database. `?cacheOnly=true` returns the report with `cached: true, outdated: true` and the original usage. Default POST performs exactly one upstream call and streams a `result` without `outdated`. Subsequent `cacheOnly` returns the new report without `outdated`. With the upstream returning an error, `?regenerate=true` streams an `error` and the outdated row is still served by `cacheOnly`. A malformed row returns `analysis: null`. No upstream call occurs on any `cacheOnly` request.
- **ORL-E2 (ORL-4, chat routes + tools):** Save an outdated report for a fixture lap. POST lap chat and assert the system prompt/instructions contain no part of the outdated verdict; with a current report they do (existing `chat-route-context.test.ts` pattern). `get_lap_analysis` returns `available: false` with `error: "Cached analysis is outdated"` for the outdated row and `available: true` for a current row.
- **ORL-E3 (ORL-5, seeded Playwright, real backend):** Delete the seeded FM lap's report via API, insert an outdated row directly into the seeded server's `app.db`, open Analyse for the lap: the report summary and localized notice are visible; the modal shows the report. Point real settings at a fixture OpenAI-compatible upstream, click the notice's Regenerate: a new verdict replaces the old one and the notice disappears; reload keeps the new report without notice. Restore settings and delete the row afterwards.
- **ORL-E4 (ORL-3/5 failure path, seeded Playwright):** With an outdated row and the fixture upstream returning HTTP 400 (no provider retries), click Regenerate: the error state appears; reload shows the outdated report and notice again.

## Verification results

Run by the main session and an independent checker on the final change set:

- `bun run typecheck`: 43/43 tasks pass.
- Lint: clean.
- `bun run i18n:check-keys`: complete; `aipanel_outdated_report` present in all 16 locales.
- `bun test packages/tooling-release/test/unit/changelog.test.ts --timeout 60000`: 13 pass.
- `bun test apps/backend/test/ai apps/backend/test/routes`: 419 pass (ORL-E1, ORL-E2).
- `bun test --timeout 60000 apps/backend/test/integration/routes/lap-analysis-route.test.ts` (rerun after tightening ORL-E1 to assert that the default POST performs exactly one generation, i.e. the same upstream request count as the initial generation; one generation issues two upstream chat-completion requests): 13 pass, 0 fail.
- `PW_SERVER_SET=seeded bunx playwright test --config=playwright/playwright.config.ts --project=seeded-e2e playwright/tests/seeded/analyse/outdated-report.spec.ts`: 3 passed in both the orchestrator run and the independent checker run (ORL-E3, ORL-E4); the checker reviewed desktop and phone-width screenshots of the notice.
