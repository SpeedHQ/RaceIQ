---
status: accepted
---
# Race Engineer answers from live tools

Drivers want to ask about the race while driving. A language model is slow, can invent numbers, and must not interfere with safety callouts.

Decision: a separate read-only agent answers questions through specialised tools that query the live worker. Common questions have their own tool; general tools reach all other data in the current session, including the unfinished lap's recording on disk. Car dynamics reuse the replay data panel's formulas. Code calculates every number; the model only words it. Bun runs the whole conversation: it speaks a fixed acknowledgement at once, then streams a short answer as audio to the radio, stopping it for every callout. The client only captures the microphone, plays streams and shows state. The feature has its own provider and model, falling back to AI Chat.

Rationale: tools keep answers tied to current data, and the worker already owns that data. Running the model on the main thread keeps it out of telemetry processing. Answers stay out of the callout queue because it drops some lines while another plays. Keeping control in Bun matters because on desktop the microphone and the radio are in different windows.

Alternatives rejected:

- Sending the full race state with every question: larger, slower, and still leaves the arithmetic to the model.
- Extending the experiment Race Engineer agent: it can change setups, which a live question must never do.
- Running the conversation in the browser: ordering and pausing would be split across windows.

Plans: [contract](../plans/race-engineer-questions-contract.md), [backend](../plans/race-engineer-questions-backend-plan.md), [UI](../plans/race-engineer-questions-ui-plan.md)
