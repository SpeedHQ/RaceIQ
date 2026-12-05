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
- Pages no longer crash with a "removeChild" error when the browser's built-in page translation is turned on.

### Internal

- PR screenshot comparisons render both revisions with the same seeded data, community setups, and page readiness checks.
- `db:seed` prepares lap files without opening a database and runs migrations only on the destination database.
- Store non-LMU demo recordings as sparse fixtures and restore raw recordings for replay tests.
- Store the LMU cold-load recording as a sparse fixture for browser seeds and replay tests.
- Store the full LMU multiplayer demo recording as a sparse fixture.
- Remove the legacy recording layout option from `db:seed`.
- The `tunes` browser job restores the shared seeded database instead of re-importing every demo fixture.
- The seeded database upgrade CI check retries transient `git fetch` failures.
- The server logs the caller and wait queue when a database write holds the write slot for more than 2 seconds.
- Local browser test launchers restore the preseeded database like CI, the Playwright seed imports only two LMU laps, the migration dialog browser test uses API fixtures instead of building an old release, and browser tests no longer exercise the recording split migration.
- Historical lap classification re-detects laps with the same replay as session reprocessing, so recordings from the current version keep matching after a classification update.
- The iRacing and AMS2 feature flags are removed; both games are always enabled. F1 25 experiments keep their flag.
