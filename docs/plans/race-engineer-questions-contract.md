# Ask the Race Engineer: contract

Status: approved. Plans: [backend](race-engineer-questions-backend-plan.md) · [UI](race-engineer-questions-ui-plan.md)

ADR: [Race Engineer answers from live tools](../adr/0028-race-engineer-answers-from-live-tools.md)

## Outcome

During a live session the driver asks the Race Engineer anything about the current race, by voice or text. The engineer says he is checking, callouts carry on as usual, and a short spoken answer follows.

## Decisions

| Area | Decision | Reason |
|---|---|---|
| Acknowledgement | Fixed lines, sent by Bun before any model call returns | Instant; works with a slow provider |
| Facts | Tools read session data; all arithmetic happens in code | The model only words results |
| Data access | Specialised tools for common questions, general tools for everything else in the session | No question fails only because nobody wrote a tool for it |
| Live state | The live worker answers queries; the main thread runs the model | Model calls must not touch telemetry processing |
| Control | Bun owns the whole conversation: speech recognition, acknowledgement, model, speech synthesis, order, pausing and errors | One place decides; every window stays in step |
| Client | Sends microphone audio or typed text, plays the radio stream, shows the state it is given | No conversation logic in the browser |
| Playback | The backend radio plays answers in the same stream as callouts | Answers and callouts cannot overlap or come from different windows |
| Voice input | AI Chat's voice chat, with the same **Hands-free** and **Push to talk** modes; the driver chooses. Typed text also works | One voice system |
| Mode setting | Shared with AI Chat (`aiChatVoiceMode`), including its Hands-free default | A mode picked in either place applies to both |
| Provider | Own Race Engineer provider and model, falling back to AI Chat | A driver can keep a slow, strong chat model and a fast engineer |

## Asking

- **Typed:** `POST /api/race-engineer/ask` with `{ text }`, 1 to 300 characters after trimming, and `X-Game-Id`. Returns HTTP 202 with `{ questionId }`, or 400 for an invalid body.
- **Spoken:** the client streams microphone audio over AI Chat's existing listening socket, marked for the Race Engineer. When recognition finishes, Bun asks the question itself; the transcript does not return to the client first.
- **Cancel:** `DELETE /api/race-engineer/ask`.
- Language and voice mode come from settings, not the request.
- **Wake word:** with `raceEngineerWakeWord` on, hands-free speech is a question only when it opens with a phrase from `packages/shared/platform/voice-chat/wake-word.ts` in the callout language. The phrase alone waits 6 seconds for the question. It is checked in the existing on-device transcript, after the check for the radio's own voice. Push to talk and AI Chat ignore the setting.
- One question runs at a time. A newer one replaces the older. A session change ends it with `session-changed`.

## State

Bun broadcasts `EngineerConversationV1` to every client on each change and on connect: phase, question, answer so far, error and the slow-model flag. The client renders it and keeps no copy of the rules.

Types: `packages/shared/racing/live/engineer-questions.ts`.

## Answer audio

1. Bun splits the answer into sentences and synthesises them.
2. It sends each finished sentence to the radio worker, which mixes it into the one audio stream described in the [radio audio contract](radio-audio-stream-contract.md).
3. The radio worker reports `finished`, `failed` or `muted`. Bun then sends the next sentence.
4. A new question or **Cancel** stops the sentence at once.

If no client is left to play the radio, Bun stops speaking; the answer stays visible as text. If another page or the desktop app is open, it takes the radio over and the answer goes on there.

## Limits

| Limit | Value |
|---|---|
| Spoken answer | 2 sentences asked for. Bun stops the model after 3 sentences or 400 characters, for every provider |
| Model output | Final answer 150 tokens, tool steps 300; 1,024 each if reasoning cannot be turned off |
| Model calls | At most 3: up to 2 tool rounds, then an answer with tools disabled. Tools may run in parallel |
| Total time | 15 seconds, then `timeout`. Each call gets only the time left; no retry after 5 seconds |
| One live query | 2 seconds; 3 seconds for lap recordings and session history |
| Follow-up memory | Last 4 exchanges and the last car discussed, same session, server memory only |
| Unspoken sentence | Dropped 20 seconds after it arrives |

