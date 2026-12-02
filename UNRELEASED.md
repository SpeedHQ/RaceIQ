### Features
- In Replay and Compare’s Spectate view, load real track and car assets from installed copies of Assetto Corsa EVO and F1 2025 into the 3D scene.
- In Settings → Games, see which games RaceIQ detected and update the install folders used by Replay and Spectate.
- In single-lap Replay, compare your driving line with the track’s racing line when available.
- In Replay and Compare’s Spectate view, show short or full-lap tire trails and color driving lines by recorded energy telemetry when available.

### Fixes
- F1 25 uses the game’s track boundaries without fitting them to live laps; only Forza Motorsport accepts calibration from a recorded lap.
- AC EVO front wheels steer in the recorded direction in 3D views and the Car layout panel.
- Open recorded laps faster and use less memory on the session replay page. Existing recordings need no conversion.
- Spectate loads recorded motion for both laps before detailed telemetry. Seeking and playback keep their position as detail arrives. Existing recordings need no conversion.
- Defer comparison charts until Focus View opens. Production builds load route components on demand.
- Spectate zoom stays where you scroll instead of snapping between the close-up and the circuit overview.

### Internal
- Refactor game-owned catalog validation and MoTeC integration.
- Move AI prompts and provider runtime into the assistant workspace package and consolidate provider registration, including ChatGPT subscriptions.
- Allow CI replay WebGPU tests to use software adapters; hardware coverage is not guaranteed.
- Require an explicitly configured model for AI evaluation runs.
- Keep ongoing release notes in `UNRELEASED.md` and move them into `CHANGELOG.md` only when publishing a release.
- Select affected verification jobs before allocating CI runners. Keep full coverage when CI cannot verify which jobs are affected.
- Select Cars and Tracks Playwright projects from feature dependencies and shared runtime inputs. Home and Experiments UI changes skip both; recorder-only changes skip Cars.
- Skip the seeded import and recording Playwright project on Cars-only changes without skipping the Le Mans Ultimate cars journey.
- Run compiled seeded Playwright projects on the trusted IPv4 loopback origin so Analyse can check ChatGPT subscription availability without credentials.
- Skip PR replay benchmarks before allocating a benchmark runner when no benchmark inputs changed.
- Keep F1 2025 track-guide coverage checks scoped to F1 25 entries as F1 2026 identities join the catalog.
- Verify seeded Playwright flows against the trusted local origin and stabilize replay and capture export checks.
- PR screenshot comparisons render both revisions with the same seeded data, community setups, and page readiness checks.
- `db:seed` prepares lap files without opening a database and runs migrations only on the destination database.
- Store non-LMU demo recordings as sparse fixtures and restore raw recordings for replay tests.
- Store the LMU cold-load recording as a sparse fixture for browser seeds and replay tests.
- Store the full LMU multiplayer demo recording as a sparse fixture.
- Remove the legacy recording layout option from `db:seed`.
- The `tunes` browser job restores the shared seeded database instead of re-importing every demo fixture.
- The seeded database upgrade CI check retries transient `git fetch` failures.
- The server logs the caller and wait queue when a database write holds the write slot for more than 2 seconds.
