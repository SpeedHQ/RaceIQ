# Test layout and fixtures

`@raceiq/test-fixtures` holds shared test-only data: committed fixtures, AI-eval
inputs, recording artifacts, and rendered E2E outputs. Tests live in their owning
workspace under `test/`; keep reusable code in `@raceiq/test-support`.

## Discovery and commands

`bunfig.toml` sets `test.root = "./test"`, so Bun recursively discovers files
ending in `*.test.ts` and `*.test.tsx` below `test/`. Files ending in
`*.ai-eval.ts` are not part of normal discovery. Ordinary tests are explicitly
partitioned by manifests:

```sh
bun run test:shards
bun run test:unit
bun run test:integration
bun run test
bun test test/games/shared/parser.test.ts --timeout 30000
bun run test:ai
bun run bench
bun run bench:replay-io
```

`bun run test:shards` verifies every ordinary test belongs to exactly one
manifest and rejects duplicate, missing, stale, or invalid entries. Suite
runners, pre-commit checks, and CI run this guard before tests can be skipped.

The Turbo wrapper derives suite-specific inputs from these ownership manifests.
Keep manifests and shared test dependencies accurate: they determine affected
selection and cache invalidation as well as execution. Use
`bun packages/tooling/test/run-turbo.ts test:unit test:tooling test:integration --affected`
for an affected run; omit `--affected` for full selection. Range defaults and
fallback behavior are documented in [`packages/tooling/README.md`](../tooling/README.md).

`bun run test:unit` runs `packages/tooling/test/unit-files.txt`. It has no DB preload and
Bun may run workers in parallel. `bun run test:tooling` runs deterministic
toolchain checks from `packages/tooling/test/tooling-files.txt` without DB preload.
`bun run test:integration` runs only `packages/tooling/test/integration-files.txt`; by
default it initializes shared state in its own temporary data directory,
uses the DB preload, and limits Bun worker concurrency to 2. An owner may set
`raceiq.integrationShards` in its `package.json` to run that many integration
files at once from a shared queue, each file in its own process and temporary
data directory; output lines carry a `[shard N/M]` prefix.
`bun run test:e2e:recordings` runs only `packages/tooling/test/e2e-files.txt` with
an independently isolated database and serial execution for recording-backed
flows. Callers may provide their own isolated `DATA_DIR` override. Bare
`bun test` commands allocate a separate temporary database per process, so
concurrent test commands cannot erase each other's data. `bun run test` runs
unit first, then initializes its integration database; combined command stops
on first failure.

Focused command runs one final-path file. `bun run test:ai` runs the
`test/ai/evals/*.ai-eval.ts` files, including the Mastra evaluation persistence
check, with its longer timeout; they stay out of the integration suite. `bun run bench`
runs CI-gating Mitata parser/pipeline benchmarks, including 20,000-frame AC Evo
raw-lap parsing and semantic resolver/canonical envelope transformation. File
loading, decompression, and SQLite setup finish before measured work. `bun run
bench:replay-io` separately measures end-to-end SQLite, file, gzip, parser,
cache, and canonical replay paths in isolated temporary state. Mitata owns
warmup and repeated sampling for both; I/O results stay report-only with wider
tolerance. Benchmarks are explicit scripts, not ordinary tests.

## Unit, integration, and E2E classification

Classify a test as **unit** only when it exercises deterministic logic and has
no direct or indirect `packages/db` or `packages/backend-core/db` dependency, preload side effects, network or
live-game access, persistent settings, server singleton, pipeline maintenance
task, or shared output directory.

Classify a test as **integration** when it has any direct or indirect database or
shared-runtime dependency, persistence-backed route, replay or persistence flow,
destructive table cleanup, experiment, driver profile, discovered entity,
migration or seed, or settings-backed behavior. Uncertain cases stay integration
until the dependency boundary is refactored.

Classify a test as **E2E** when it validates a complete recording-backed flow
across ingestion, parsing, persistence, or generated output. Every ordinary
`test/**/*.test.ts` and `test/**/*.test.tsx` file must appear exactly once across
`packages/tooling/test/unit-files.txt`, `packages/tooling/test/integration-files.txt`, and
`packages/tooling/test/e2e-files.txt`; duplicate paths are forbidden. Keep explicit AI
evals and benchmarks outside all manifests.

## Top-level map

| Path               | Boundary and purpose                                                |
| ------------------ | ------------------------------------------------------------------- |
| `ai/`              | AI unit and prompt/provider tests; explicit evals under `ai/evals/` |
| `client/`          | Client-side logic and component contract tests                      |
| `db/`              | Database migrations, seeds, and persistence integration             |
| `driver-profile/`  | Driver-profile domain tests                                         |
| `e2e/`             | Recording-backed end-to-end checks and rendered outputs             |
| `experiments/`     | Experiment and drill behavior                                       |
| `games/`           | Per-game parsers, recorders, SDKs, and shared game contracts        |
| `lap-analysis/`    | Lap quality, detection, recap, segments, and stint analysis         |
| `live-strategy/`   | Live sector and pit strategy behavior                               |
| `motec/`           | MoTeC import and visualization behavior                             |
| `race-results/`    | Race-result capture, storage, source, and derivation                |
| `routes/`          | Server route contracts and request behavior                         |
| `runtime/`         | Runtime options, settings, updates, and supervision                 |
| `session-capture/` | Session recording, compression, and binary storage                  |
| `setups/`          | Setup formats, tuning, and setup engineering                        |
| `telemetry/`       | Telemetry models, pipelines, resolver, catalog, and catalog E2E     |
| `tooling/`         | Developer tooling and UI-diff contracts                             |
| `tracks/`          | Track models, guides, coverage, and visualization                   |
| `benchmarks/`      | Explicit performance scripts (`*.bench.ts`)                         |
| `support/`         | Shared test-only helpers; no test cases                             |
| `fixtures/`        | Small committed deterministic inputs and golden files               |
| `ai-fixtures/`     | Curated AI-eval inputs, packets, and score baselines                |
| `artifacts/`       | Generated or captured local outputs; not source fixtures            |

