# Live Voice Engineer Engine

## Scope
See [Session Engineer Replay and Semantic Availability](decisions/session-engineer-replay-and-semantic-availability.md) for debugger replay boundaries and fail-closed semantic lifecycle.

This document describes **voice-line triggers**, not the full semantic coverage inventory.

Current production voice output includes:

- **Opponent pace** — evaluates the player's completed lap against valid opponent lap facts.
- **Spotter** — detects a car alongside the player and announces occupancy transitions.
- **Race Engineer events** — source-backed session, strategy, car-health, and condition changes, with per-game availability. Damage/fault announcements follow the contract below.

The event catalog contains 24 automatic event names plus `Spotter`. That catalog is a source-coverage contract and semantic-input inventory; it is not a claim that all 25 event families currently emit RaceIQ voice lines.

## End-to-end trigger path

```mermaid
flowchart TD
  packet["Telemetry packet"] --> projector["LiveTelemetryProjector"]
  projector --> frame["Resolved semantic frame"]
  frame --> engine["LiveEngineerVoiceEngine.consume"]

  engine --> spotter{"Spotter source available?"}
  spotter -->|F1 25 geometry| geometry["SpotterObserver.observe"]
  spotter -->|ACC UDP realtime cars| accUdp["ACC Broadcast UDP snapshot"]
  spotter -->|iRacing CarLeftRight| native["SpotterObserver.observeNative"]
  geometry --> spotterEvent["Spotter state transition"]
  accUdp --> spotterEvent
  native --> spotterEvent

  engine --> facts["Collect valid opponent lap facts"]
  facts --> lap{"Completed player lap?"}
  lap -->|no| wait["Wait for next frame"]
  lap -->|yes| pace["OpponentPaceTracker.createCandidate"]
  pace --> runtime["LiveEngineerRuntime"]
  runtime --> policy["Expiry · dedupe · cooldown · queue · priority"]
  policy --> selected["Selected candidate"]

  spotterEvent --> render["Renderer"]
  selected --> render
  render --> messages["Callout + voice-line contracts"]
  messages -->|callout text| ws["WebSocket broadcast"]
  messages -->|voice line| station["Radio station (radio worker)"]
  station --> gate{"Radio enabled?"}
  gate -->|muted| muted["Report muted"]
  gate -->|enabled| audio["Synthesize line text with Pocket TTS"]
  audio --> mix["Radio effect · beeps · mix · pacing"]
  mix --> client["One audio client plays the PCM packets"]
  mix --> status["Report started / completed / failed"]
  spotterEvent -. high-priority preemption .-> station
```

The server decides **whether a line exists and what it says**. The radio station in the backend decides **whether the line is enabled and when it plays**. Audio clients, the desktop app or a browser, only play the packets they receive.

## Voice-line families and triggers

### 1. Opponent pace

One candidate is considered when a new completed player lap is observed.

A candidate is rejected when any of these conditions hold:

- no valid player lap number or lap time;
- player lap is invalid, in pit, or under caution;
- required player identity, class, session, or competitor arrays are missing;
- opponent arrays are missing, mismatched in length, or larger than 64 entries;
- opponent is the player car;
- opponent lap is missing, non-positive, in pit, or invalid;
- no source-backed opponent fact is available for the player's class;
- the same participant has not completed a newer lap;
- the same candidate was already emitted in this timeline.

Opponent facts are collected before the player-lap transition is evaluated. The first frame arms the engine; a later increase in player lap number is required before a player pace candidate can be created.

The benchmark is:

- **practice/qualifying/hotlap**: fastest robust opponent lap in the player's class;
- **race**: fastest opponent's median of the most recent three valid laps.

The resulting relation selects the spoken line:

| Relation | Condition | Priority | Example |
|---|---:|---:|---|
| `fastest-in-class` | Player is more than 0.1% faster than benchmark | high | “Fastest in class.” |
| `setting-race-pace` | Race session and absolute delta is at most 0.1% | normal | “You are setting the current race pace.” |
| `within-class-pace` | Player is up to 0.3% slower than benchmark | low | “You are X from class pace.” |
| `off-class-pace` | Player is more than 0.3% and at most 5% slower | normal | “You are X off class pace.” |
| `outlier-lap` | Player is more than 5% slower | high | “That lap is X off class pace.” |

