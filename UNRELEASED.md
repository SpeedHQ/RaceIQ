### Features
- In Replay and Compare’s Spectate view, load real track and car assets from installed copies of Assetto Corsa EVO and F1 2025 into the 3D scene.
- In Settings → Games, see which games RaceIQ detected and update the install folders used by Replay and Spectate.
- In single-lap Replay, compare your driving line with the track’s racing line when available.
- In Replay and Compare’s Spectate view, show short or full-lap tire trails and color driving lines by recorded energy telemetry when available.
- Optional RaceIQ Online onboarding, settings, and Community Laps stay off until you connect them. Local telemetry and recordings still work offline.

### Fixes

- Live laps, fuel use and tire wear no longer lose data when the game sends fewer than 30 packets per second or RaceIQ is briefly busy.

### Internal

- The 342 client unit tests now run in CI; nine that had gone out of date are fixed.
- The 40 recording test files now run on every push to `main`; three outdated tests are fixed.
- `bun run test:shards` rejects test files and browser specs that no CI job would run.
- Every CI run now ends with one `CI result` check that fails when any needed job failed, was cancelled or did not run.
- Tooling tests that check affected-test selection no longer fail only on pushes to main.
- The slowest race strategy browser test now drives one lap per session instead of thirty, cutting it from about 100 seconds to under 20 with the same checks.
