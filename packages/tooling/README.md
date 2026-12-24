# Repository scripts

## Purpose

`packages/tooling/` owns the `@raceiq/tooling` control plane: test runners, development processes, CI orchestration, i18n, and quality commands. Responsibility-specific source lives in private `packages/tooling-*` workspaces. Stable `bun run <name>` commands remain unchanged.

## Directory map

| Directory | Ownership |
| --- | --- |
| [`dev/`](dev/) | Local process orchestration, proxying, and Mastra Studio |
| [`test/`](test/) | Owner discovery, suite dispatch, shard validation, and benchmarks |
| [`ci/`](ci/) | Workflow orchestration and release-version selection |
| [`i18n/`](i18n/) | Translation maintenance |
| [`quality/`](quality/) | Bench comparison, AI baselines, and updater checks |
| [`tooling-build`](../tooling-build/src/) | Application assembly, installers, runtime copying, and model/image optimization |
| [`tooling-catalog`](../tooling-catalog/src/catalog/) | Semantic telemetry catalog generation and source capture |
| [`tooling-data`](../tooling-data/src/) | Database helpers, demos, probes, fixtures, scrapers, and track maintenance |
| [`tooling-marketing`](../tooling-marketing/src/marketing/) | Marketing track-wall fixtures and exports |
| [`tooling-release`](../tooling-release/src/) | Changelog parsing, validation, release notes, and development release flags |
| [`tooling-ui`](../tooling-ui/src/ui/) | Screenshot collection, Storybook builds, and visual-diff reports |

Each directory README documents its entrypoints, prerequisites, inputs, outputs, and focused checks.

## Boundaries

- Entrypoints own argument parsing, logging, process exit behavior, and filesystem or network side effects.
- Importable helpers must be side-effect-free. Guard reusable executable modules with `import.meta.main`.
- Extract a shared helper only after two consumers need identical behavior. Keep simulator and file-format policy in owning domain.
- Import explicit leaves. Do not add barrels that hide script dependencies.
- Responsibility packages resolve repository-owned files through their local `src/root.ts` constant. Do not require caller working directory unless the CLI explicitly documents that contract.
- Use kebab-case filenames and canonical game IDs such as `ac-evo`, `f1-2025`, and `fm-2023`.
- Generated data belongs in owning `packages/shared/`, `packages/test-fixtures/artifacts/`, `apps/client/public/`, or `dist/` location—not beside script source.

## Stable commands

Common package commands include:

```sh
bun run dev
bun run build
bun run db:seed
bun run telemetry:catalog:check
bun run tracks:coverage
bun run ui:diff
```

See `package.json` for full stable command list. Direct commands and specialist flags live in domain READMEs.

## Workspace test suites

Ordinary backend tests live in their owning workspace's `test/` tree, in one of
two forms per workspace:

- **Tier folders:** `test/unit`, `test/integration` and `test/recording` decide
  the suite. A new file there runs without any other change, provided the
  workspace has the matching `test:unit`, `test:integration` or
  `test:e2e:recordings` script. Helpers go in `test/support` and `test/fixtures`.
- **Manifests:** while a workspace still has any `test/<suite>-files.txt`, its
  manifests alone decide, and folder names mean nothing. They contain
  repository-root-relative paths.

`test:shards` rejects a test that the workspace's form does not cover.

Nested test workspaces may set `raceiq.testRoot: "."` in their package manifest;
the default remains `test`. The containing runtime workspace sets
`raceiq.testOwner: false` to avoid claiming the child's manifests twice.
Configured roots cannot escape their workspace. LMU uses this pattern:
`@raceiq/game-lmu-tests` at `packages/game-lmu/test`, with `unit/` and
`e2e/{backend,recordings,browser}/`. Existing SDK test scripts dispatch to this
child owner; direct owner selection uses `--package @raceiq/game-lmu-tests`.
Test-support APIs are declared package exports, not cross-package relatives.
Default Turbo suite dispatch excludes disabled parent wrappers, preventing
duplicate execution alongside child tasks. Explicit filters retain requested
selection; selecting only the SDK still runs its forwarding command once.

