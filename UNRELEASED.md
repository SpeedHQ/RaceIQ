### Features
- On Compare, ask about the two laps without generating a report for either lap. Inputs Analysis remains available separately.
- Ask about a recorded lap before generating an AI report. Generating a report keeps your lap chat history.
- In lap chat, ask about any occurrence of a detector alert to inspect the recorded inputs at its start.
- AI agents can inspect a specific stretch of a lap and compare the driven line with a reference racing line where available.
- Single-lap AI analysis uses measured corner and sector summaries and cites detector findings without sending lap traces.
- Lap analysis identifies the longest measured low-pedal interval and distinguishes unavailable detector checks from absent findings.

### Fixes
- Wheel temperature peaks and aid-intervention findings in single-lap reports come from the detectors rather than generated prose.

### Internal

- Skip macOS desktop CI for pull requests that do not change the native host or its packaging inputs.
