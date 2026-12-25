# Outdated lap report backend plan

[Shared contract](outdated-lap-report-contract.md) owns the response shape, request matrix, AI-context rule, ORL acceptance IDs and ORL-E scenarios. [UI plan](outdated-lap-report-ui-plan.md) consumes ORL-1.

## Scope

Serve sanitized saved lap reports whose `evidenceVersion` differs from `lapEvidenceVersion` on `cacheOnly` reads with `outdated: true`; keep them out of model grounding. Exclusions: no migration, no change to `lapEvidenceVersion`, stored row format, comparison-input analyses, preflight, status or DELETE routes.

## Owned files

- `packages/assistant/src/ai/generate-lap-analysis.ts` (cache block, `LapAnalysisResult`)
- `apps/backend/src/routes/laps/analysis-routes.ts` (non-regenerate return condition)
- `apps/backend/src/routes/laps/chat-routes.ts` (system-prompt report selection)
- `packages/assistant/src/mastra/tools/lap-analysis.ts` (`parseCachedLapAnalysis` / `get_lap_analysis`)
- Tests: `apps/backend/test/unit/ai/tools/generate-lap-analysis.test.ts`, `apps/backend/test/integration/routes/lap-analysis-route.test.ts`, `apps/backend/test/unit/ai/tools/lap-analysis-tool.test.ts`, `apps/backend/test/integration/ai/chat/chat-route-context.test.ts`

## Tasks

| Task | Change | Acceptance |
| --- | --- | --- |
| ORL-B1 | Add `outdated?: boolean` to `LapAnalysisResult`. In the `!options.regenerate` cache block, keep the sanitize step; if it succeeds and the version matches, return as today. If it succeeds, the version differs and `options.cacheOnly` is set, return the same body plus `outdated: true` (stored usage, current `cornerFracs`/`hasTune`). Otherwise fall through exactly as today (cacheOnly → `analysis: null`; no flag → generation). | ORL-1, ORL-2; ORL-E1 |
| ORL-B2 | In `analysisRoutes` POST, return the cache read when `cacheOnly` or when `cached.cached && !cached.outdated`; an outdated read on a default POST proceeds to preflight and the stream. Stream `result` event payload unchanged (no `outdated`). | ORL-2, ORL-3; ORL-E1 |
| ORL-B3 | Introduce one shared predicate for "current report" next to `lapEvidenceVersion` (for example `isCurrentLapReport(report)` in `packages/assistant/src/ai/lap-evidence.ts`) and use it in ORL-B1, ORL-B4 and ORL-B5 so the version rule lives in one place. | ORL-2, ORL-4 |
| ORL-B4 | `chat-routes.ts`: set `analysisJson` only when sanitization succeeds and the report is current; outdated reports are omitted from `buildChatSystemPrompt` as if absent. | ORL-4; ORL-E2 |
| ORL-B5 | `get_lap_analysis`: after a successful parse with lap context, return `available: false`, `error: "Cached analysis is outdated"`, `model: row.model`, and a readable telling the model the saved report was generated from older lap evidence and must not be used for lap-specific claims. `generate_lap_analysis` parses generator output without context; leave it unchanged (generation only returns current reports). | ORL-4; ORL-E2 |
| ORL-B6 | Tests (see below); update existing fixtures that save version-less rows and expect them to feed chat or the tool, by stamping `evidenceVersion: lapEvidenceVersion`. | All |

## Edge cases

| Case | Handling |
| --- | --- |
| Missing `evidenceVersion` | Predicate compares with `===`; `undefined` is outdated. |
| Downgrade (unknown newer version) | Outdated; no ordering logic. |
| Malformed / schema-invalid row | Sanitize fails before the version check: miss everywhere, unchanged. |
| Provenance mismatch | Sanitizer already empties `setup`; served as current or outdated per version. |
| `generate_lap_analysis(regenerate: false)` with outdated row | `generateLapAnalysis(id, { regenerate: false })` has no `cacheOnly`, so outdated is a miss and generation replaces the row. |
| Regeneration fails | `saveAnalysis` runs only after validated output; outdated row untouched (existing behaviour, now asserted). |
| Default POST races an active run | Existing `beginAnalysisRun` 409 unchanged. |

## Tests and E2E

- Unit (`generate-lap-analysis.test.ts`, existing `makeDeps`): outdated cached row with `cacheOnly` → `cached: true, outdated: true`, zero generate calls, stored usage; same row with `{}` → generation runs and saves; current row → no `outdated` key; version-less row → outdated; malformed row with `cacheOnly` → `analysis: null`, no `outdated`.
- ORL-E1 (route + real SQLite, `lap-analysis-route.test.ts`, extend the existing `POST /api/laps/:id/analyse` fixture-upstream pattern): generate a report, rewrite the stored row's `evidenceVersion` with `db.update(lapAnalyses)` (and once with the field removed), then assert the contract ORL-E1 sequence including upstream request counts, the failing-upstream regenerate retaining the row, and the malformed-row miss.
- ORL-E2 (`chat-route-context.test.ts` and `lap-analysis-tool.test.ts`): outdated report absent from lap-chat instructions and `get_lap_analysis` unavailable with the contract error; current report still included/available.

## Verification (main session, after freeze)

```bash
bun test apps/backend/test/unit/ai/tools/generate-lap-analysis.test.ts apps/backend/test/integration/routes/lap-analysis-route.test.ts apps/backend/test/unit/ai/tools/lap-analysis-tool.test.ts apps/backend/test/integration/ai/chat/chat-route-context.test.ts
bun run typecheck
```

Then run the shared seeded scenarios ORL-E3/ORL-E4 from the [UI plan](outdated-lap-report-ui-plan.md) after both sides land. Record outcomes in the contract's Verification results.