Responsibility packages expose only used module leaves and declare actual source dependencies. Applications import release/data/catalog owners directly, never the control plane. Release and optimizer suites do not inherit client compilation or backend task dependencies. UI tests use temporary screenshot and Storybook fixtures; only the optimizer tooling suite hashes the three real source GLBs. DuckDB copying retains its original unit classification.

```sh
bun run test:shards
bun packages/tooling/test/run-suite.ts integration --package @raceiq/game-acc
bun packages/tooling/test/run-suite.ts all --package @raceiq/backend
```

`test:shards` also rejects test files outside every workspace's test directory
and browser specs that no Playwright project, or more than one, would run.

Owners are discovered from root workspaces. Coverage rejects unassigned tests,
cross-owner entries, duplicates, stale paths, and traversal. Omit absent suites;
requesting an absent suite explicitly fails. `all` runs present suites in
unit → tooling → integration → E2E order, stopping at the first failure.

Every owner/suite gets a fresh temporary `DATA_DIR`, regardless of inherited
production paths. Unit runs have no DB preload; other suites run serially with
neutral DB setup. Application, frontend contract and LMU child test owners
preload application assembly. Immutable fixtures stay with their owning games.

Concrete adapters and catalogs belong to six `@raceiq/game-<id>-metadata` owners; cross-game registration and catalog composition belong to `@raceiq/game-catalogs`. A metadata implementation edit leaves neutral shared transit and other metadata owners unchanged. Backend composition still legitimately depends on all games. Non-unit teardown actually reads the Forza, F1, and iRacing `tracks.csv` catalogs; those three paths remain explicit common non-unit inputs. Unit suites do not inherit those preload inputs.

Closed lap-analysis and telemetry algorithms belong to `@raceiq/analysis-core` and `@raceiq/telemetry-core`; their suite tasks depend only on their own transit. Shared retains capability defaults, packet/catalog contracts, and version identities. Browser consumers import algorithm leaves directly; the Node live projector is a separate telemetry-core export. Non-unit suites still hash the real isolated-database preload closure.

Dependency-free speed, distance, temperature, and lap-time helpers belong to `@raceiq/frontend-pure`. Its three test files run as a unit-only owner, without client compilation, backend preload, or workspace dependencies. Run `bun packages/tooling/test/run-suite.ts unit --package @raceiq/frontend-pure`. Frontend composition assertions remain in `@raceiq/frontend-contract-tests`, including per-wheel telemetry fidelity and shared/client trace contracts.

Root suite commands dispatch Turbo tasks through `packages/tooling/test/run-turbo.ts`,
which hashes platform, architecture, and Bun version. Ordinary suites cache
successful results; recording/native tasks and production builds stay uncached.
The `transit` task excludes test cases and suite manifests. Application and
control-plane owners also exclude proven test-only local support; exported
game/backend helpers used by production tools remain transit inputs.
Root suite inputs cover launcher/configuration files and the actual nonunit
preload source closure. External recordings, diagnostics, setup files, and
model assets belong to the consuming owner/suite, not root defaults.
Package overrides use `$TURBO_EXTENDS$` to retain launcher inputs. Aggregate
`test` inputs are the union of that owner's suite inputs.

```sh
bun run test:integration -- --filter=@raceiq/game-acc --summarize
bun packages/tooling/test/run-turbo.ts test:unit test:tooling test:integration --affected
```

`RACEIQ_TEST_LEG=2/3` limits the integration suite to one of three parts and runs one file per process; without it every file runs. The split covers all packages together and uses the seconds in `test/integration-timings.json`; a file without a time counts as the median. To refresh the times, download the `raceiq-integration-times-*` artifacts of a `main` run and run `bun packages/tooling/ci/update-integration-timings.ts <directory>`.

In CI, affected packages run whole and passing results are reused from the task cache; choosing single files is local only.

