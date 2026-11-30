### Features
- Ask AI about a lap or a comparison without generating a report first.
- Compare no longer shows individual lap reports. Open each lap to view its report.
- Compare reports show measured input differences for each segment and leave time gains unassigned when segment timing is missing.
- On Compare, see where to try braking earlier or later, or taking a wider or tighter line, when both laps support the suggestion.
- Lap chat and Driver Coach use your fastest measured pass through each corner for braking and line experiments, even when it came from a slower lap.
- In lap chat, ask about any occurrence of a detector alert to inspect the recorded inputs at its start.
- AI agents can inspect a specific stretch of a lap and compare the driven line with a reference racing line where available.
- Single-lap AI analysis uses measured corner and sector summaries and cites detector findings without sending lap traces.
- Lap analysis identifies the longest measured low-pedal interval and distinguishes unavailable detector checks from absent findings.

### Fixes
- Wheel temperature peaks and aid-intervention findings in single-lap reports come from the detectors rather than generated prose.

### Internal

- Skip macOS desktop CI for pull requests that do not change the native host or its packaging inputs.
- `bun mastra:studio` connects to the running development backend for the current checkout without manual URL or API prefix configuration.
- Mastra Studio shows saved model-eval datasets and experiments from the development data directory.