The automatic line expires after 12 seconds. The runtime queue is capped at three candidates and uses priority, source sequence, candidate expiry, session/timeline identity, semantic dedupe, and the opponent-pace cooldown group before delivery.

### 2. Positional spotter

Spotter events are generated from occupancy transitions, not lap completion.

Implemented states:

| State | Trigger |
|---|---|
| `car-left` | A qualifying opponent first enters the player's left overlap zone |
| `car-right` | A qualifying opponent first enters the player's right overlap zone |
| `still-there` | Existing overlap remains after 3 seconds; repeats no more often than every 3 seconds |
| `three-wide-left` | Existing left overlap remains and at least two opponents occupy the left side on a repeat check |
| `three-wide-right` | Existing right overlap remains and at least two opponents occupy the right side on a repeat check |
| `clear-left` | Previously announced left overlap is absent for at least 500 ms |
| `clear-right` | Previously announced right overlap is absent for at least 500 ms |

The geometric spotter qualifies opponents only when they are inside the lateral/longitudinal track zone, are not too far apart in speed, are connected, and are not in the pit. Formation laps, pit context, caution context, invalid speed, and speeds below 2.78 m/s suppress spotter output.

`clear-left` and `clear-right` are valid text callout states, but currently render with no audio segment. They do not produce a spoken clip.

Source-specific spotter paths:

- **F1 25**: computes relative opponent position from player/opponent world X/Z, player yaw, speed, connectivity, and pit status.
- **ACC**: consumes competitor positions, yaw, speed, and pit/location from the ACC Broadcasting Network Protocol UDP snapshot; shared memory supplies player position, yaw, and speed.
- **iRacing**: consumes native `identity.car-left-right`; values map to left, right, both sides, and three-wide occupancy before the same hysteresis state machine runs.

Spotter lines are high priority and expire after 2 seconds. They bypass the opponent-pace runtime queue, are emitted directly, and therefore can preempt an in-progress lower-priority pace line in the radio station.

## Per-game availability

See [Opponent Callout Capabilities and Phasing](decisions/opponent-callout-capabilities-and-phasing.md) for the accepted capability matrix, telemetry prerequisites, replay limits, and delivery phases.

Current production contract:

- **Opponent pace**: F1 25, ACC, and iRacing, implemented and production-supported behind the existing release gates.
- **Spotter**: ACC and iRacing, implemented and production-supported behind the existing release gates.
- **F1 25 spotter**: detector implemented from projected competitor geometry; not production-enabled.
- **AC Evo and FM 2023**: opponent pace and spotter unavailable because complete source-backed competitor evidence is absent.
- **LMU**: damage/fault announcements only. Other Race Engineer families, opponent pace, and spotter remain unavailable.

The release gate requires `featureFlags().liveSpotterEngineer` (on everywhere except release binaries built by `compile-release.ts`) from `@raceiq/runtime-config/feature-flags`, plus subsystem support for the game. “Production-supported” does not mean every frame has valid evidence; missing, stale, invalid, or misaligned opponent facts fail closed.

ACC uses two concurrent sources:

- `AccSharedMemoryReader` parses the existing physics, graphics, and static pages for player state.
- `AccBroadcastClient` registers an ACC Broadcasting Protocol v4 UDP client on `127.0.0.1:9000` (overridable with `ACC_BROADCAST_HOST`, `ACC_BROADCAST_PORT`, `ACC_BROADCAST_PASSWORD`, and `ACC_BROADCAST_COMMAND_PASSWORD`).

Broadcast state is joined by `carIndex`; source status is attached to `packet.acc` and carried through the semantic frame and live wire context. Only available snapshots expose competitor arrays. Raw UDP/lifecycle evidence and frame receive clocks are retained in canonical ACCB metadata alongside unchanged ACCP shared-memory frames. If the source is absent, stale, malformed, or incomplete, opponent baselines reset silently and player telemetry remains usable.

Unavailable means silent by design. The engine does not fabricate opponent facts or fall back to raw packet-specific guesses.

Engineer Replay reconstructs ACC through a replay-local instance of the same state machine and retains resolver state/freshness plus per-frame source status. Source profile evidence comes from actual records, not diagnostic strings. Old ACCP/ACCTEST recordings remain opponent-unavailable. Capture/reconstruction and deterministic fixtures are implemented; accepted native persisted-replay support remains blocked pending the real-game and human audio checks in the capability ADR. Existing voice release gates are unchanged.

