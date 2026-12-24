### Features

### Fixes

- Live laps, fuel use and tire wear no longer lose data when the game sends fewer than 30 packets per second or RaceIQ is briefly busy.

### Internal

- The 342 client unit tests now run in CI; nine that had gone out of date are fixed.
- The 40 recording test files now run on every push to `main`; three outdated tests are fixed.
- `bun run test:shards` rejects test files and browser specs that no CI job would run.
- Every CI run now ends with one `CI result` check that fails when any needed job failed, was cancelled or did not run.
- Tests of five packages that CI never ran now run, and `bun run test:shards` rejects a package whose tests have no script.
- Every push to `main` now also runs all browser tests, finishes even when a newer push arrives, and reports failures in one issue.
- CI now runs each feature's browser tests separately, with its own server, database and named result, on about nine runners.
- CI now runs integration tests on three runners, split by recorded file times.
- Added a guide for choosing a test tier, and a ledger with the current suite, target tier and owner of every test file.
- CI now runs the race strategy browser tests in three parallel parts, balanced by recorded time.
- CI now records how long each browser test file takes, and a weekly workflow proposes updated times in a pull request.
- Two race strategy browser tests that never opened a page now run as integration tests against a real server.
- Replay tests no longer repeat the same recordings through two routes for every game, which saves several minutes of integration tests.
- Pull request CI now starts E2E and visual checks without waiting for integration tests, and prepares the seeded database right after planning.
- Pull request CI now reuses passing unit, tooling and integration results for packages whose inputs did not change, while `main` still runs every test.
- Unit tests now run before a push instead of before every commit, which makes a commit about a minute faster.
- Tooling tests that check affected-test selection no longer fail only on pushes to main.
- The slowest race strategy browser test now drives one lap per session instead of thirty, cutting it from about 100 seconds to under 20 with the same checks.
