# Choosing a test tier

Every test file belongs to one tier: unit, integration or smoke. The tier says what the test proves, what it may use and when it runs.

## Tier rules

A file goes in the first tier whose rules it meets. Files that mix tiers are split.

||Unit|Integration|Smoke|
|---|---|---|---|
|Proves|One module's logic|Real components work together|The shipped app starts and its main journeys work|
|Runs against|Source, in process|Source, or a real server and browser|The compiled build only|
|Allowed|Pure code, in-memory fakes, small text fixtures|SQLite, files, sockets, processes, recordings, browser|Everything integration may use|
|Not allowed|Database, network, processes, recordings, real timers, `mock.module`|Live external services|Edge cases, fault injection, visual comparison|
|Budget|1 s per file, 90 s in total|30 s per file; more needs the `recording` lane|60 s per scenario, 4 min in total, at most 12 scenarios|
|Selection|Affected files|Affected files; affected features in the browser lane|Always all|

Integration has three lanes, because their costs differ: `core` (Bun tests), `recording` (whole-session replays) and `browser` (Playwright). A lane decides where a test runs; it is not a fourth tier.

Reading a small text fixture is allowed in unit tests. Creating temporary files is not.

These details decide most doubtful cases:

- A test that calls product code which opens the database, writes a file or starts a process is an integration test, even when the test file itself does not.
- Importing only a type from the database package does not count as database use.
- Test helpers count. A helper that starts a server makes every test that uses it an integration test.
- Fake timers and an injected clock are fine in unit tests. Waiting on a real `setTimeout` or `Bun.sleep` is not.
- A fake socket in memory is fine in unit tests. A real socket is not, even on `127.0.0.1`.
- Calling a Hono route with `app.request()` opens no socket. The route decides the tier: with injected fakes it is a unit test, with the real database it is an integration test.

### The unit guard

Unit runs load `packages/tooling/test/unit-guard.ts` before anything else. It blocks real servers, sockets, processes, workers, network requests, databases and file writes, also when product code makes the call. The test then fails with a message such as:

```text
apps/backend/test/unit/example.test.ts: Bun.spawn is not allowed in unit tests. Move this file to test/integration.
```

It fails even if the code under test catches the error. You have three options:

- Move the file to `test/integration` if it needs the real thing.
- Split the file if only some of its tests need it.
- Inject a fake, or use `spyOn`, if the call has nothing to do with what the test checks. Restore the original afterwards.

A module may create a database client on import, because the guard's driver opens nothing; the first use of it fails.

The only allowed writes are the product log and its folder, because the logger starts on import. Settings come from an empty `settings.json`, so every unit test sees the defaults. `bun run test:shards` also rejects `mock.module` and direct imports of a database driver in unit files.

The unit job in CI lists files that take more than 1 second and reports when all files together take more than 90 seconds. It does not fail on time.

## Folders

The folder decides the suite:

|Folder|Task|Lane|
|---|---|---|
|`test/unit`|`test:unit`|Unit|
|`test/integration`|`test:integration`|Integration `core`|
|`test/recording`|`test:recording`|Integration `recording`|
|`test/support`, `test/fixtures`|None|Helpers|

## Examples

|Tier|Good example|Bad example|
|---|---|---|
|Unit|`packages/shared/test/unit/racing/racing-line.test.ts` computes corner targets from a lap it generates in memory|`apps/backend/test/integration/runtime/worker-sql.test.ts` runs SQL in a real worker against a database file, so it is an integration test|
|Integration, `core`|`packages/setups/test/integration/tune-deletion-guard.test.ts` deletes setups through the route and checks the rows in the real database|`packages/live-engineer-core/test/unit/race-events/game-switch.test.ts` sends in-memory frames through one callout catalog, so it is a unit test|
|Integration, `recording`|`apps/backend/test/integration/live-engineer/callout-baselines.test.ts` replays recordings of six games and compares every callout|`packages/game-lmu/test/integration/recordings/lmu-dump-shutdown.test.ts` stops a dump process and replays no recording, so it belongs in `core`|
|Integration, `browser`|`packages/lap-replay/test/e2e/compare/spectate-camera.spec.ts` moves the camera with a real pointer|`apps/e2e/ui-screenshots/marketing.spec.ts` takes screenshots for the website and checks no behaviour, so it does not count as a test of any page|
|Smoke|The first-run wizard test in `apps/e2e/tests/fresh-install/fresh-install.spec.ts`: a new user starts the shipped app and reaches the home page|`apps/e2e/tests/seeded/compare/chart-zoom.spec.ts` checks one detail of one chart, so it stays in the `browser` lane|

The bad examples are real files that could be placed in the wrong tier. Update this table when they move.

## Current and target tier of each file

The [test tier ledger](../plans/test-tier-ledger.csv) has one row for each test file, with its current suite, target tier, lane and owner, and what the test does. The shard check does not read the ledger, so keep the folder and the row equal yourself. A row with the verdict `split` still mixes tiers; its reason names both parts.

After you add, rename or delete a test file, update the ledger:

```bash
bun packages/tooling/test/tier-scan.ts --write docs/plans/test-tier-ledger.csv
```

The command adds rows for new files, removes rows of deleted files and keeps what people wrote in the other rows. A renamed file counts as one deleted and one new file, so copy its written columns to the new row. The command suggests a tier, lane and owner for a new row. Check the suggestion against the rules above, correct it if needed and write the reason yourself.

To see why the scan suggests a tier, run it without `--write`. It then prints the database, process, server, socket, recording, file, timer and `mock.module` use that it found for each file.
