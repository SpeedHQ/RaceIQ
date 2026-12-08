# Test support

`@raceiq/test-support` (`packages/test-support/src/`) contains neutral reusable test-only
parsers, assertions, fixture loaders, and renderers. Packages declare it as a devDependency; it must not depend on game packages. It has no test entry points and must
not become a second production API.

## Domains

- `recordings/` — binary/session recording readers and recording metadata
  (`parse-dump.ts`, `udp.ts`, `session-frames.ts`, `fixtures.ts`).
- `laps/` — lap assertions and visualization helpers (`assertions.ts`,
  `visualizations.ts`, `svg.ts`).
- `tracks/` — segment rendering and accepted track-gap ledgers
  (`segment-svg.ts`, `known-gaps.ts`).
- `telemetry/` — telemetry catalog E2E support (`catalog-e2e.ts`).
- `motec/` — MoTeC `.ld` parsing and centerline reconstruction
  (`ld.ts`, `from-centerline.ts`).
- `data/` — recording-fixture materialization and seed fixture lists
  (`preload-recording-fixtures.ts` is a Bun preload listed in `raceiq.testPreloads`).
- Database isolation (`DATA_DIR`) lives in `@raceiq/backend-core/runtime/test-preload`.
- Game-specific readers and SDK fixtures live in each game's `test/support/`.
- Application assembly and persistence fixtures live in `apps/backend/test/support/`.

Recording parsers accept an explicit `RecordingGameSupport` port. Register only
the adapter under test; never initialize every game from neutral support.

Place support beside its owning domain, not in a generic catch-all directory.
Keep names specific enough to describe boundary
(`recordings/parse-dump.ts`, `telemetry/catalog-e2e.ts`, `tracks/segment-svg.ts`).
A helper belongs here when at least two tests share it or when it defines a stable
fixture/adapter boundary. Keep one-consumer setup in its test file.
Do not move immutable fixture data into support, and do not treat generated
`packages/test-fixtures/artifacts/` output as fixture source.
Immutable recordings, fixtures, and generated artifacts retain their root
`packages/test-fixtures/` paths regardless of test ownership.

When adding support:

1. Identify owning test domain and choose matching support directory.
2. Keep imports test-only; support must not alter production state or hide failures.
3. Reuse existing support before adding another parser, assertion, or renderer.
4. Keep cohesive support together; prefer splitting near 400 lines only at a real
   behavior seam, not as a blind line-count rule.
