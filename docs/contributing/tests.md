# Tests

How to write a test and where it goes. Write a unit test unless a rule below sends you elsewhere.

## Where a test goes

|You are testing|Write|Folder|
|---|---|---|
|A bug fix, rule, calculation, edge case or error message|Unit test|`test/unit`|
|What a component shows or does when clicked or typed in|Unit test with `@raceiq/test-dom`|`test/unit`|
|A route with the real database, files, a worker, a process or a socket|Integration test|`test/integration`|
|Whole recorded sessions|Recording test|`test/recording`|
|The happy path of a main user journey that has no test yet|Browser test, listed in `apps/e2e/config/journeys.ts`|`test/e2e` of the feature package, or `apps/e2e/tests`|

- Put the test in the package that owns the code it checks, not in the package whose page shows it.
- Before you write a new file, look for one that already tests the same module and add to it.
- Do not test translated text. `bun run lint` rejects text written straight into a component, and `bun run i18n:check-keys` finds missing translations. Names, units and codes that stay the same in every language go in the rule's `allow` list in `.oxlintrc.json`.
- Helpers go in `test/support`, small text fixtures in `test/fixtures`. Recordings live outside this repository; see [test fixtures](../../packages/test-fixtures/README.md).

## How to write a test

1. **Check what a driver or caller notices:** text on the page, a returned value, a saved row, a request that was sent. Do not check source text, class names or which internal function ran.
2. **See it fail first.** Break the product code, or run the test without the fix, and check that the test fails for that reason. Then restore the code.
3. **Test the real code.** Replace only what the tier does not allow, such as the network. If a stub stands in for a component, check what it was given; a test that reads back its own fake proves nothing.
4. **Test the connection too.** When a rule and its page are tested apart, one test must show that the page uses the rule with the right values.
5. **Make values differ.** Give lap A and lap B different numbers, so swapped or missing data fails the test.
6. **Name the test after the behavior it proves,** in words a driver would understand, and claim no more than it checks.
7. **Keep tests independent.** Use fixed times and data, share no state, and wait for a result instead of a fixed delay. Do not add skips, retries or longer time limits to make a test pass.
8. **Test each behavior once,** in the lowest tier that can show the fault.

## Running tests

```bash
bun run test:unit                             # unit tests your changes affect, in parallel
bun test --timeout 60000 --parallel <file>    # one unit test file, from its package folder
bun run test:e2e --project=<name>             # browser journeys of one project
bun run test:shards                           # checks folders and the list of browser journeys
```

[End-to-end testing](e2e-testing.md) covers browser projects, servers and CI.

## Tier rules

Every test file belongs to one tier: unit, integration or smoke. The tier says what the test proves, what it may use and when it runs.

A file goes in the first tier whose rules it meets. Files that mix tiers are split.

||Unit|Integration|Smoke|
|---|---|---|---|
|Proves|One module's logic|Real components work together|The shipped app starts and its main journeys work|
|Runs against|Source, in process|Source, or a real server and browser|The compiled build only|
|Allowed|Pure code, in-memory fakes, small text fixtures|SQLite, files, sockets, processes, recordings, browser|Everything integration may use|
|Not allowed|Database, network, processes, recordings, real timers, `mock.module`|Live external services|Edge cases, fault injection, visual comparison|
|Budget|1 s per file, 90 s in total|30 s per file; more needs the `recording` lane|60 s per scenario, 4 min in total, at most 12 scenarios|
|Selection|Affected files|Affected files; affected features in the browser lane|Always all|

Integration has three lanes, because their costs differ: `core` (`test/integration`, run by `test:integration`), `recording` (`test/recording`, run by `test:recording`) and `browser` (Playwright). The folder decides the lane; a lane is not a fourth tier.

Reading a small text fixture is allowed in unit tests. Creating temporary files is not.

These details decide most doubtful cases:

- A test that calls product code which opens the database, writes a file or starts a process is an integration test, even when the test file itself does not.
- Importing only a type from the database package does not count as database use.
- Test helpers count. A helper that starts a server makes every test that uses it an integration test.
- Fake timers and an injected clock are fine in unit tests. Waiting on a real `setTimeout` or `Bun.sleep` is not.
- A fake socket in memory is fine in unit tests. A real socket is not, even on `127.0.0.1`.
- Calling a Hono route with `app.request()` opens no socket. The route decides the tier: with injected fakes it is a unit test, with the real database it is an integration test.

### Browser tests are smoke tests

A browser test walks the happy path of one main user journey: open the page, do the thing a driver came to do, see the result. Each journey has one.

