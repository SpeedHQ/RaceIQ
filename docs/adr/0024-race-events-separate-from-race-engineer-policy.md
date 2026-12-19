---
status: accepted
---
# Race events are produced independently of Race Engineer callout policy

Race event detectors in `packages/live-engineer-core` only run when the per-game callout entry is marked supported, carry speech decisions (settle delays, one-pick-per-frame ranking, severity), and live under the callout registry. The voice engine compensates with event-specific exceptions, and spotter events travel on a separate bus topic even though Spotter is a Race Engineer family.

Decision: split the flow into a producer and a consumer joined by one event stream. Detectors report race facts, gated only by fresh source data, and publish one `race-events/batch` per semantic frame, spotter events included. The Race Engineer (spotter included) is the consumer and owns every speech decision through a per-game policy table: whether to speak, priority, settle, ranking, cooldown, quiet windows and expiry. Callout wire messages and rendered speech stay unchanged.

Rationale: callout policy should not decide which facts exist, so detectors can be reused by other consumers and changed without altering what is spoken. Speech rules in one table remove the compensating exceptions in the voice engine.

Alternatives: a level-triggered race-state view that the Race Engineer diffs each frame. It handles duration-based rules and late subscribers well, but requires rewriting every detector and counters for one-off occurrences; not chosen.

Plan: [Implementation plan](../plans/race-event-producer-separation-plan.md)
