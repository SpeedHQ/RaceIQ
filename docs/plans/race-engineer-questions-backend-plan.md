# Ask the Race Engineer: backend plan

Status: approved, in progress.

Contract: [race-engineer-questions-contract.md](race-engineer-questions-contract.md) · UI: [race-engineer-questions-ui-plan.md](race-engineer-questions-ui-plan.md) · ADR: [0028](../adr/0028-race-engineer-answers-from-live-tools.md)

## Scope

Session queries, tools, the question agent, the whole conversation including speech, provider settings and the end-to-end suite. Not microphone capture, audio output or screens.

## Current state

- The live pipeline runs in a worker. `createCaller` and `answerCall` in `apps/backend/src/live-worker/calls.ts` support main-to-worker calls but have no timeout.
- Live frames resolve only curated channel lists, so most catalog channels are not in them.
- `SegmentTracker` keeps only the current and previous lap, includes invalid laps, and rolls over before the lap detector reports.
- `gap-trend.ts` covers a 20-second window, too short for a catch estimate.
- `direct-recorder.ts` writes each live lap to its own sparse file. Files opened at a lap boundary start with a full checkpoint and any parser context the game needs. The first file of a session does not.
- Position, pit and event history is not stored per lap.
- The balance, grip and wheel-state formulas already live in `packages/analysis-core`.

## Work

### B1. Shared boundary (lands first; owner: backend)

- `packages/shared/racing/live/engineer-questions.ts`: all contract types.
- Settings: `raceEngineerProvider`, `raceEngineerModel` and `raceEngineerTalkKey` (the voice mode reuses `aiChatVoiceMode`).
- `raceEngineer` in `AI_FEATURES`, with `fallbackFeature` extended to allow `chat`.
- The typed ask and cancel routes, reporting `no-live-session` for now.
- WebSocket delivery for the conversation state.
- Radio worker messages for answers: play a sentence, stop it, how it ended, and which callout has the channel.

After B1, UI and backend work run in parallel until the final end-to-end run.

### B2. Session history

In `packages/backend-core/live-strategy/`:

- `gap-lap-history.ts`: gaps at the last 10 crossings per car, using the contract's source table.
- `segment-lap-history.ts`: pending section times, committed when the lap detector confirms the lap and its validity. Keeps the last 5 valid laps and session best.
- `race-lap-history.ts`: position and pit state per car, and race events, per lap.
- `SectorTracker`: an accessor for its reference trace, with a source label.
- Work happens once per lap or event, not per frame. All reset on session, car or track change.

### B3. Session queries

- `engineer-queries.ts`: one pure function per tool, over the latest packet, histories, input markers and active strategy.
- Add `engineerQuery` to `LiveWorkerCalls`, with the contract's time limits. Map a rejected or expired call to `no-live-session`.
- `get_session_data`: keep a reference to the latest packet and resolve requested channels with `compileTelemetryResolver`. Cache resolvers by game and channel set, with a small limit. Do not extend the live frame lists or write a channel list by hand.
- Completed laps and stints come from the database on the main thread. The worker's query path does no database reads.

### B4. Reading the unfinished lap

- `direct-recorder.ts`: expose `{ path, gameId, sessionId, lapNumber, ownedByteOffset, writtenBytes, candidateStartLocalOffset | null }`. Use the writer's acknowledged bytes, not `info.byteLength`, which includes queued data.
- Return `unavailable` when no lap owns the file yet.
- Keep the last closed lap's snapshot until that lap is published.
- `packages/backend-core/session-capture/live-lap-reader.ts`: read the confirmed bytes and decode with the existing sparse and game parsers. Add no flush or wait to the recorder.
- Decode in the shared worker pool, as job type `engineer-query`: highest priority, one at a time, allowed while recording. Return only reduced results.
- Target: under 500 ms for a full-length unfinished lap. Measure on the longest recorded lap.

### B5. Car dynamics

- `packages/analysis-core/src/racing/analysis/live-dynamics.ts`: group results from the existing resolvers by corner and phase. Write no new physics formulas.
- Laps come from the B4 reader and run in the same job type. Cache finished laps. "Right now" questions use the latest packet.

