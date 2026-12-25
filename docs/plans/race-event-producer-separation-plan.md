# Race event producer / Race Engineer consumer separation

Status: approved.

ADR: [Decision record](../adr/0024-race-events-separate-from-race-engineer-policy.md)

## Problem

Race event detection and Race Engineer callout policy are mixed together:

- `supportedHandlers` (`packages/live-engineer-core/src/race-engineer-triggers/dispatch.ts`) runs a detector only when the per-game callout cell in `src/callouts/games/*` is `"supported"`. Callout policy decides which events exist.
- Detectors live in `src/callouts/blocks/*` and hold speech decisions: settle/debounce before reporting, one-pick-per-frame ranking, and `severity` (e.g. `damageReportedFromZones` in `blocks/car-health.ts`).
- `spoken: true|false` lives on event definitions in `src/callouts/types.ts`.
- `LiveEngineerVoiceEngine` compensates for those producer rules (`NO_COOLDOWN_EVENTS`, severity → priority mapping).
- Spotter events reach the engine on a second topic, `proximity-radar/spotter-events` (`packages/backend-core/telemetry/live-pipeline.ts`), and replay calls `engine.consumeSpotterEvents` separately (`src/live-engineer-replay.ts`), even though Spotter is a Race Engineer family.

## Outcome

- **Producer — race event detectors:** report what happened. Gated only by fresh source data. No callout status, `spoken`, severity, or speech timing.
- **Consumer — Race Engineer** (`LiveEngineerVoiceEngine`), spotter included: one policy table decides what is spoken, priority, settle, cooldown, quiet windows and expiry.
- What the driver hears is unchanged.

## Scope

In:
- `packages/live-engineer-core/src/callouts/**`, `src/race-engineer-triggers/**`, `src/live-engineer-voice-engine.ts`, `src/live-engineer-replay.ts`, `src/spotter-tracker.ts`, `src/proximity-radar.ts` (event emission only), `package.json` exports.
- `packages/backend-core/telemetry/live-pipeline.ts` (wiring only).
- `packages/tooling-catalog/src/race-engineer/**`, `apps/backend/scripts/live-engineer/write-callout-baselines.ts`, `apps/backend/test/benchmarks/race-engineer-trigger-catalog.bench.ts`.
- Tests in `packages/live-engineer-core/test/**`, `apps/backend/test/live-engineer/**`, and the external importers listed under Affected components.
- Architecture docs for the live voice engine.

Out:
- Callout wire protocol `LiveEngineerCalloutMessageV3` / voice-line messages (`contracts/engineer-contracts.ts`): unchanged.
- Rendered text, locales, audio catalog, `contracts/damage-callouts.json` vocabulary.
- Client and dev replay UI (`packages/live-engineer/ui/**`): no change. `LiveEngineerSessionReplayV1` keeps its shape.
- Strategy events from `race-strategy` (durable bus): already a separate producer; untouched.
- Opponent pace tracker: untouched.
- New callouts or new detectors.

## Contract (producer → consumer)

Authoritative for both sides. Lives in `packages/live-engineer-core/src/race-events/contracts.ts` once implemented.

```ts
interface RaceEventV1 {
  eventId: string;            // `${streamId}/${timelineEpoch}/${sourceSequence}/${family}/${eventKey}/${index}`
  family: RaceEngineerEventFamily;   // includes "Spotter"
  eventKey: string;           // unchanged from today's trigger eventKey
  subjectId?: string;
  payload: Readonly<Record<string, RaceEngineerTriggerValueV1>>;  // facts only; may gain fact fields (e.g. damage `critical`)
  evidenceSemanticIds: readonly string[];
  sessionId: string;
  timelineEpoch: number;
  sourceSequence: number;
  sessionTimeMs: number;
  source: RaceEngineerEventSource;
}

interface RaceEventBatchV1 {
  streamId: string; sessionId: string; timelineEpoch: number; sourceSequence: number; sessionTimeMs: number;
  context: RaceEngineerTriggerContextV1;
  events: readonly RaceEventV1[];   // spotter events included, same ordering rule as today (catalog order, then emission order)
  semanticFrame: LiveResolvedSemanticFrame;
}
```