Affected runs require resolvable `TURBO_SCM_BASE` and `TURBO_SCM_HEAD`; otherwise
the wrapper runs full selection. Affected `e2e:impact`/`test:e2e` runs also retain
full coverage when changed-file classification fails or a committed, staged,
modified, deleted, or untracked input falls outside declared workspace ownership.
Known workspace changes retain Turbo's real dependency selection. CI cache
partitions include host and toolchain.
Application, tooling, and frontend contract tasks compile client translations
explicitly; game/core tasks do not depend on client compilation.
Recording/game suites compose real race-strategy services through the application-owned
`apps/backend/test/support/setup-strategy.ts` preload. Bare test configurations use
the same registration; pure-unit runs remain preload-free. Backend-core recording
helpers never import feature implementations or install fake runtime fallbacks.
Without explicit SCM variables, local `--affected` uses Turbo's default
`main`/`HEAD` comparison, including supported working-tree changes. Either
`TURBO_SCM_BASE` or `TURBO_SCM_HEAD` can override its endpoint. An empty or
unresolvable ref, missing common history, or equal explicitly supplied range
prints a reason and runs full selection. Commands without `--affected` remain
full. The wrapper generates suite inputs from the manifests and tier folders before
running Turbo; invalid ownership fails rather than silently omitting tests.
CI cache partitions include host and toolchain. Application, tooling, and
frontend contract tasks compile client translations explicitly; game/core tasks

Workspace lint scripts invoke the installed `oxlint/bin/oxlint` through Bun
directly; relative `.bin/oxlint` shims fail under Bun's Windows script shell.
Native database tests using `apps/backend/test/support/native-database-test.ts` run each
scenario in a child process. The parent owns fixture cleanup after child exit:
libSQL can retain native statement handles after client close, so GC or fixed
delays are not a reliable file-release barrier.

In CI, the unit and tooling suites run in `test-fast` and the integration suite
in three `test-integration` legs. E2E and visual checks wait for `build`, `test`, and
`test-fast`, not for `test-integration`. An integration failure can appear while
they run, and `CI result` is still red. The integration legs keep their temporary
files in memory (`TMPDIR`, set by `ci/memory-temp-dir.ts`), because recording tests flush every file and the
runner disk can take seconds per flush. A runner in an unprivileged container needs `--shm-size=4g`;
without it the step warns and the tests use the disk.
Database seeding starts right after planning. The suite jobs set
`BUN_TEST_WORKERS=1` so that nested test parallelism does not overwhelm the
runners. Local suite defaults are unchanged.

Root `bun run typecheck` delegates workspace checks to Turbo, which schedules
independent tasks concurrently and respects declared task dependencies. The
shared base config uses `${configDir}/dist`, giving each composite workspace
its own incremental cache instead of overwriting root
`dist/tsconfig.tsbuildinfo`. Shared cache state can still produce a locationless
backend `TS2589`; an isolated cache checks the same complete project
successfully. Every source/test file, strict check, and the full typed RPC
contract remains covered.

## Verification

Use narrow proof first:

```sh
bun run typecheck:scripts
bun test <focused-test-file> --timeout 30000
```

Generators and destructive data commands require their domain-specific checks. Telemetry catalog changes must pass `bun run telemetry:catalog:check`; database seeding changes must use isolated `DATA_DIR`.

## External test input matrix

Paths below are repository-relative. Each aggregate `test` hashes its owner's union. Unit/tooling suites without listed external inputs inherit only common launcher/configuration inputs and owner source; nonunit suites additionally hash the explicit preload source closure in root `turbo.json`. Outputs are not fixture inputs.