Everything else is a unit test: regressions, edge cases, error messages, validation, empty and loading states, saved settings, and combinations of options. Use an integration test only when the fault needs real parts connected, such as a route with the database or telemetry with its parser.

- **Fixing a bug:** write a unit test that fails without the fix. Do not add a browser test, and do not add steps to an existing one.
- **The logic sits inside a component:** move it into a function or hook, then test that.
- **Replacing an existing browser test:** add the unit test first, check that it fails when the behavior breaks, then delete the browser test in the same change.
- **Only a browser can show the fault,** such as focus, canvas or audio playback: cover it in the happy path of its journey if it belongs there. If not, say in the pull request that it has no automated check.

Moving a slow setup out of the browser does not make it fast. Feeding a whole session through a server costs the same without a page, so give the unit test only the values it needs.

`apps/e2e/config/journeys.ts` lists the journeys, and `bun run test:shards` rejects any other browser test.

### Parsing packets in a test

A test that parses packets registers the games first:

```typescript
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../src/games/init"; // path within apps/backend/test

initGameAdapters();
initServerGameAdapters();
```

New tests with recordings use `.riqdump` files from `bun run fixtures:create`. A test that builds a fixture name at runtime must be listed in `DECLARED` in `packages/test-support/src/data/fixture-needs.ts`; otherwise the runner does not download it.

### Clicking and typing in a unit test

`@raceiq/test-dom` renders a component into a simulated page:

```tsx
import { renderWithQueries, screen, testQueryClient } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { LapList } from "../../src/LapList";

test("filters laps by driver", async () => {
  const queryClient = testQueryClient();
  queryClient.setQueryData(["laps"], laps);
  const { user } = renderWithQueries(<LapList />, queryClient);
  await user.type(screen.getByRole("searchbox"), "Ada");
  expect(screen.getAllByRole("row")).toHaveLength(1);
});
```

`answerRequests` from the same package answers a component's requests in memory, and `controlLabels` holds the text for `ControlLabelsProvider`.

Import `@raceiq/test-dom` first, because UI libraries look for a page when they load. The simulated page has no layout: sizes and positions are zero. When you run several of these files by hand, pass `--parallel` to `bun test`, as the unit suite does; otherwise they share one page.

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

## Examples

|Tier|Good example|Bad example|
|---|---|---|
|Unit|`packages/shared/test/unit/racing/racing-line.test.ts` computes corner targets from a lap it generates in memory|`packages/db/test/integration/runtime/worker-sql.test.ts` runs SQL in a real worker against a database file, so it is an integration test|
|Integration, `core`|`packages/setups/test/integration/tune-deletion-guard.test.ts` deletes setups through the route and checks the rows in the real database|`packages/live-engineer-core/test/unit/race-events/game-switch.test.ts` sends in-memory frames through one callout catalog, so it is a unit test|
|Integration, `recording`|`packages/live-engineer-replay-tests/test/integration/callout-baselines.test.ts` replays recordings of six games and compares every callout|`packages/game-lmu/test/integration/recordings/lmu-dump-shutdown.test.ts` stops a dump process and replays no recording, so it belongs in `core`|
|Integration, `browser`|`packages/lap-replay/test/e2e/compare/spectate.spec.ts` draws two recorded laps in 3D and plays them|`apps/e2e/ui-screenshots/marketing.spec.ts` takes screenshots for the website and checks no behaviour, so it does not count as a test of any page|
|Smoke|`apps/e2e/tests/smoke/first-run.spec.ts`: a new driver starts the shipped app and reaches the home page|`apps/e2e/tests/seeded/driver/profile.spec.ts` opens one page of the seeded app, so it stays in the `browser` lane|

The bad examples are real files that could be placed in the wrong tier. Update this table when they move.

## Current and target tier of each file

The [test tier ledger](../plans/test-tier-ledger.csv) has one row for each test file, with its current suite, target tier, lane and owner, and what the test does. The shard check does not read the ledger, so keep the folder and the row equal yourself. A row with the verdict `split` still mixes tiers; its reason names both parts.

After you add, rename or delete a test file, update the ledger:

```bash
bun packages/tooling/test/tier-scan.ts --write docs/plans/test-tier-ledger.csv
```

The command adds rows for new files, removes rows of deleted files and keeps what people wrote in the other rows. A renamed file counts as one deleted and one new file, so copy its written columns to the new row. The command suggests a tier, lane and owner for a new row. Check the suggestion against the rules above, correct it if needed and write the reason yourself.

To see why the scan suggests a tier, run it without `--write`. It then prints the database, process, server, socket, recording, file, timer and `mock.module` use that it found for each file.