## Radio delivery

Every voice line carries its spoken `text`; the radio station asks the engine on the main thread for it, where a managed Pocket TTS server synthesizes a WAV in the cloned voice. Phrase text lives in `packages/live-engineer/assets/phrases/catalog.json`; `segmentIds` remain phrase identities for dev tools and replay, not audio files. The optional voice pack is a voice-clone sample pack (`manifest.json` plus `<voiceId>.safetensors`, source in `packages/live-engineer/assets/voices/`); `packages/live-engineer-core/audio-package.json` pins engine compatibility, pack revision and language. When the pack is installed, Pocket TTS uses its default voice; otherwise the embedded `aussie-short.safetensors`. Synthesis failure reports `failed` with `tts-unavailable`; text callouts remain usable. See [pack tooling](../../packages/tooling-build/src/build/README.md#live-engineer-voice-pack) and the [live TTS contract](../plans/remove-qwen-clips-contract.md).

The radio station runs in the radio worker (`apps/backend/src/radio-worker/`). The live worker sends voice lines and proximity beeps to it directly, and statuses return to the voice engine that produced the line, so a busy main thread does not delay the radio. Audio clients connect to `/api/live-engineer/audio`, learn the worker's direct port there and move to it; clients that cannot reach the port get the same packets on the first socket. One ready client gets the audio: the desktop app first, else the browser connected longest. See the [radio audio stream contract](../plans/radio-audio-stream-contract.md).

A voice line does not guarantee audible output. The station applies these gates:

1. The line queue selects the current voice line.
2. Spotter and race-engineer settings independently gate playback.
3. Disabled lines report `muted` with `radio-disabled` and advance the queue.
4. Enabled lines are synthesized from `text`, report `started` when audio begins, then report `completed`.
5. Blocked audio (no client is ready), synthesis failure or undecodable output report `failed` with a typed reason.
6. A new spotter line preempts a current opponent-pace line and removes queued pace lines behind the active spotter.
7. A slow-car, stopped-car or incident line cuts off any line except a spotter or another of these warnings. Their wording is a small fixed set per language that the server synthesizes ahead of time with the spotter lines, so they start without synthesis delay.
8. The saved radio volume is applied while mixing. Clients have no volume of their own.
9. The station stops and forgets its lines when the session changes, its timeline restarts or the radio worker restarts.

Proximity beeps mix with speech and do not depend on the radio settings or the release gate for spoken lines.

## Race Engineer trigger inventory

The semantic coverage contract currently names these automatic events:

`Position`, `LapCounter`, `Timings`, `LapTimes`, `Opponents`, `Penalties`, `PitStops`, `Fuel`, `Battery`, `WatchedOpponents`, `Strategy`, `RaceTime`, `TyreMonitor`, `EngineMonitor`, `DamageReporting`, `PushNow`, `FlagsMonitor`, `ConditionsMonitor`, `OvertakingAidsMonitor`, `FrozenOrderMonitor`, `Ratings`, `MulticlassWarnings`, `DriverSwaps`, and `SessionEndMessages`.

Per-game support for each event is declared in the race event registry at `packages/live-engineer-core/src/race-events/`, which detects events independently of the Race Engineer; the callout rules live in `packages/live-engineer-core/src/race-engineer/policy/`. `bun run race-engineer:catalog` regenerates `docs/reference/race-engineer-coverage.html` and the matrix JSON from the registry and the policy, and `bun run race-engineer:catalog:check` fails when they are stale.

The inventory distinguishes implemented detectors from unavailable families and production gates. Current implementations include source-backed session/position/lap, fuel/strategy, timing, car-health, weather/flags, and selected adjacent-opponent events in addition to opponent pace, positional spotter, and exact-pace response. Game-specific requirements in `RACE_EVENT_DETECTORS` and executable semantic mappings are authoritative; inventory membership alone promises neither a ready detector nor spoken output. Watched-opponent and rating capabilities remain unavailable without their required source and user-selection contracts.

### Fuel warning baselining

Volume-based fuel warnings arm from `fuel.remaining-volume` and treat `fuel.fuel-per-lap` as optional so the estimate can arrive after the session baseline. When a reliable estimate is present on the first active frame, the starting low/critical tier is latched to preserve startup and reconnect suppression. If the estimate is missing initially, the handler arms without tier latches; the first later reliable estimate is evaluated normally and may warn. Temporary loss of the per-lap estimate preserves warning latches and restarts any settling period. Invalid volume resets the baseline. FM-2023's laps-remaining warning path is unchanged.

Known limitation: the handler cannot distinguish a reconnect whose estimate arrives after the first active frame from a continuous-session late-arriving estimate. Such a reconnect may therefore warn once its reliable estimate arrives. Reconnects with an immediately available estimate keep startup suppression.

### Damage announcements

`packages/live-engineer-core/contracts/damage-callouts.json` owns component identifiers, source semantics, supported games, and spoken vocabulary: percentage components carry a `part` noun phrase that the renderer places into stage-specific wording (light: "taken a small hit, we should be fine to continue"; heavy: "looking quite bad"; severe: "badly damaged, box for repairs"), and single-stage components carry `lines`, seeded variants of one human sentence (light bodywork: "You've got some dents on the left, we should be fine to continue."). The detector, renderer, and audio generator consume this vocabulary; regions never imply a more specific mechanical diagnosis.

| Game | Supported damage/fault announcements | Interpretation |
| --- | --- | --- |
| F1 25 | Individual front wings, rear wing, floor, diffuser, sidepod, engine, gearbox, each tyre and brake; DRS/ERS faults; engine blown/seized | Named native damage percentages and explicit fault flags. Wear is excluded. |
| ACC / AC Evo | Front, rear, left, right bodywork; ACC only: unspecified bodywork for the centre source region; AC Evo only: suspension at each corner (light/heavy/severe) | Raw bodywork readings only: source scale is undocumented, so no percentages or calibrated severity. Mechanical damage outranks bodywork from the same crash so it speaks first, and bodywork follows once it settles. Bodywork reports once per zone, then speaks again when its raw reading at least doubles since the last report. AC Evo's centre reading is the sum of the four regions, so it has no callout of its own. AC Evo `suspensionDamage` is a 0–1 fraction projected to percent; ACC leaves it unpopulated ("not used in ACC"), so ACC has no suspension callouts. |
| AMS2 | Aero, engine, suspension and brake at each corner (light/heavy/severe) | Native 0–1 damage fractions projected to percent, same 5%/30%/60% bands as F1. Only damage reporting is enabled. |
| iRacing | Coolant/oil temperature, fuel/oil pressure warnings, engine stalled; mandatory/optional repairs | Captures `EngineWarnings`, `PitRepairLeft`, and `PitOptRepairLeft`. Warning bits are not engine-damage measurements. Limiter and unknown bits are ignored. |
| LMU | Flat tyre and detached wheel at each corner | Explicit native wheel flags, ordered FL/FR/RL/RR. Unsupported markers remain unknown per corner without suppressing valid neighboring corners. Only damage reporting is enabled. |
| Forza Motorsport | None | No supported source damage fields; no inferred announcements. |

Each component requires three seconds in the same severity band. F1 percentage damage is healthy at `<=5`, light above `5`, heavy at `>=30`, and severe at `>=60`; values outside `0–100` are invalid. ACC/Evo bodywork uses the existing raw detection floor `>0.05`, without a heavy band. Binary flags accept only booleans or numeric `0/1`; repair timers require finite nonnegative seconds and report only while positive.

New damage and each escalation (light to heavy to severe) can speak independently of other damaged components. One matured component speaks per frame; remaining candidates stay pending. Detached wheels outrank flat tyres, same-wheel flat warnings are suppressed while detached, and explicit engine failures suppress generic engine damage. Unchanged damage does not repeat. Healthy data rearms that component. Missing, stale, or invalid data cancels only its pending debounce; source/session resets require fresh qualification. Older recordings/checkpoints without new optional fields remain readable.

The 87 component/stage phrases replace vague zone/heavy-zone and generic damage phrases. Events carry `{ component, level, value }`, rendered as `race-engineer.damage-${component}`, `race-engineer.damage-heavy-${component}` or `race-engineer.damage-severe-${component}`. Unknown components and unsupported stages fail closed. Damage uses detector-owned debounce/rearming rather than the generic 60-second cooldown. Consumable wear, pressure/slip-based diagnoses, and speculative game fields are excluded.

Voice packs live in [SpeedHQ/raceiq-voices](https://github.com/SpeedHQ/raceiq-voices), one per callout language; its README covers adding and releasing voices. Packs and the Pocket TTS engine install into one shared directory (`LIVE_ENGINEER_SHARED_DIR`; override with `RACEIQ_LIVE_ENGINEER_DIR`). The installed app uses `%LOCALAPPDATA%\RaceIQ\live-engineer` (`$XDG_CACHE_HOME`/`~/.cache` elsewhere); development runs use the dev cache `<os tmpdir>/raceiq-dev-cache/live-engineer`, so every worktree and `DATA_DIR` reuses one download. RaceIQ downloads the engine (`pocket-tts-v3.3.0` release of the same repository) from Live Engineer settings, or in development with `bun run voice:engine:install`. `RACEIQ_VOICE_DOWNLOAD=1 bun install` makes root `postinstall` (`voice-pack.ts ensure`) download the engine and every language pack missing from the dev cache; offline installs only warn. Without the flag nothing downloads, so the in-app download and install flow stays testable. Install a pack into a development checkout with `bun run voice:pack:install <lang>`.

## Extension rule

New voice families should follow the same boundary:

1. resolve source-backed semantic values in the live projector;
2. detect a state transition in a server-side tracker;
3. create a versioned callout contract with session, timeline, sequence, priority, and expiry;
4. render deterministic text and catalog segment IDs;
5. let the runtime or explicit high-priority path select delivery;
6. let the radio station report playback status.

Do not add a line by reading raw game packets in the renderer or by making a client infer racing state.

## Source map

- `packages/live-engineer-core/src/live-engineer-voice-engine.ts` — orchestration and trigger dispatch
- `packages/live-engineer-core/src/opponent-pace-tracker.ts` — completed-lap benchmark and relation classification
- `packages/live-engineer-core/src/race-events/spotter-observer.ts` — observes cars beside the player; the Race Engineer policy decides overlap callouts
- `packages/live-engineer-core/src/live-engineer-renderer.ts` — text and segment rendering
- `packages/live-engineer-core/src/live-engineer-runtime.ts` — queue, priority, expiry, dedupe, cooldown
- `packages/live-engineer-core/src/race-events/` — race event detection: per-game support for every event (`games/`), shared detectors (`detectors/`), the detector (`detector.ts`), dispatch, and the generated matrix (`matrix.ts`, `generated/`)
- `packages/live-engineer-core/src/race-engineer/policy/` — Race Engineer callout rules: priority, cooldown, spoken status, spotter timing
- `docs/reference/race-engineer-coverage.html` — generated per-game coverage matrix (`bun run race-engineer:catalog`)
- `packages/live-engineer-core/contracts/engineer-contracts.ts` — WebSocket message contracts
- `packages/telemetry-core/src/telemetry/live/semantics.ts` — per-game semantic requirements
- `packages/shared/telemetry/live/race-engineer-coverage.ts` — event/group semantic coverage matrix
- `packages/capture-formats/src/acc/broadcast-protocol.ts` — ACC Broadcasting Network Protocol v4 binary parser/encoder
- `packages/game-acc/src/broadcast-client.ts` — ACC UDP registration and receive lifecycle
- `packages/capture-formats/src/acc/broadcast-state.ts` — ACC entry-list/realtime join and semantic snapshot
- `packages/live-engineer/server/` — voice-pack service and routes, Pocket TTS engine and `/api/live-engineer/tts`, dev preview and Engineer Replay routes; the backend injects WebSocket broadcast and session storage
- `packages/live-engineer/server/radio/` — radio station: line queue, WAV decoding, radio effect, beeps, mixing and packet pacing
- `apps/backend/src/radio-worker/` — worker that runs the station, its audio sockets, client election and the channels from the live worker and main
- `packages/live-engineer-core/contracts/radio-audio-contracts.ts` — audio stream messages and packet format
- `packages/live-engineer/ui/store.ts` — callouts shown in the browser
- `packages/live-engineer/ui/` — radio dock, settings section and onboarding step, rendered through a client-supplied host (`contracts/ui-host.ts`); `ui/dev/` holds the development speech and Engineer Replay tools (`contracts/dev-host.ts`)