The stream limit is needed because the ChatGPT subscription adapter ignores token limits.

The prompt always includes position, lap, place gaps and this track's section names, so common questions need one model call.

## Callouts come first

1. The radio worker owns the channel. A callout or announcement cuts an answer sentence at once, and an answer sent during one is ignored.
2. When the channel is free again, Bun plays the cut sentence again from the start.
3. The callout queue and its rules do not change. An answer never enters it.
4. A new question clears the acknowledgement and any unspoken sentences.

AI Chat pauses while the radio speaks, as the radio audio contract describes. That includes answers.

## Tools

All tools are read-only and cover only the current session.

```ts
type EngineerToolResult<T> =
  | { status: "ok"; asOfLap: number | null; limitations: string[]; data: T }
  | { status: "unavailable"; reason: string }
  | { status: "ambiguous"; options: string[] };
```

| Tool | Input | Returns |
|---|---|---|
| `get_race_status` | none | position, class position, lap, race length, flags, pit state |
| `get_gaps` | `target` | gap, trend, catch estimate, plus that car's last and best lap, pit state and tyres where reported |
| `get_pace` | none | recent laps, best, average, sector times |
| `get_section_time` | optional `section`, `reference` | one section's times, delta, braking and throttle difference; without a section, the 3 biggest losses |
| `get_fuel_strategy` | none | fuel, laps of fuel left, laps and fuel to the finish, active plan's next stop |
| `get_lap_records` | none | own full laps with this car on this track over every session: all-time best, fastest, best and laps of each session, and the best in every other car |
| `get_race_strategy`, `simulate_plan`, `list_stint_history` | what-if inputs | active pit strategy and alternatives, whole-race simulations, measured stints |
| `get_setup_issues`, `compare_lap_consistency`, `compare_laps` | lap ids | setup symptoms, corner consistency and a comparison of two saved laps |
| `save_note` | `note` | adds one line to the session notes; the only tool that writes |
| `get_rivals` | none | every other car, nearest first: number, name, position, side, gap, last and best lap, pit state, virtual energy left, incidents and track cuts |
| `get_car_dynamics` | optional `section`, `laps` | balance, grip use, slip, lockups, G-forces and suspension by corner phase |
| `get_lap_trace` | `lap`, optional `section`, `channels` | samples and statistics from a lap recording, including the unfinished lap |
| `get_session_data` | `topics`, `channels`, `search`, `target` | any current value, with units |
| `get_session_history` | `kind`, `target`, lap range | laps, stints, positions or events so far |

`reference` is `session-best` (default) or `all-time-best`. Values keep their source meaning under the [semantic rules](../reference/semantics.md). A channel the game does not provide is `unavailable`, never estimated from a different one.

### Gaps and targets

`target` is `next`, `behind`, `leader`, `last-discussed`, a driver name, a car number or a position.

- `next` is the car one place ahead **in class**. It is never simply the nearest car on track.
- `last-discussed` is the last car in an answer, or `next` if there was none. A failed question does not change it.
- In practice and qualifying, `next` compares best lap times and returns no race gap. AC Evo also gives `onTrackGapS` in every session.
- A name matching several cars returns `ambiguous`.

| Game | Gap source |
|---|---|
| F1 25 | `gap-to-ahead` of each car, by position |
| iRacing | Difference in `gap-to-leader` between class neighbours. Never `relative-gap`, which is the nearest car on track |
| LMU | Difference in `time-behind-leader` between class neighbours |
| ACC | The player's own neighbour gap, only when that car is in the same class |
| AC Evo | Gap trend used by the callouts, timed from car positions. RaceIQ follows every car, so a car number, or a name from the standings, finds any of them. Cars may be a lap apart, and the answer says so. Without the standings, a position or the leader is `unavailable` |
| Forza Motorsport, AMS2, GT7 | `unavailable` |