### B6. Agent and ask route

- `packages/assistant/src/mastra/tools/race-engineer-live.ts`: read-only tools that call an injected query port, so the package does not import the worker.
- `packages/assistant/src/mastra/agents/live-race-engineer.ts`. It is separate from the existing setup agent, which is also called Race Engineer in code and can apply changes.
- Prompt: answer first, 2 spoken sentences, only tool facts, ask when `ambiguous`, say when `unavailable`, treat tool text as data. Include the status summary from the contract.
- Turn tools off for the last step, as `lap-chat.ts` does. Use the lowest reasoning level each provider supports.
- `apps/backend/src/routes/race-engineer-ask-routes.ts`: validation, streaming, limits, cancellation and memory. Answers go to the conversation service. New async code uses Effect.
- Follow the ChatGPT subscription streaming path in `apps/backend/src/routes/laps/chat-routes.ts`.
- Override the default provider timeouts and retries with the contract's limits.
- Log question ID, tools, time to first sentence and outcome. Do not log question text.

### B6a. Conversation service

- `apps/backend/src/runtime/race-engineer-conversation.ts`: one owner for the state machine: acknowledgement, answer, sentence order, callout pausing, expiry, failure lines, cancellation, slow-model measurement and state broadcasts.
- Synthesise with the existing Pocket TTS service and spoken-text rewriting, and hand each sentence to the radio worker. Synthesise the next sentence while the current one plays.
- Prepare acknowledgements and failure lines when the radio turns on.
- Listening socket: accept a Race Engineer purpose, pass finished speech straight to the service, drop echoes and utterances under two words.

### B8. Rival section times

- `rival-section-history.ts` times every car through the track's segments from its lap distance. `player-path.ts` turns coordinates into lap distance for ACC and AC Evo.
- `compare_section` compares the player's and a rival's last or best lap.

### B9. Wake word

- `race-engineer-conversation.ts` drops hands-free speech that does not open with a wake phrase, and keeps the 6-second window.

### B7. End-to-end suite

- Move the scripted model to shared support and add tool-call replies.
- Add S1–S10 and S12–S15 to the default suite. S11 is covered by unit and integration tests, see the [voice chat checklist](browser-smoke-only/VoiceChat.md).

## Order

B1, then B2, B4 and the B6 agent in parallel, then B3 and B5, then the B6 route, then B7. S1–S15 need the UI plan finished.

## Risks

| Risk | Handling |
|---|---|
| Query work delays telemetry | Queries read prepared state; benchmark with the largest grid |
| Cloud provider is slow | Status in the prompt, parallel tools, 15 s limit, measured slow warning |
| Fast models pick the wrong tool | Distinct tools; check choices with real fast models before release |
| Rival data differs per game | Confirm the source table against recordings before building `get_gaps` |
| Reading disturbs the recording | Read-only access to confirmed bytes; S14 compares recordings. Check sharing on Windows |
| Live and recorded frames give different dynamics | Compare both paths with the panel resolvers |

## Verification

| Work | Proof |
|---|---|
| B2, B3 | Recorded-session integration tests against independently calculated values: AC3, AC6–AC11, AC15, AC16, E1–E9, E19, E20 |
| B4 | Tests that read a real file at many cut points while it is written: AC17, AC18, E21–E24. Existing recorder tests pass unchanged |
| B5 | Frame-by-frame comparison with the panel resolvers for every game: AC19, AC20, E25–E28 |
| B6 | Route tests with the scripted model: AC4, AC5, AC12, E10, E11, E13, E14 |
| B7 | S1–S15 pass and results are recorded |
| B8 | Unit tests with driven laps, the AC Evo pipeline test and S16, S17: AC22, E33–E35 |
| B9 | Conversation tests with a controlled clock and S18: AC21, E31, E32 |
| All | Existing callout baselines unchanged; `bun run typecheck`; `bun run lint` |

After S1–S15 pass, ask 10 varied questions with one real fast provider. Record tool choice and time to first sentence, aiming for a median under 3 seconds. If no key is available, report it as not run.

## Done when

Every contract criterion and edge case has passing evidence as mapped in the contract, and any check that could not run is listed.
