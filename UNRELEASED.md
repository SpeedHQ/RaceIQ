### Features
- In Lap Chat and on the Compare page, ask AI about your driving without generating a report first.
- On the Compare page, AI answers use measured differences between the two selected laps instead of individual lap reports.
- In Lap Chat and Driver Coach, corner advice uses your fastest measured pass through each corner as the reference.
- The AI Chat footer shows the reasoning level beside the model name for OpenAI and ChatGPT subscriptions.
- In Replay and Compare’s Spectate view, load real track and car assets from installed copies of Assetto Corsa EVO and F1 2025 into the 3D scene.
- In Settings → Games, see which games RaceIQ detected and update the install folders used by Replay and Spectate.
- In single-lap Replay, compare your driving line with the track’s racing line when available.
- In Replay and Compare’s Spectate view, show short or full-lap tire trails and color driving lines by recorded energy telemetry when available.
- In Replay and Compare’s Spectate view, tracks and cars follow recorded hills in every game except iRacing, and car bodies pitch, roll and bounce on their recorded suspension while the wheels stay on the road.
- In Replay and Compare’s Spectate view, AC EVO suspension springs turn red at the bumpstop from the setup linked to the lap or its experiment, or the car’s default setup.
- In Replay and Compare’s Spectate view, drag a panel tab above or below another panel to stack them in one column, and drag the divider to resize them. On desktop, RaceIQ saves the panel arrangement with your settings, so it carries over to other browsers.
- In Settings → AI, pick Unsloth Studio's downloaded models at a specific quantization.
- In Compare’s Spectate view, each car is tinted with its lap’s colour so you can tell car A from car B.

### Fixes
- Automobilista 2 suspension no longer shows compression and extension reversed in the 3D car views, and its suspension bars now use the corrected travel range.
- On the Session Analyse Overview, keep completed lap maps intact when selected with an unfinished session tail.
- Save AMS2 inlaps when the game clears the lap timer at pit entry, and keep complete timed laps from being mislabeled as outlaps.
- F1 25 uses the game’s track boundaries without fitting them to live laps; only Forza Motorsport accepts calibration from a recorded lap.
- AC EVO front wheels steer in the recorded direction in 3D views and the Car layout panel.
- ACC steering traces and steering wheel readouts show right turns as positive, matching other games.
- Wheelspin detection in corners no longer flags the outside wheels by mistake. Lap insights are recalculated.
- Le Mans Ultimate track maps on the Tracks page are no longer mirrored, and alternate layouts such as Bahrain Outer show their own start line and corners.
- Open recorded laps faster and use less memory on the session replay page. Existing recordings need no conversion.
- Spectate loads recorded motion for both laps before detailed telemetry. Seeking and playback keep their position as detail arrives. Existing recordings need no conversion.
- In Compare's Spectate view, circuit overview segment labels no longer draw stray lines off the map, and every segment can be clicked to seek.
- Defer comparison charts until Focus View opens. Production builds load route components on demand.
- Saved AI lap reports stay visible after updates, with a notice and a Regenerate button when they were made from older lap data.
- AI chats on local OpenAI-compatible models such as Qwen no longer get stuck thinking without an answer or tool calls.
- Spectate zoom stays where you scroll instead of snapping between the close-up and the circuit overview.
- Pages no longer crash with a "removeChild" error when the browser's built-in page translation is turned on.
- Le Mans Ultimate sessions recognise the car when its livery is entered for a different event, so Replay no longer asks you to assign the car and track.
- The Replay circuit overview still shows the track map for laps where the car reversed after a spin or stop.
- Le Mans Ultimate replays no longer show the track mirrored, and wheels spin forward while the car drives forward.
- In Replay and Compare’s Spectate view, resize the rightmost desktop panel from its right edge when several panels are open.
- On Windows, removing opponent data from Le Mans Ultimate sessions no longer fails when a lap from that session is open.

### Internal
- Run the slow affected-selection tests as their own cached task and stop running tooling tests in the pre-commit hook.
- Run macOS desktop CI on an available GitHub-hosted runner and remove a telemetry catalog check that pinned descriptive wording rather than behavior.
- AI agents answer from measured lap evidence tools (corner and sector summaries, detector findings, driver inputs at corner landmarks, segment gaps and line comparisons) instead of raw lap traces.
- The telemetry catalog lists angular velocity in rad/s instead of m/s.
- The Dev page's Replay Travel tab compares the previous and current replay suspension animation for any recorded lap.
- Single-lap reports take wheel temperature peaks and aid-intervention findings from telemetry detectors.
- Skip macOS desktop CI for pull requests that do not change the native host or its packaging inputs.
- Browser e2e CI reuses the seeded database when seed inputs are unchanged, and E2E tests no longer count seeding in test time.
- `bun mastra:studio` connects to the running development backend for the current checkout without manual URL or API prefix configuration.
- With `bun dev`, Mastra Studio shows saved model-eval datasets and experiments from the development data directory.
- PR screenshot comparisons render both revisions with the same seeded data, community setups, and page readiness checks, including pull requests that add database migrations.
- `db:seed` prepares lap files without opening a database and runs migrations only on the destination database.
- Store non-LMU demo recordings as sparse fixtures and restore raw recordings for replay tests.
- Store the LMU cold-load recording as a sparse fixture for browser seeds and replay tests.
- Store the full LMU multiplayer demo recording as a sparse fixture.
- Remove the legacy recording layout option from `db:seed`.
- The `tunes` browser job restores the shared seeded database instead of re-importing every demo fixture.
- The seeded database upgrade CI check retries transient `git fetch` failures.
- The server logs the caller and wait queue when a database write holds the write slot for more than 2 seconds.
- Affected CI test selection no longer reruns every package's tests when live-pipeline or AI tuning code changes; only tests that import the changed code run.
- Track segment alignment checks and generated SVG renders cover Forza Motorsport only; other games use native track coordinates.
- Local browser test launchers restore the preseeded database like CI, the Playwright seed imports only two LMU laps, the migration dialog browser test uses API fixtures instead of building an old release, and browser tests no longer exercise the recording split migration.
- Historical lap classification re-detects laps with the same replay as session reprocessing, so recordings from the current version keep matching after a classification update.
- The iRacing and AMS2 feature flags are removed; both games are always enabled. F1 25 experiments keep their flag.
- Agent setup adds fallow code-quality checks that run before commits and pushes.
<<<<<<< HEAD
- Slow backend and LMU integration tests reuse migrated database templates, cached capture fixtures and shorter replays; pure-logic tests moved from the serial integration suite to the unit suite, and redundant or echo-only tests were removed. The Mastra evaluation persistence check runs only through `bun run test:ai` on a dev machine. Mastra observability uses the same DuckDB version as Le Mans Ultimate imports, so both load in one process. The Windows diagnostics report gathers hardware details in one PowerShell call.
=======
- Marketing screenshots are captured at 1920×1080 and include Compare’s Spectate view; capturing it needs `F1_25_DIR`.
>>>>>>> origin/main