F1 25 is confirmed by recording. iRacing, LMU and ACC match the parsers, but no recording has usable race gaps yet.

### Laps to catch

At each player start/finish crossing, record the gap to every car with a gap source. Keep the last 10 crossings. A usable change is between two consecutive crossings with no known pit visit, caution or invalid lap for either car. Flags the game does not provide are listed in `limitations`.

Take the last 5 usable changes. With gap $g$, mean reduction $\bar{d}$, standard deviation $s$ and count $n$, the estimate is $\lceil g / \bar{d} \rceil$ laps.

```ts
interface CatchEstimate {
  state: "estimate" | "too-early" | "too-close-to-call" | "not-closing" | "in-pit" | "lapped";
  gainSPerLap: number | null;   // positive always means the gap is shrinking
  laps: number | null;
  atLap: number | null;
  beforeFinish: boolean | null; // null when race length is unknown
  stopDueFirst: boolean | null; // null without an active plan
}
```

- $n < 3$ → `too-early`.
- $|\bar{d}| < 0.05$ s, or $|\bar{d}| < s/\sqrt{n}$ → `too-close-to-call`.
- $\bar{d} < 0$ otherwise → `not-closing`.
- A target a lap or more away → `lapped`.
- `behind` uses the same calculation: how soon that car reaches the player.
- The estimate is for reaching the car, not passing it.

### Section times

- `section` accepts a corner name, turn number, sector or `last-corner`.
- Loss = mean section time over the last 5 full laps, including laps invalid for track limits, minus the reference lap's time there. Pit, out and other invalid laps are excluded.
- Section times stay pending until the lap detector confirms the lap and its validity.
- Fewer than 2 comparable laps → `unavailable`. The all-time reference is `unavailable` until it has loaded.
- An unknown or ambiguous section returns `ambiguous` with the closest options.
- A cause is returned only when brake or throttle markers exist for both laps.

### Car dynamics

`get_car_dynamics` uses the same formulas as the replay and analysis data panel, so he and the panel agree.

| Topic | Existing formula |
|---|---|
| Understeer and oversteer, with severity | `resolveBalance`, `steerBalanceFromSignals` |
| Grip use and closeness to the limit | `resolveGripDemand`, `frictionCircleUtil` |
| Lockup and wheelspin | `resolveWheelStates`, `semanticWheelDynamics` |
| Slip ratio, slip angle, lateral slip | `resolveWheelMetric` |
| Suspension bias | `suspensionCompressionBias` |

```ts
interface CornerDynamics {
  section: string;
  phase: "entry" | "middle" | "exit";
  lapsMeasured: number;
  understeerShare: number | null; // 0..1 of cornering time
  oversteerShare: number | null;
  severity: number | null;        // 0..1, from the panel formula
  lockups: number | null;
  wheelspins: number | null;
  metrics: Record<DynamicsMetric, {
    min: number; mean: number; max: number; unit: string;
    source: "direct" | "exact" | "high";
  } | null>;
}

type DynamicsMetric =
  | "gripUse" | "slipRatio" | "slipAngle" | "lateralSlip"
  | "lateralG" | "longitudinalG" | "suspensionBias";
```

- Phases come from recorded frames. Entry: corner start until brake falls below 5%. Middle: until throttle passes 20%. Exit: until the corner ends. A corner taken without braking has no entry phase.
- Only cornering time counts for balance, using the existing speed and lateral G limits.
- Without a section, it returns the 3 corners with the strongest imbalance.
- `laps` is `current`, `last` or `recent`, the last 5 full laps, including laps invalid for track limits. A pattern needs at least 2 of them; otherwise it is described as one event.
- A metric hidden in the panel for a game is `unavailable` here. AMS2 slip angle is also `unavailable`: replay estimates it from car geometry that only the client loads.
- He may link balance to measured inputs. Setup suggestions are general, given only when asked, and never applied.