## Test boundaries

- **Unit:** deterministic function, parser, model, scorer, or component behavior;
  no network, live game, or uncontrolled filesystem dependency.
- **Integration:** multiple server/domain pieces together, including database,
  adapters, pipelines, routes, and persistence. Use isolated `.data-test` state.
- **E2E:** real recording/artifact input across ingestion, parsing, persistence,
  and output boundaries. Put recording-driven suites in `e2e/`; telemetry catalog
  E2E suites stay in `telemetry/catalog/` with that domain.
- **Benchmark:** performance measurement only. Keep setup and input stable; run
  CPU guardrails through `bun run bench` and storage measurements through
  `bun run bench:replay-io`, never as part of standard discovery.
- **AI eval:** model-backed quality checks under `ai/evals/`; use explicit
  `*.ai-eval.ts` entry points and curated `ai-fixtures/` data.

## Support extraction

Extract code to `test/support/<domain>/` when two or more tests share setup,
parsing, assertions, fixture loading, or rendering logic. Keep one-consumer
helpers beside their test. Name support after its domain (`support/laps`,
`support/recordings`, `support/telemetry`, `support/tracks`, `support/motec`),
not a catch-all helper dump. Support must stay test-only and must not
silently change production behavior.

## Fixtures and artifacts

Committed fixtures are immutable inputs or expected outputs used to make a test
deterministic. `packages/test-fixtures/fixtures/` and `packages/test-fixtures/ai-fixtures/` hold those inputs;
`packages/test-fixtures/artifacts/` holds generated reports, visualizations, logs, and captured
recordings. Do not move, rewrite, or describe artifacts as fixtures. Do not
commit a generated artifact when a small deterministic fixture is sufficient.

New recording fixtures must be dump-mode `.riqdump` captures (`bun run dev:dump:*`),
created with `bun run fixtures:create`, which rejects legacy `.bin` dumps and stored
outside this repository (see [Remote fixtures](#remote-fixtures)). A
`.riqdump` keeps the raw game data, so recording tests exercise the pipeline from
what the game actually exposed. Existing `.bin` recordings stay only for the tests
already built on them; `apps/backend/test/tooling/recording-fixture-policy.test.ts`
holds their shrink-only ledger.

## Remote fixtures

Recordings of any size, and other files of 5 MB or more (source car models, the
demo render), are not in this repository. Small text inputs such as
`fixture.json` indexes, provenance notes and golden files stay here. They live in the public
[SpeedHQ/raceiq-fixtures](https://github.com/SpeedHQ/raceiq-fixtures) repository
at the same repo-relative paths. The `.gitignore` block that names that
repository lists them, and
[`remote-fixtures.json`](remote-fixtures.json) pins the commit to download.

Tests, scripts and benchmarks pull what they need automatically. To pull by hand:

```sh
bun run fixtures:pull                      # every remote fixture
bun run fixtures:pull "assets/demo-render.*"  # exact paths or globs
```

A pattern that matches nothing is an error. Downloads are cached in
`~/.cache/raceiq/fixtures`; pulled files are read-only hardlinks into that cache,
so never edit or `chmod` them in place.

| Variable | Effect |
| --- | --- |
| `RACEIQ_FIXTURES_CACHE` | Use another cache directory |
| `RACEIQ_FIXTURES_DIR` | Copy files from a local raceiq-fixtures checkout; test results are not cached while it is set |

To add or change a remote fixture:

1. Open a PR against raceiq-fixtures. GitHub rejects files over 100 MB, so split
   larger files into `.partN` pieces.
2. Until a maintainer merges it, test with `RACEIQ_FIXTURES_DIR` pointing at your
   raceiq-fixtures checkout.
3. In the RaceIQ PR, update `commit` in `remote-fixtures.json` and add the path
   to the `.gitignore` block.

The old blobs remain in RaceIQ history. `git clone --filter=blob:none` skips
downloading them.

Filesystem recovery fixtures must capture device/inode identity with
`stat`/`lstat(path, { bigint: true })`, matching production journals. Number-valued
inode fields can lose precision on Windows and incorrectly simulate a replaced file.

Workspace lint scripts run `oxlint .`; `oxlint` is a root devDependency, so every
workspace resolves the same binary and picks up the root `.oxlintrc.json`.

## Placement checklist

1. Pick owning domain from map; use `*.test.ts` or `*.test.tsx` for discovered tests.
2. Use `*.ai-eval.ts` only for explicit AI eval entry points.
3. Reuse or add domain support under `test/support/`; avoid generic helper dumps.
4. Keep immutable inputs in `fixtures/` or `ai-fixtures/`; keep generated output in
   `artifacts/` or the documented E2E output directory.
5. Run focused command first, then `bun run test`; run AI or benchmark commands
   only when their boundaries are involved.

Prefer splitting files near 400 lines when a real behavior seam exists. This is
maintenance guidance, not a blind line-count rule: cohesive behavior may stay
in one file, while unrelated behavior should split earlier.
