---
status: accepted
---
# Stream radio audio from the backend

Race Engineer audio is queued, synthesized on request and played by a web page. The backend picks a line, then the page queues, expires and preempts it again. The desktop app keeps a hidden webview alive only to run that page.

Decision: the backend owns the whole radio path and streams mixed PCM to one client over a separate socket. A radio worker does the mixing and pacing. Clients only buffer briefly and play: Rust on the desktop, a small player in browsers.

Rationale: one queue instead of two, one radio effect for every client, and no hidden webview. A separate worker and socket keep database work and telemetry frames from interrupting speech, for the reason given in [ADR 0025](0025-live-telemetry-worker.md).

Alternatives:

- Rust plays the lines but keeps its own queue: duplicates the rules in a second language, because browsers still need them.
- Send finished clips instead of a paced stream: the client would need to handle stop, volume and mixing.
- Play sound from the backend process: does not work when the driver listens in a browser on another device.

Consequences: delivery status reports what was streamed, not confirmed playback. We take over output-device changes and sleep handling on the desktop. The radio effect must be ported from Web Audio and compared by ear.

Plans: [contract](../plans/radio-audio-stream-contract.md), [backend](../plans/radio-audio-stream-backend-plan.md), [clients](../plans/radio-audio-stream-clients-plan.md)