### Lap recordings

RaceIQ writes each live lap to its own file. `get_lap_trace` reads it, including the lap still being written.

- `lap` is `current` or a lap number from this session. If a restart repeated the number, the newest is used and its lap ID returned.
- `channels` takes 1 to 4 names or search terms.
- The reader opens the file read-only and uses only bytes the writer has confirmed. It ignores a partly written last frame, frames before the lap start, and frames that may belong to the next lap.
- It never waits for, flushes, locks or delays the recorder.
- A just-finished lap stays readable while it is being published.
- The result has at most 40 evenly spaced samples per channel, statistics from every recorded frame, and how much of the lap is covered.
- The server chooses the file. The model can never supply a path.
- For live values, `get_session_data` stays the source: the file is slightly behind the car.

### Any session data

```ts
interface SessionDataQuery {
  topics?: string[];   // up to 3 catalog groups, such as "engine" or "tires"
  channels?: string[]; // up to 20 exact names
  search?: string;     // for example "brake bias"
  target?: string;     // defaults to the player
}
```

- Names come from the telemetry catalog and are resolved on demand from the latest packet. The live frame does not grow.
- Everything the game reports is readable, including tyres, damage, weather, the car's setup and rival data. Internal diagnostics and account or driver ID numbers are excluded.
- Matching happens on the server. It returns the best 20 values and the names of up to 40 others. A per-car array counts as one value, for the chosen car.
- Each value has its name, unit and state. Missing or stale values are marked, not guessed.

### Session history

- `kind` is `laps`, `stints`, `positions` or `events`. At most 30 rows.
- Completed laps and stints come from the database.
- Positions, pit states and race events are kept in worker memory, per lap. A worker restart loses them, and he says so.

## Fast models

- Recommend `claude-haiku-5-5` and RaceIQ's existing DeepSeek recommendation. Other providers show general advice until a model has been measured.
- After 3 answers, if the median time to the first sentence is above 6 seconds, show that the chosen model is slow and suggest a faster one.

## Acceptance criteria

| ID | Criterion |
|---|---|
| AC1 | The acknowledgement starts before the first model response. |
| AC2 | The callouts delivered in a replay are identical with and without a question, on web and desktop. A paused answer restarts its cut sentence. |
| AC3 | Every tool value matches session state when the tool ran. |
| AC4 | A new question replaces the pending one. A session change cancels it. |
| AC5 | Each error code gives a clear message and leaves callouts working. |
| AC6 | Section times and loss ranking match values computed from the same recorded laps. |
| AC7 | An unknown or ambiguous section or driver makes the engineer ask which one. |
| AC8 | With fewer than 2 comparable laps, he says there is not enough data. |
| AC9 | Causes appear only when marker data supports them. |
| AC10 | The target and gap follow the target rules and the per-game source table. |
| AC11 | The catch estimate follows the formula and states above. |
| AC12 | Answers never exceed 3 sentences or 400 characters, on every provider. |
| AC13 | The Race Engineer provider is independent of AI Chat. Fast models are recommended and slow answers show a warning. |
| AC14 | Both AI Chat voice modes work for race questions. The driver can switch mode in the radio, and the choice is remembered. |
| AC15 | Every channel available for the game, except the excluded ones, is readable and matches the latest packet. |
| AC16 | Session history answers match the laps, stints, positions and events recorded so far. |
| AC17 | The unfinished lap can be read from its recording. Its values match the finished recording over the same distance. |
| AC18 | Reading a lap while it is being written changes nothing in the recording and loses no frames. |
| AC19 | Each listed dynamics metric gives the same value as the data panel for the same frame. |
| AC20 | Balance answers name the corner and phase, separate a pattern from a single event, and never use a metric the game cannot support. |
| AC21 | With the wake word on, hands-free speech without the phrase causes no question and no model call; with it, one answer. |
| AC22 | A rival comparison matches both cars' recorded times through the same section, uses complete laps only, and says when the game cannot support it. |

