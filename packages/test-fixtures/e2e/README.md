# End-to-end tests

`packages/test-fixtures/e2e/` exercises complete recording-backed flows: ingest captured game data,
parse it through adapters and pipelines, persist results, and validate outputs.
These tests cross domain boundaries and are not substitutes for focused unit or
integration coverage.

## Layout and inputs

- Root recording suites cover FM 2023, F1 2025, iRacing, and UDP capture flows.
- `ac-evo/` and `acc/` hold game-specific recording suites.
- `output/` holds committed or generated visual output used by E2E checks.
- Telemetry catalog inventory and contract checks are integration tests under
  `apps/backend/test/telemetry/catalog/`, outside recording E2E coverage.

Recording inputs remain under `packages/test-fixtures/artifacts/` (for example,
`packages/test-fixtures/artifacts/sessions/`). `packages/test-fixtures/fixtures/` contains small immutable
deterministic inputs. `packages/test-fixtures/ai-fixtures/` is reserved for AI eval data. Artifacts
are generated or captured outputs; they are not fixtures and must not be described
as having moved when only test code is reorganized.

## Commands

Run recording E2E suites through the dedicated manifest:

```sh
bun run test:e2e:recordings
```

For focused iteration, run a path directly:

```sh
bun test test/e2e --timeout 30000
bun test test/telemetry/catalog --timeout 30000
```

Run standard discovered coverage with `bun run test`. Use a focused path while
iterating; run E2E only when recording, adapter, pipeline, persistence, or output
behavior is involved. Captured recordings may be absent in a fresh checkout, so
suites that require optional artifacts should skip with a clear reason rather than
silently use production data.

## Placement rules

1. Put a test in `e2e/` when it proves an end-to-end recording or output contract.
2. Keep game-specific cases below `e2e/<game>/`; keep cross-game catalog cases in
   `telemetry/catalog/`.
3. Put reusable readers, assertions, and renderers in matching `test/support/`
   domains; keep one-consumer helpers local to their test.
4. Keep input paths stable under `packages/test-fixtures/artifacts/`; never generate artifacts in
   `packages/test-fixtures/fixtures/`.
5. Prefer splitting files near 400 lines only at real behavior seams. Line count
   alone is not a reason to split a cohesive recording scenario.