Rules:
- Bus topic `race-events/batch` (transient). `proximity-radar/spotter-events` and `race-engineer/trigger-batch` are removed; no aliases.
- One batch per semantic frame, published even when `events` is empty (today's behaviour).
- Event keys stay as today; only `severity` is removed. Any severity that encodes a source fact (e.g. damage `critical` from `damage-callouts.json`) moves into `payload`.
- Detector gating: a detector runs when its `requires` IDs are fresh per its `gate` (`all` / `any`), using today's `familyGate` semantics. Phase 0 showed the per-game `supported` / `noData` / `notBuilt` cells describe detector and data availability, not speech (no game overrides `spoken`, severity, cooldown or settle), so they stay as producer coverage data; only `supported` detectors run. The per-game detector table carries no speech flags.
- Producer state that defines a fact stays in the producer: edge detection, hysteresis that defines a threshold crossing, rearm after a fact clears.
- Consumer policy owns: whether to speak, variant `spoken`, priority, settle/debounce for speech, one-per-frame ranking, cooldown group, quiet windows, expiry.

Policy table (consumer), keyed by game and event key:

```ts
interface CalloutRule {
  speak: boolean | ((variant: string) => boolean);
  priority: "urgent" | "high" | "normal" | "low" | ((event: RaceEventV1) => Priority);
  settleMs?: number;
  rank?: (events: readonly RaceEventV1[]) => RaceEventV1 | undefined;
  cooldown: "default" | "none";
  quietMs?: number;
  expiresMs?: number;          // default 12_000 (today)
}
```

## Acceptance criteria

- **AC1 — producer independence:** no module under the producer imports callout policy, `spoken`, or the voice engine. Enforced by a fallow architecture boundary rule; `fallow architecture` passes.
- **AC2 — data-only gating:** setting a policy rule to `speak: false` for an event does not change the produced event stream for any replay preset.
- **AC3 — no severity on events:** `RaceEventV1` has no `severity`; the voice engine derives priority from policy.
- **AC4 — spotter unified:** spotter events arrive only in `race-events/batch`; `spotter-events` topic and `consumeSpotterEvents` entry point are gone; live and replay use the same path.
- **AC5 — unchanged driver output:** for every `ENGINEER_REPLAY_PRESETS` preset, the ordered stream of selected callouts and voice lines (`family`, `eventKey`/`textKey`, render parameters, `sessionTimeMs`, priority) equals the pre-refactor baseline.
- **AC6 — unchanged capabilities:** per-game, per-family capability states shown in the coverage report and capability snapshot match the pre-refactor snapshot, except gate entries for events whose callout was `notBuilt` but whose data exists (now reported as produced-not-spoken, listed explicitly in the PR).
- **AC7 — no compensation hacks:** `NO_COOLDOWN_EVENTS` and the inline severity → priority mapping are removed; behaviour lives in policy rules.
- **AC8 — tooling:** `race-engineer:catalog:check`, `bench:race-engineer` and `write-callout-baselines` run against the new modules; the coverage report joins produced events with policy.
- **AC9 — performance:** `bench:race-engineer` per-frame time within 10 % of the pre-refactor run on the same machine.
- **AC10 — clean cutover:** old exports (`callouts/types`, `callouts/games`, `race-engineer-triggers/*`) removed or renamed with every importer migrated; no re-export shims.

## Edge cases

| ID | Case | Handling | AC |
|---|---|---|---|
| E1 | Damage changes several zones in one frame | Producer emits one event per changed zone; policy `rank` picks one per frame (today's `outranks` order) | AC5 |
| E2 | Damage value flickers before settling | Producer emits each level change; policy `settleMs` speaks only a level held for the settle window, matching today's `pending`/`since` | AC5 |
| E3 | Damage level drops then rises (repair, reset) | Producer emits both changes; policy reports the rise as new damage, as today's rearm does | AC5 |
| E4 | Event produced but policy has no rule for game | Not spoken; recorded as `decision: no-rule` in replay annotations | AC2 |
| E5 | Game/stream/session switch mid-run | Producer resets detector state on stream key change (today's behaviour); policy clears settle/cooldown/quiet state on `timelineEpoch` change | AC5 |
| E6 | Source data stale then fresh again | Detector restarts from fresh state as today (`ready` reset); no spurious first-frame events | AC5 |
| E7 | Spotter + race event in the same frame | Both in one batch; policy priority decides order (spotter `urgent`), same result as today's interleave | AC4, AC5 |
| E8 | Silent marker events (`spoken: false`, e.g. `opponent-lap-completed`, spotter position count) | Still produced; policy `speak: false`; voice engine still uses them for internal state | AC2, AC5 |
| E9 | Event with no data source for a game today but callout `notBuilt` | Not produced (no detector entry) | AC6 |
| E10 | Event whose detector exists but callout was `notBuilt` | Phase 0: no such case; `notBuilt` cells have no detector. Capability snapshot must stay identical | AC6 |
| E11 | Engine disabled (`isEnabled` false) | Producer still publishes; consumer drops batch, as today | AC5 |
| E12 | Empty batches every frame | Still published; consumer cost bounded; checked by AC9 bench | AC9 |

## Approach and phases

### Phase 0 — baseline (main session) — done

Findings ([classification](race-event-producer-separation-classification.md)):
- Speech rules inside the producer are limited to: severity on every emit, damage settle and one-zone-per-frame ranking (`blocks/car-health.ts`), flag settle (`FLAG_SETTLE_MS`, `blocks/race-control.ts`), spotter hold / clear / still-there / stale timing (`spotter-tracker.ts`), and `spoken` flags in `callouts/types.ts`. Everything else speech-related already lives in the voice engine and becomes policy rules.
- Per-game cells are producer coverage data (see Contract).
- Replay presets do not exercise: spotter, tyres, water, penalties, DRS, rain, incidents, hazards, multiclass, driver swaps, race time, session end, push-now, fuel-to-finish, pit exit, pre-lights start, GT7. Those need targeted producer + policy tests that reproduce today's spoken result.
- Spoken baselines (`spoken-<preset>.json`) pin `sourceSequence`, stage, family, action, priority, render payload, rendered text, segments and audio line. `timelineMs` is wall-clock derived and excluded. Two consecutive runs match.
- `bench:race-engineer` best total before refactor: 41 586 ms (5 runs, 290 901 frames).

- Extend `write-callout-baselines.ts` snapshot with the selected-callout / voice-line stream per preset (today it pins the trigger stream and capabilities).
- Generate and commit baselines from current `main` behaviour. Record a `bench:race-engineer` run.
- Classification table: [race-event-producer-separation-classification.md](race-event-producer-separation-classification.md).

### Phase 1 — contract and policy table
- Add `src/race-events/contracts.ts` (contract above) and `src/race-engineer/policy/`. Built shape: one `rules.ts` holding a `CalloutRule` per `RaceEventKey` (`speak`, `priority`, `cooldown`, `expiresMs`, optional `settleMs`/`staleMs`/`quietMs`/`packRadiusM`/`urgentFlags`/`wheelDetachedRank`/`spotter`, optional stateful `filter`) plus per-game overrides in `GAME_PRIORITY_OVERRIDES`; `RaceEnginePolicy` (`engine.ts`) routes each batch through the rules and filters (`flags.ts`, `damage.ts`, `position-gain.ts`, `spotter.ts`). Batches carry `lifecycle` (`rearmed`/`stale` families) so filters reset and pause with the producer; events with no rule are reported through `onNoRule` (replay `decision: no-rule`). Behaviour is identical to the pre-split data.
- Add fallow boundary rule: `race-events/**` must not import `race-engineer/**`, `callout-locales/**`, or the voice engine.

### Phase 2 — producer
- Move detectors from `callouts/blocks/*` to `race-events/detectors/*`; per-game detector lists to `race-events/games/*` (requires + gate only).
- Replace `supportedHandlers` filter with data-only gating; rename `RaceEngineerTriggerCatalog.consume` → `RaceEventDetector.detect`.
- Strip `severity` from emits; move source facts (e.g. damage `critical`) into payload.
- Move speech rules tagged in Phase 0 out of detectors (damage settle/rank first; then session, opponents, strategy, race-control, conditions).
- Spotter: `ProximityRadar`/`SpotterTracker` facts emitted into the batch; spotter speech timing tagged `speech` moves to policy.

### Phase 3 — consumer
- Voice engine subscribes only to `race-events/batch`; applies policy (speak, settle, rank, priority, cooldown, quiet, expiry).
- Remove `NO_COOLDOWN_EVENTS`, inline severity mapping, `spotter-events` subscription, `consumeSpotterEvents`.
- `live-pipeline.ts`: publish one batch; delete spotter topic publish.
- `live-engineer-replay.ts`: single path; annotations keep `LiveEngineerSessionReplayV1` shape.

### Phase 4 — tooling, tests, docs
- Coverage catalog generator joins detectors with policy; regenerate `docs/reference/race-engineer-coverage.html` and JSON.
- Migrate tests: detector tests assert facts; policy tests assert speech rules (settle, rank, cooldown) with targeted cases E1–E3, E5, E7.
- Update live voice engine architecture doc; `UNRELEASED.md` `### Internal` note.

Phases 2 and 3 are one milestone: the repo must build and AC5 must pass at each commit, so they land together.

## Affected components

- `packages/live-engineer-core` (main work), `packages/backend-core/telemetry/live-pipeline.ts`, `packages/tooling-catalog/src/race-engineer/**`, `apps/backend/scripts/live-engineer/write-callout-baselines.ts`, `apps/backend/test/benchmarks/race-engineer-trigger-catalog.bench.ts`.
- External test importers: `apps/backend/test/integration/live-strategy/acc-fuel-scenarios.test.ts`, `live-engineer-phrase-catalog.test.ts`, `apps/backend/test/unit/runtime/live-engineer-websocket.test.ts`, `packages/game-f1-2025/test/unit/f1-telemetry-contract.test.ts`, `packages/game-iracing/test/integration/iracing-ibt-reader.test.ts`, `packages/game-lmu/test/unit/e2e/backend/lmu-adapter.test.ts`.

## Validation (E2E)

Entry point: recorded telemetry replayed through the real pipeline (`write-callout-baselines` replay presets, the same path `bench:race-engineer` drives via the dev replay route).

| Scenario | Setup | Action | Expected | Covers |
|---|---|---|---|---|
| S1 driver-output equivalence | Phase 0 baselines | `bun test apps/backend/test/integration/live-engineer/callout-baselines.test.ts` | Callout + voice-line streams equal baseline for every preset | AC5, E1–E3, E5–E8, E11 |
| S2 event stream review | Same presets | Regenerate event-stream baseline | Diff vs old trigger stream contains only: removed `severity`, added fact fields, newly produced not-spoken events (E10). Reviewed and re-pinned | AC3, AC6, E10 |
| S3 policy independence | Test flips every policy rule to `speak: false` | Replay all presets | Event stream identical to S2; zero callouts | AC2, E4, E8 |
| S4 spotter path | AC Evo / ACC multi-lap presets with traffic | Replay | Spotter callouts identical to baseline; no `spotter-events` publications | AC4, E7 |
| S5 live websocket | `apps/backend/test/unit/runtime/live-engineer-websocket.test.ts` | Run | Callout messages over WS unchanged | AC5 |
| S6 capabilities | `callout-baselines.test.ts` capability test | Run | Matches snapshot except listed E10 entries | AC6, E9 |
| S7 tooling | `bun run race-engineer:catalog:check`, `bun run bench:race-engineer` | Run | Check passes; bench within 10 % | AC8, AC9, E12 |
| S8 boundaries | `fallow architecture` | Run | No producer → policy imports | AC1 |
| S9 cutover | `bun run typecheck`, `bun run lint` | Run | No stale imports or exports | AC10 |

Targeted unit tests only for policy rules (settle, rank, cooldown, epoch reset) that S1 cannot isolate.

## Risks

- **Silent timing drift** (settle/rank moved from producer to consumer). Mitigation: S1 compares exact `sessionTimeMs` of every callout.
- **Bus ordering:** today spotter and trigger topics can interleave; merging into one batch may reorder callouts within a frame. Mitigation: S4; policy priority reproduces today's order, any intentional difference is called out before re-pinning.
- **Producing more events** (E10) adds per-frame cost. Mitigation: S7 bench gate.
- **Baseline gaps:** presets may not exercise every family (e.g. damage zones, flags). Mitigation: Phase 0 classification lists families without preset coverage; each gets a targeted policy test.

## Delivery

- Orchestrated: Phase 0 scout; Phase 2 split across workers by detector block file; Phase 3 one worker; main session integrates and runs gates once per milestone.
- Milestone commits: after Phase 0+1, after Phase 2+3, after Phase 4.
- ADR recorded once this plan is approved.