| Owner | Suite | External inputs |
|---|---|---|
| `@raceiq/tooling` | `test:tooling` | `assets/models/source/f1_2025_mclaren_mcl39.glb`<br>`assets/models/source/aston_martin_vantage_gt3.glb`<br>`assets/models/source/peugeot_9x8_evo_2024.glb`<br>`apps/client/src/**`<br>`apps/client/DESIGN.md`<br>`apps/client/.impeccable/design.json`<br>`apps/client/.storybook/preview.ts` |
| `@raceiq/backend` | `test:integration` | `packages/test-fixtures/artifacts/sessions/*.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/iracing-road-america-gt3.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/fm-2023-with-pitting.bin.gz`<br>`packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-2026-10-22.bin.gz`<br>`packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-grid-2026-10-22.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/iracing-daytona-am-vantage-gt3-pit.bin.gz`<br>`packages/test-fixtures/artifacts/carsetup/*.carsetup`<br>`packages/test-fixtures/artifacts/motec/acc-barcelona-porsche-992.zip`<br>`packages/shared/data/tracks/meta/*.json`<br>`data/diagnostics/iracing-session-info/*.json`<br>`data/diagnostics/iracing-session-info/iracing-all-vars-2026-07-29T02-06-39-162Z.json` |
| `@raceiq/backend` | `test:e2e:recordings` | `packages/test-fixtures/artifacts/motec/acc-barcelona-porsche-992.zip`<br>`packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-2026-10-22.bin.gz`<br>`packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-grid-2026-10-22.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-53-00-102Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-55-22-777Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-59-28-972Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/iracing-daytona-am-vantage-gt3-pit.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz` |
| `@raceiq/frontend-contract-tests` | `test:integration` | `packages/test-fixtures/artifacts/carsetup/mustang.carsetup`<br>`packages/test-fixtures/artifacts/carsetup/Tourist.carsetup`<br>`packages/test-fixtures/artifacts/carsetup/Default-12312.carsetup` |
| `@raceiq/game-acc` | `test:integration` | `packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-55-22-777Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz` |
| `@raceiq/game-acc` | `test:e2e:recordings` | `packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-59-28-972Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/acc-2026-04-12T20-41-21-436Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/acc-2026-04-12T21-16-07-841Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/acc-2026-04-12T21-44-38-899Z.bin.gz` |
| `@raceiq/game-ac-evo` | `test:integration` | `packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz`<br>`packages/test-fixtures/artifacts/carsetup/Default-12312.carsetup`<br>`packages/test-fixtures/artifacts/carsetup/audi-default-3.carsetup`<br>`packages/test-fixtures/artifacts/carsetup/F1 default.carsetup`<br>`packages/test-fixtures/artifacts/carsetup/F1 default 2.carsetup` |
| `@raceiq/game-ac-evo` | `test:e2e:recordings` | `packages/test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/session-ac-evo-menu-exit-2026-04-23T18-11-48-959Z.bin.gz` |
| `@raceiq/game-f1-2025` | `test:integration` | `packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz` |
| `@raceiq/game-f1-2025` | `test:e2e:recordings` | `packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz` |
| `@raceiq/game-fm-2023` | `test:e2e:recordings` | `packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-53-00-102Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/fm-2023-with-pitting.bin.gz` |
| `@raceiq/game-iracing` | `test:integration` | `packages/test-fixtures/artifacts/sessions/iracing-road-america-gt3.bin.gz` |
| `@raceiq/game-iracing` | `test:e2e:recordings` | `packages/test-fixtures/artifacts/sessions/iracing-road-america-gt3.bin.gz`<br>`packages/test-fixtures/artifacts/sessions/iracing-daytona-am-vantage-gt3-pit.bin.gz` |
| `@raceiq/game-lmu-tests` | `test:unit` | Package-owned `fixtures/sessions/*.bin.gz`; feature support/source tracked through declared workspace dependencies and transit. |
| `@raceiq/game-lmu-tests` | `test:integration` | Package-owned `fixtures/sessions/*.bin.gz`; backend/client/support source tracked through declared workspace dependencies and transit; root application preload closure retained. |
| `@raceiq/game-lmu-tests` | `test:e2e:recordings` | Package-owned `fixtures/**/*.bin.gz`, `fixtures/**/*.part*`; backend and control-plane support tracked through declared dependencies; recording task uncached. Large recordings are tracked through `packages/test-fixtures/remote-fixtures.json`. |
| `@raceiq/game-lmu` | SDK test wrappers | Child `**/*.ts`, `**/*.tsx`, `**/*.json`, `*-files.txt` and matching fixture gzip/part globs; `@raceiq/game-lmu-tests#transit` supplies declared cross-layer dependencies without a reverse package dependency or duplicate test-task execution. |

Exported game/backend test support remains in transit when runtime tools consume it. Update this matrix with source/test ownership changes; directory scans require matching globs, not a sampled filename.

