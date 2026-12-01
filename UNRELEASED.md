### Features
- Ask AI about a lap or a comparison without generating a report first.
- Lap reports, chats and experiment agents show steering, throttle and brake together at corner landmarks when recorded.
- AI Chat shows the reasoning level beside the model name for OpenAI and ChatGPT subscriptions.
- Compare no longer shows individual lap reports. Open each lap to view its report.
- Compare reports show measured input differences for each segment and leave time gains unassigned when segment timing is missing.
- Compare uses only the two selected laps to suggest where to brake earlier or later or take a wider or tighter line.
- Lap Chat and Driver Coach use the fastest measured pass through each corner as a reference and recommend keeping your marker or line when no change is supported.
- Lap Chat identifies your largest measured loss and compares your speed, pedal inputs and driven line with the reference lap.
- In lap chat, ask about any occurrence of a detector alert to inspect the recorded inputs at its start.
- AI agents can inspect a specific stretch of a lap and compare the driven line with a reference racing line where available.
- Single-lap AI analysis uses measured corner and sector summaries and cites detector findings without sending lap traces.
- Lap analysis identifies the longest measured low-pedal interval and distinguishes unavailable detector checks from absent findings.
- In Replay and Compare’s Spectate view, load real track and car assets from installed copies of Assetto Corsa EVO and F1 2025 into the 3D scene.
- In Settings → Games, see which games RaceIQ detected and update the install folders used by Replay and Spectate.
- In single-lap Replay, compare your driving line with the track’s racing line when available.
- In Replay and Compare’s Spectate view, show short or full-lap tire trails and color driving lines by recorded energy telemetry when available.

### Fixes
- Wheel temperature peaks and aid-intervention findings in single-lap reports come from the detectors rather than generated prose.
- AC EVO front wheels steer in the recorded direction in 3D views and the Car layout panel.
- Open recorded laps faster and use less memory on the session replay page. Existing recordings need no conversion.
- Spectate loads recorded motion for both laps before detailed telemetry. Seeking and playback keep their position as detail arrives. Existing recordings need no conversion.
- Defer comparison charts until Focus View opens. Production builds load route components on demand.

### Internal

- Skip macOS desktop CI for pull requests that do not change the native host or its packaging inputs.
- `bun mastra:studio` connects to the running development backend for the current checkout without manual URL or API prefix configuration.
- Mastra Studio shows saved model-eval datasets and experiments from the development data directory.
- `db:seed` prepares lap files without opening a database and runs migrations only on the destination database.
- Store non-LMU demo recordings as sparse fixtures and restore raw recordings for replay tests.
- Store the LMU cold-load recording as a sparse fixture for browser seeds and replay tests.
- Store the full LMU multiplayer demo recording as a sparse fixture.
- Remove the legacy recording layout option from `db:seed`.
