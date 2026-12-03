### Features
- Align car models to wheelbase and outside tire widths before scaling the body. Wider tires grow inward, and front and rear wheel radii can be adjusted separately.
- In Replay and Compare’s Spectate view, load real track and car assets from installed copies of Assetto Corsa EVO and F1 2025 into the 3D scene.
- In Settings → Games, see which games RaceIQ detected and update the install folders used by Replay and Spectate.
- In single-lap Replay, compare your driving line with the track’s racing line when available.
- In Replay and Compare’s Spectate view, show short or full-lap tire trails and color driving lines by recorded energy telemetry when available.

- Open built-in cars and imported GLBs in a read-only 3D preview from **Car models**. Optimise a separate copy to resize textures or remove parts without changing the original. Align models in three linked views from the library or replay. Search for cars, copy a fit to selected cars across games, and see each model’s assignments. Unassigned cars keep the RaceIQ default.
- Search Sketchfab from **Car models** to compare thumbnails and open listings, or search CGTrader and TurboSquid with the same query.

### Fixes
- F1 25 uses the game’s track boundaries without fitting them to live laps; only Forza Motorsport accepts calibration from a recorded lap.
- AC EVO front wheels steer in the recorded direction in 3D views and the Car layout panel.
- Open recorded laps faster and use less memory on the session replay page. Existing recordings need no conversion.
- Spectate loads recorded motion for both laps before detailed telemetry. Seeking and playback keep their position as detail arrives. Existing recordings need no conversion.
- Defer comparison charts until Focus View opens. Production builds load route components on demand.
- Spectate zoom stays where you scroll instead of snapping between the close-up and the circuit overview.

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