## Edge cases

| ID | Case | Handling | Criteria |
|---|---|---|---|
| E1 | Leading the race | Say so; give the gap behind | AC10 |
| E2 | Lapped or other-class car between | Skipped using class position | AC10 |
| E3 | Target in the pits | `in-pit`, no estimate | AC11 |
| E4 | Catch falls after the finish | `beforeFinish: false`, stated aloud | AC11 |
| E5 | Erratic or tiny gain | `too-close-to-call` | AC11 |
| E6 | Target changes mid-history | History is stored per car, so no reset is needed | AC11 |
| E7 | Game has no rival data | `unavailable`; he says "Sorry, that data isn't available", then the reason | AC3 |
| E8 | Practice or qualifying | Lap-time comparison | AC10 |
| E9 | Track without curated corners | Detected sections or sectors, without invented names | AC7 |
| E10 | Reasoning uses up the token cap | Larger cap; empty output becomes `provider-failed` | AC5, AC12 |
| E11 | Live worker restarts or stops replying | `no-live-session`; memory is cleared | AC5 |
| E12 | Radio muted | Answer shown as text only | AC5 |
| E13 | Question unrelated to the race | One-sentence refusal | AC12 |
| E14 | Driver names contain instructions | Tool output is treated as data; tools cannot change anything | AC3 |
| E15 | Speech model missing | Typed questions still work; voice offers AI Chat's existing download | AC5 |
| E16 | Hands-free hears the engineer or a callout | Bun knows what is being spoken and drops matching speech, using AI Chat's echo rules | AC14 |
| E17 | AI Chat voice is on when race questions start | One owns the microphone; starting one stops the other | AC14 |
| E18 | Mode changed while listening | The unfinished question is discarded and listening restarts in the new mode | AC14 |
| E19 | A broad question matches too much data | Best 20 values and other names; the model narrows once or asks the driver | AC12, AC15 |
| E20 | RaceIQ started mid-session | History covers only what was recorded, and he says so | AC16 |
| E21 | The last frame is only partly written | Ignored; earlier frames are used | AC17 |
| E22 | The lap ends during the read, or has just ended | Read from the kept snapshot; the answer names the lap number | AC17 |
| E23 | Lap just started, or nothing written yet | Says there is not enough of the lap yet | AC17 |
| E24 | Recording is off, failed or removed, or saved laps cannot be read | `unavailable`; live tools still work | AC17 |
| E25 | Wheelspin or lockup on a straight | Counted as wheelspin or lockup, never as balance | AC20 |
| E26 | Game lacks slip data | Uses only what the panel supports for that game, or says it is unavailable | AC19, AC20 |
| E27 | Understeer on entry and oversteer on exit in one corner | Reported separately by phase | AC20 |
| E28 | Kerb strike, spin or off-track moment | Reported as one event, excluded from the pattern | AC20 |
| E29 | The page playing the radio closes during a callout or answer | Another open page takes over; with none left, the rest of the answer is shown as text | AC2, AC5 |
| E30 | Hands-free picks up a stray word | Under two words is ignored, with no model call | AC14 |
| E31 | The wake phrase is said alone | Waits 6 seconds for the question, then ignores speech again | AC21 |
| E32 | He or a callout says "engineer" | The radio's own voice is dropped before the phrase is looked for | AC21 |
| E33 | A rival's lap has a pit visit, caution, reported invalidity or missing data | Never compared; the previous complete lap is used, or `unavailable` | AC22 |
| E34 | The game does not say whether a rival's lap was valid, or gives only coordinates | Answered with that limitation | AC22 |
| E35 | The game does not report other cars, the rival left, or a sector is asked for | `unavailable` with the reason | AC22 |

## End-to-end scenarios

Owner: backend. They run in the existing Playwright suite against the real app, using recorded sessions, typed questions and the scripted model in `apps/e2e/support/fake-model.ts`.

| ID | Setup and action | Expected | Covers |
|---|---|---|---|
| S1 | Delay the model 3 s; ask for the gap | Acknowledgement plays first; answer follows | AC1, AC3 |
| S2 | Replay with spotter and engineer lines, with and without a question; once with two pages open, closing the one that plays the radio during an answer | Same callouts heard; no overlap; cut sentence restarts; the other page takes over | AC2, E29 |
| S3 | Ask twice quickly; change session while pending | Only the second is answered; then cancelled | AC4 |
| S4 | No provider; provider error; 15 s stall; worker restart; radio muted | Matching message each time; callouts continue | AC5, E11, E12 |
| S5 | Recorded laps with a slow corner, an invalid lap, a pit lap and a corner without markers | Ranking matches the independent calculation; no cause without markers | AC6, AC9 |
| S6 | Unknown corner; duplicate driver name; one lap only; a track without curated corners | Clarifies; reports not enough data; invents no names | AC7, AC8, E9 |
| S7 | Closing, dropping back, erratic, too few laps, late catch, being caught, an overtake | Correct state and lap count | AC11, E4, E5, E6 |
| S8 | Leading; multi-class traffic; pitting target; qualifying; no rival data | Correct target or explanation | AC10, E1, E2, E3, E7, E8 |
| S9 | Model returns 10 sentences, also through the ChatGPT adapter; empty output; off-topic question; hostile driver name | Answer cut at the limit; safe failure or refusal | AC12, E10, E13, E14 |
| S10 | Set a separate provider; answer slowly three times | Correct provider called; warning shown | AC13 |
| S11 | Ask in each mode; use the talk key with RaceIQ focused; switch mode mid-question and reload; play a callout and a stray word while hands-free; start AI Chat voice; remove the speech model | Answered in both modes; choice kept; no self-questions; one microphone owner; download offered | AC1, AC14, E15, E16, E17, E18, E30 |
| S12 | One question per supported game with no specialised tool, such as brake bias; ask for everything once | Correct value; caps hold | AC15, E19 |
| S13 | Ask about earlier laps, stints, positions and incidents; repeat with a recording joined mid-session | Matches recorded history; gap in history stated | AC16, E20 |
| S14 | Ask about the current lap mid-lap, just after the start, and as it crosses the line; stop recording and ask again; compare the final recording with an identical run without questions | Values match the finished lap; decoded frames and counts are identical; clear message without a recording | AC17, AC18, E22, E23, E24 |
| S15 | Ask about balance with entry understeer and exit oversteer, straight-line wheelspin, a single spin, and a game without slip data | Same values as the panel; correct corner and phase; no false oversteer; clear message when unavailable | AC19, AC20, E25, E26, E27, E28 |
| S16 | Compare named corners with the car ahead after a recorded F1 lap | The time lost matches the game's own distances within 0.05 s, three frames, because the game refreshes other cars late | AC22 |
| S17 | Compare without a section; ask in qualifying | Three biggest losses, largest first; clear message when unavailable | AC22, E33, E34, E35 |
| S18 | Wake word on, chatter, then a question opening with the phrase | Only the addressed question is asked | AC21, E31, E32 |

Two checks need more depth than the app can show, so integration tests cover them in addition: every channel and dynamics metric for every game (AC15, AC19), and a file cut at every kind of partial frame (E21).

S11 and S18 are unit and integration tests; the [voice chat checklist](browser-smoke-only/VoiceChat.md) names them. These need a manual check on Windows: the global talk key, microphone use while the game has focus, and reading a recording while it is written.

If no recording contains a needed race situation, build a `.riqdump` with `bun run fixtures:create` and record its origin.

## Out of scope

Pit or setup commands (reading the setup is in scope), questions about past sessions, a rival's braking and throttle points, sector comparison with rivals, and direct wheel-button input. Drivers can map a wheel button to the push-to-talk key in their wheel software.
