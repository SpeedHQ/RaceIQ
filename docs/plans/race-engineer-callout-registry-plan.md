# Race Engineer callout registry plan

Status: final — awaiting approval to start S0. Backend and tooling only; no UI or API contract
change. Facts checked against the code are in [Verified facts](#verified-facts); items
still to confirm are in [Open items](#open-items-resolved-in-s0-before-fan-out).

## Decisions

- Behaviour parity is mandatory and proven by characterization fixtures written on
  today's code first ([Parity with today](#parity-with-today)).
- One intended difference: Spotter family capability follows the radar.
- Second intended difference (user decision after S0): a game × event whose gate needs
  an id the telemetry catalog marks `unavailable` for that game is `no-data`, never
  `supported`. S0 found 36 such game × family pairs (gt7 13; the rest listed in the S0
  report). Real telemetry never carries those ids, so live callouts do not change; the
  synthetic characterization fixtures that feed them, the AC6 capability/gate snapshots,
  and the derived gates change for exactly those cells. S5 may edit only those fixture
  cases (fire → silent) and regenerate only those snapshot entries; any other fixture or
  snapshot diff still fails AC13/AC6. The same applies to fixtures that call a family
  trigger directly for a game whose family gate is `[]` today (lmu, ams2, gt7): the
  family is never available in production there, so those cells are `not-built` and
  their direct-call fixtures become silent.
- Execution: orchestrated (four area workers, one independent checker); the main
  session commits each verified milestone. Milestones: (1) characterization fixtures
  and baselines green on today's code; (2) S0 types and exit gate; (3) S1–S4
  integrated; (4) S5 dispatch rewire with parity proven; (5) generator, hook, CI, docs.
- Shared reference-parity contract and a generated TypeScript module are out of scope.
- Packaging: the registry lives in the existing `@raceiq/live-engineer-core` workspace
  package and is reached only through explicit `exports` entries; the generator lives in
  `@raceiq/tooling-catalog` and depends on it by package name. No new package: one for
  the registry would need the trigger contracts from `live-engineer-core` while
  `live-engineer-core` dispatches through it, which is a cycle.
- No Effect in the registry, handlers or dispatch: they are synchronous pure functions
  on the per-frame path with no I/O, async or typed failures, `live-engineer-core` has
  no `effect` dependency, and AC10 forbids per-frame allocation. The generator CLI
  follows the existing plain telemetry-catalog generator in the same package.
  Effect's dependency injection and requirement tracking were considered and rejected
  for this change:
  - Handlers have no services to inject; their inputs (frame, context, state) are
    arguments, and tests build them directly.
  - The guarantees are about a static table. Mapped types give all four: every game
    answers every event and variant; `supported` only with the ids present; `noData`
    only with an id absent; only declared variants emitted. Effect's requirement
    channel could express the second alone (a service tag per telemetry id, a layer
    per game). It cannot prove absence and has no form for the other two.
  - That one guard would cost a tag per telemetry id, per-frame values modelled as
    services, and an effect run per handler per frame.
- Branch: all work lands on a new branch, `race-engineer-callout-registry`, cut from
  `Snazzie/persist-pit-estimates-show-stint-average-tire-we-2` and merged back into it
  by pull request. Nothing is committed to the base branch directly, so the whole change
  is dropped by not merging, or undone by reverting one merge commit. Each milestone is
  its own commit, so a later milestone can be reverted without losing the earlier ones.
  **Prerequisite:** the base branch currently holds 263 staged, uncommitted files, and
  they include the code this plan refactors (the `race-engineer-triggers/player/*` and
  `opponents/*` files exist only as staged renames, not in `HEAD`). That work is
  committed on the base branch by its owner before the new branch is cut. Otherwise
  "today's code" has no commit to branch from, the parity baseline has nothing fixed to
  compare against, and a revert would not separate the two changes. This plan file is
  committed with that base work or as the first commit of the new branch.
- Worker rule override (user-confirmed, this task only): a characterization-fixture
  worker may run its own fixture file (`bun test <its file>`), because expected payloads
  must be observed from today's code. Workers still run no other tests, typecheck, lint
  or builds; the main session runs every gate.
- Confirmed defaults: per-game registrations stay in `live-engineer-core`; the generator
  CLI stays plain; no prose behaviour document (fixture test names are the write-up).

## Problem

Per-game support for Race Engineer callouts lives in `if (frame.simulator === …)`
branches spread across `packages/live-engineer-core/src/race-engineer-triggers/`, plus
hand-maintained requirement maps in `race-engineer-triggers/catalog.ts`. The coverage
document (`docs/reference/race-engineer-coverage.md`) is written by hand from reading
that code, so it drifts and contradicts itself (for example, its spotter row ignores the
proximity radar, which is what drivers actually hear).

## Outcome

- One constant, `GAME_CALLOUTS`, answers every game × event id × variant. Runtime
  dispatch, runtime gating, `capabilities(game)` and the generated matrix all read it.
  Nothing is copied by hand.
- The compiler rejects: a game that leaves an event or variant unanswered, a handler
  that reads a semantic it did not declare, a "supported" claim on a game that lacks a
  required semantic, a "no data" claim when the data exists, and an emitted variant
  that was not declared.
- A generator writes the committed capability matrix (JSON and coverage doc). A commit
  hook regenerates it and a CI check fails when it is stale.
- No change to which callouts fire, when, or how fast the engine runs.

## Scope

In scope:

- Event id and variant list, handler and registration types
  (`live-engineer-core/src/callouts/`).
- Building-block handlers: current trigger logic moved and parameterised, with declared
  reads and no `simulator` branches.
- One registration module per game: `fm-2023`, `f1-2025`, `acc`, `ac-evo`, `iracing`,
  `lmu`, `ams2`, `gt7` (GT7: every event `not-built`).
- `RaceEngineerTriggerCatalog` dispatches through a precomputed per-game handler list;
  family gates are derived from the registered handlers.
- Proximity spotter registered as a radar-sourced event.
- Spotter family capability follows the radar (user decision): the one intended
  behaviour change. See [Gates and capabilities](#gates-and-capabilities-behaviour-preserved).
- Per-game availability types added to the telemetry catalog's generated types.
- Generator (`bun run race-engineer:catalog`), check command, commit hook, CI gate,
  generated JSON and Markdown, handler fixture tests, replay stream baseline,
  performance check.

Out of scope:

- New callouts or changed firing conditions. LMU proximity spotter stays `not-built`.
  A `both-sides` spotter variant is a separate change after this lands.
- Strategy-pipeline events (`race-engineer-triggers/strategy-events.ts`): unchanged path
  and not in the matrix; the doc header states they are excluded.
- UI showing available callouts per game (the JSON makes this possible later).
- The reference-parity contract in `packages/shared/telemetry/live/`
  (`race-engineer-callout-contract.ts`, `race-engineer-coverage.ts`). It answers a
  different question (does each reference semantic id have a RaceIQ source, per game)
  and drives which ids are projected. It stays as is; one test ties the registry to it
  (see [Relation to the shared contract](#relation-to-the-shared-contract)).
- A generated TypeScript module of the matrix: nothing consumes it. The JSON is the
  only machine-readable output until a consumer exists.
- Moving registrations into game packages (avoids five new package dependencies; only
  F1 and iRacing packages depend on `live-engineer-core` today).
- Renderer text, voice-engine priority, locales, and the internals of `gap-trend.ts`,
  `proximity-radar.ts`, `live-engineer-voice-engine.ts` and
  `live-engineer-semantic-input.ts`. Their `simulator` branches stay.

## Design

```mermaid
flowchart TD
  TC[Telemetry catalog<br/>per-game mapping kinds] -->|generated type| AV["TelemetryAvailableId&lt;G&gt;"]
  EV[CALLOUTS<br/>event ids, variants, spoken flag] --> H[Handlers<br/>requires / readiness / optional / emits]
  AV --> REG
  H --> REG[GAME_CALLOUTS<br/>every game × event × variant]
  REG -->|rejects gaps and false claims| TS[bun run typecheck]
  REG --> RT[Runtime dispatch<br/>family gate = union of requires + readiness]
  REG --> CAP["capabilities(game)"]
  REG --> GEN[buildMatrix generator]
  GEN --> JSON[race-engineer-catalog.generated.json]
  GEN --> MD[race-engineer-coverage.md]
  HOOK[lefthook pre-commit<br/>regenerate + git add] --> GEN
  CI[ci:check-race-engineer<br/>regenerate, byte-compare] -->|stale → fail PR| JSON
  CI --> MD
  FX[Fixture per handler variant] -->|declared reads read, declared variants fired, spoken flag true| H
  RP[Replay recordings] -->|ordered event stream| RT
```

### Drift guards

| Drift between | Guard | Strength |
|---|---|---|
| Handler reads and declared ids | `HandlerFrame<Req, Opt>` accepts only declared ids | compile |
| Building block and game identity | `HandlerFrame` and `HandlerContext` have no `simulator` field | compile |
| Gap-trend or radar event and the game's source ids | `SOURCE_IDS[source][game]` typed by `TelemetryAvailableId<G>`; `null` counts as missing | compile |
| `SOURCE_IDS` and what `GapTrendTracker` / `ProximityRadar` really read | per-game source test | test |
| Declared ids and the projected id set | every declared id is in the projector's id list | test |
| "Supported" and the game's real data | missing-id type must be `never` | compile |
| "No data" and the real gap | missing ids computed from the catalog, never typed by hand | compile |
| Emitted variant and declared variants | typed `emit(variant, payload)` | compile |
| Game, event or variant left unanswered | mapped types over `GameId`, `CalloutEventId`, `Variant<E>` | compile |
| Runtime gate, capability and matrix | all read `GAME_CALLOUTS` | by construction |
| Declared but never read or never emitted | handler fixture test | test |
| Declared `spoken` and the voice engine | handler fixture test through a real `LiveEngineerVoiceEngine` | test |
| Radar registration ids and `liveRadarSemanticIds(game)` | equality test | test |
| Handler and real game data | ordered replay stream per recording | test |
| Committed matrix files and the registry | commit hook + CI check | CI |
| Availability types and the telemetry catalog | existing telemetry catalog hook + `ci:check-telemetry` | CI |

### Event ids and variants

An event id is one matrix row. A variant is a distinct spoken line (renderer text key).
Differences in numbers only (position, car count, laps) are payload, not variants.

| Family | Event id | Variants |
|---|---|---|
| Position | `position-changed` | `position-changed` |
| LapCounter | `race-start` | `pre-lights`, `green-flag` |
| LapCounter | `final-lap` | `final-lap` |
| LapCounter | `lap-count` | `lap-completed` (lap number only; FM, LMU, AMS2) |
| LapTimes | `lap-time` | `lap-completed` (with lap time) |
| LapTimes | `pace-update` | `pace-update` |
| RaceTime | `race-time-remaining` | `race-time-remaining` |
| SessionEndMessages | `race-finished` | `race-finished` |
| SessionEndMessages | `session-ended` | `session-ended` |
| Fuel | `fuel-warning` | `fuel-low`, `fuel-critical`, `pit-this-lap`, `pit-pit-pit` |
| Strategy | `fuel-to-finish` | `fuel-save-required`, `fuel-to-finish` |
| PushNow | `push-now` | `push-now` |
| PitStops | `pit-lane` | `pit-entry`, `pit-exit` |
| FlagsMonitor | `flag-change` | `flag-change` |
| Penalties | `penalty-issued` | `penalty-issued` |
| ConditionsMonitor | `rain-changed` | `rain-changed` |
| OvertakingAidsMonitor | `drs` | `drs-open`, `drs-closed` |
| TyreMonitor | `tyre-temperature` | `tyres-cold`, `tyres-hot`, `tyres-cooking`, `tyres-normal` |
| EngineMonitor | `water-temperature` | `water-temperature-hot`, `water-temperature-clear` |
| DamageReporting | `damage-reported` | `damage-reported` |
| Timings | `gap-trend` | `gap-{ahead,behind}-{closing,growing}`, `gap-*-still-*`, `gap-*-reversed-*` (12) |
| Timings | `battle-ahead` | `battle-ahead` |
| Timings | `incident` | `incident-crash`, `incident-pileup` |
| Timings | `hazard` | `hazard-stopped-ahead`, `hazard-slow-ahead` |
| Opponents | `opponent-lap-completed` | `opponent-lap-completed` |
| MulticlassWarnings | `multiclass-traffic` | `multiclass-traffic` |
| DriverSwaps | `driver-changed` | `driver-changed` |
| Spotter | `proximity-spotter` | `car-left`, `car-right`, `three-wide-left`, `three-wide-right`, `clear-left`, `clear-right`, `still-there` |
| Spotter | `spotter-position` | `spotter-position` |

`fuel-warning` keeps the pit calls because the Forza pit window is armed by the
critical-fuel state; splitting them would add hidden cross-handler state.

Variant identity is `(family, eventKey)`: `lap-count` and `lap-time` both emit the
`lap-completed` key from different families today, and both stay.

Families remain the parent group: settings, contract groups
(`RACE_ENGINEER_EVENT_GROUPS`) and the catalog-order assertion keep using them.
`Battery`, `WatchedOpponents`, `FrozenOrderMonitor` and `Ratings` keep `unavailable`
descriptors and no event ids.

### Types (`callouts/types.ts`)

```ts
export const CALLOUTS = {
  incident: { family: "Timings", source: "gap-trend", variants: { "incident-crash": { spoken: true }, "incident-pileup": { spoken: true } } },
  /* … */
} as const satisfies Record<string, { family: RaceEngineerEventFamily; source: CalloutSource; variants: Record<string, { spoken: boolean }> }>;
export type CalloutSource = "frame" | "gap-trend" | "radar";
export type CalloutEventId = keyof typeof CALLOUTS;
export type Variant<E extends CalloutEventId> = keyof (typeof CALLOUTS)[E]["variants"] & string;

/** Type-only view of RaceEngineerTriggerFrame: same object at runtime. */
export interface HandlerFrame<Req extends TelemetryVariableId, Opt extends TelemetryVariableId> {
  ok<T = unknown>(id: Req | Opt): T | undefined;
  hasFresh(id: Req | Opt): boolean;
}
/** No `simulator`. `gapTrend` exists only for events whose source is "gap-trend". */
export type HandlerContext<E extends CalloutEventId> =
  Omit<RaceEngineerTriggerContextV1, "simulator" | "gapTrend">
  & ((typeof CALLOUTS)[E]["source"] extends "gap-trend" ? Pick<RaceEngineerTriggerContextV1, "gapTrend"> : unknown);
/** Type-only view of RaceEngineerTriggerInputV1: same object at runtime. */
export interface HandlerInput<E extends CalloutEventId, Req extends TelemetryVariableId, Opt extends TelemetryVariableId> {
  frame: HandlerFrame<Req, Opt>;
  context: HandlerContext<E>;
  sessionTimeMs: number;
}

export interface Handler<E extends CalloutEventId, Req extends TelemetryVariableId, Ready extends TelemetryVariableId,
                         Opt extends TelemetryVariableId, V extends Variant<E>, S> {
  event: E;
  method: string;               // matrix text, e.g. "checkered flag + line crossing"
  requires: readonly Req[];     // read by the handler and part of the family gate
  readiness: readonly Ready[];  // part of the family gate, not read
  optional: readonly Opt[];     // read, never gates
  gate?: "any";                 // default all-of; "any" = one fresh `requires` id opens the gate (damage)
  emits: readonly V[];
  createState(): S;
  run(input: HandlerInput<E, Req, Opt>, state: S, emit: (variant: V, payload: Payload<E, V>) => void): void;
}

type Gate<H> = H extends Handler<any, infer Req, infer Ready, any, any, any> ? Req | Ready : never;
type SourceMissing<G extends GameId, E extends CalloutEventId> =
  (typeof CALLOUTS)[E]["source"] extends infer S extends keyof typeof SOURCE_IDS
    ? (typeof SOURCE_IDS)[S][G] extends null ? `${S} source` : never
    : never;
type Missing<G extends GameId, H> = Exclude<Gate<H>, TelemetryAvailableId<G>> | SourceMissing<G, EventOf<H>>;
type Emits<H> = H extends Handler<any, any, any, any, infer V, any> ? V : never;
type EventOf<H> = H extends { event: infer E extends CalloutEventId } ? E : never;

export type Cell<G extends GameId, E extends CalloutEventId> =
  | Supported<G, E>                                   // supported(handler, { variant: notBuilt(...) })
  | { status: "no-data"; handler: HandlerFor<E> }     // noData(handler): compiles only when Missing is not never
  | { status: "not-built"; reasonCode: NotBuiltReason; why: string };

export type GameCallouts<G extends GameId> = { [E in CalloutEventId]: Cell<G, E> };
export const GAME_CALLOUTS: { [G in GameId]: GameCallouts<G> };   // callouts/games/index.ts, static imports
```

- `supported(handler, rest)` compiles only when `Missing<G, typeof handler>` is `never`,
  and `rest` must answer exactly `Exclude<Variant<E>, Emits<typeof handler>>`.
- `noData(handler)` compiles only when `Missing` is not `never`. The matrix lists the
  missing ids, computed by the generator from the same catalog the types come from.
- A variant in `rest` is answered by `notBuilt(...)` or by `noData(biggerHandler)`,
  where `biggerHandler` emits that variant. The same rule applies: it compiles only
  when the game misses one of that handler's ids, and the matrix lists them. A variant
  blocked by data is therefore never reported as `not-built`.
- A rejected `supported` or `noData` call resolves its argument to a message type
  (`{ error: "acc lacks"; ids: "fuel.level-litres" }`), so the compiler error names the
  ids instead of `never`.
- `gate: "any"` replaces the `family === "DamageReporting"` any-of special case in
  `capabilityMap`. `supported` still requires every listed id to be available, which
  holds because each game registers the damage handler with its own signal ids
  (`damageFrom([...])`), as `damageRequirements` derives them today.
- `NotBuiltReason` is the existing reason vocabulary
  (`detector-not-implemented`, `no-game-branch`, `renderer-unavailable`), so
  `capabilities(game)` keeps its current reason codes.
- Radar events use `radarEvent({ event, mode, emits })`: same `emits` shape and the
  same `supported` / `noData` rules, but no `run` and no `requires` of its own. Its ids
  are `SOURCE_IDS.radar[game]`; `ProximityRadar` stays the implementation.
- `GAME_CALLOUTS` is a plain constant: no mutable registry and no init call, so the two
  production construction sites (`backend-core/telemetry/live-pipeline.ts`,
  `live-engineer-core/src/live-engineer-replay.ts`) and the tests need no setup change.

Sample:

```ts
// callouts/blocks/strategy.ts
export const fuelFromVolume = defineHandler({
  event: "fuel-warning", method: "fuel level ÷ fuel per lap",
  requires: ["fuel.level-litres", "fuel.per-lap-litres"],   // ids illustrative
  readiness: [], optional: ["timing.laps-remaining"],
  emits: ["fuel-low", "fuel-critical"],
  createState: () => ({ tier: 0 }),
  run({ frame, context }, state, emit) {
    // context.simulator         → compile error: field does not exist
    // context.gapTrend          → compile error: event source is "frame"
    const laps = frame.ok<number>("fuel.level-litres")! / frame.ok<number>("fuel.per-lap-litres")!;
    // frame.ok("tyre.temp-fl")  → compile error: not declared
    // emit("pit-pit-pit", …)    → compile error: not in `emits`
  },
});

// callouts/games/acc/strategy.ts
"fuel-warning": supported(fuelFromVolume, {
  "pit-this-lap": notBuilt("no-game-branch", "no pit window model"),
  "pit-pit-pit": notBuilt("no-game-branch", "no pit window model"),
}),
drs: noData(drsFromFlag),
```

### Availability types (telemetry catalog)

`telemetry-catalog.types.ts` has no per-game availability today; availability is the
`games[game].kind` field in the catalog JSON. The telemetry catalog generator gains:

```ts
export type TelemetryAvailableIdByGame = { "acc": "aero.drs-active" | …; /* every GameId */ };
export type TelemetryAvailableId<G extends GameId> = TelemetryAvailableIdByGame[G];
```

An id is available when its mapping kind for that game is not `unavailable`. This file
is already regenerated by the lefthook `telemetry catalog` job and checked by
`ci:check-telemetry`, so it cannot go stale silently. A telemetry mapping changed to
`unavailable` breaks `bun run typecheck` at every `supported` cell that needs it.

### Gates and capabilities (behaviour preserved)

- Family gate for a game = union of `requires` and `readiness` over that game's
  supported trigger handlers in the family. It replaces `requiredSemanticIds` and
  `requiredSemanticIdsByGame` in `race-engineer-triggers/catalog.ts`; there is no
  separate gate map, so gate and event support cannot disagree.
- `evaluateRaceEngineerAvailability` and `capabilityMap` keep their logic (including
  `accParity` and the damage array-shape checks) and read the derived list. The
  any-of rule reads the handler's `gate: "any"` instead of the family name.
- Ids a handler reads that are not in today's gate go in `optional`; ids in today's
  gate that no handler reads go in `readiness`. An S0 test pins the derived list per
  game and family to today's `gameRequirements` output, so the split is checked, not
  judged.
- Family with no supported trigger handler for a game → unavailable, with the reason
  code from its cells (today's descriptor reasons, pinned by the AC5 snapshot).
- Radar events stay outside trigger dispatch: `ProximityRadar.feed` runs beside
  `consume`, not inside it. Capability changes in one place (user decision): a family
  is available when its trigger gate passes **or** a supported radar event of that
  family has every `SOURCE_IDS.radar[game]` id fresh. Only Spotter has radar events, so
  `capabilities(game).Spotter` becomes available for radar games that lack
  `identity.car-left-right`. Today the Spotter gate is `["identity.car-left-right"]`
  for every game except LMU and AMS2 (`[]`); the `"f1-2025": null` override falls
  through `??` to that default, and only iRacing projects the id. The capability then
  agrees with the matrix and with what the driver hears. No callout fires differently:
  the radar never reads the family capability, and `capabilities()` has no production
  caller today (tests only).

### Sources (`callouts/sources.ts`)

Some events do not read the frame directly. Gap events read `context.gapTrend`, built
by `GapTrendTracker`; the proximity spotter is `ProximityRadar`. Their per-game ids are
declared once:

```ts
export const SOURCE_IDS = {
  "gap-trend": { lmu: ["timing.gap.car-ahead", "timing.gap.car-behind"], gt7: null, /* every GameId */ },
  radar:       { /* every GameId, equal to liveRadarSemanticIds(game) */ },
} as const satisfies { [S in Exclude<CalloutSource, "frame">]: { [G in GameId]: readonly TelemetryAvailableId<G>[] | null } };
```

- `CALLOUTS[event].source` says where an event's data comes from. S0 sets `gap-trend`
  on every event whose current trigger reads `context.gapTrend`.
- `null` for a game means that game cannot feed the source: `supported` fails to
  compile and `noData` is required. The matrix lists the source ids under `requires`.
- Source ids are matrix and compile inputs only. They join the family gate only where
  today's gate already holds them (as `readiness`), so AC6 is unaffected.
- The trackers keep their internal `simulator` branches (out of scope). A test per game
  proves the declaration: fed exactly `SOURCE_IDS[source][game]`, the tracker detects
  its source; for a `null` game it detects none.

### Relation to the shared contract

`RACE_ENGINEER_CALLOUT_SEMANTIC_IDS` (shared) decides which ids the projector emits
(`telemetry-core/src/telemetry/live-projector.ts`, `live-engineer-replay.ts`).
`GAME_CALLOUTS` decides which events run. One test keeps them consistent: every id in
any handler's `requires`, `readiness` or `optional`, and every `SOURCE_IDS` id, is in
the projector's id list for that game. A handler can therefore never declare an id that
is never projected. `RACE_ENGINEER_COVERAGE` is not derived from the registry and the
generated doc header says so.

### Files

- `callouts/types.ts` — events, variants, handler, cell and registration types, helpers
  (`defineHandler`, `supported`, `noData`, `notBuilt`, `allNotBuilt`, `radarEvent`).
- `callouts/blocks/{session,strategy,car-health,race-control,conditions,opponents}.ts`
  — handlers moved from `race-engineer-triggers/player/*` and `opponents/*`,
  parameterised (e.g. `checkeredFinish`, `statusFinish`, `fuelFromVolume`,
  `fuelFromLapsRemaining`, `incidents`). Several handlers may exist per event id; each
  game picks one.
- `callouts/games/<game>/<area>.ts` — per-game cells per area plus game glue (iRacing
  flag bits, ACC phase numbers, LMU game-phase codes).
- `callouts/games/<game>/index.ts` — composes the areas into one `GameCallouts<G>`.
- `callouts/games/index.ts` — `GAME_CALLOUTS`.
- `callouts/matrix.ts` — `buildMatrix(GAME_CALLOUTS, telemetryCatalog)`, pure.
- `callouts/sources.ts` — `SOURCE_IDS` for gap-trend and radar events.
- `packages/live-engineer-core/package.json` — new `exports`: `./callouts/types`,
  `./callouts/games`, `./callouts/matrix`, `./callouts/sources` and the generated JSON.
  Existing `./race-engineer-triggers/*` exports stay (tests and callers import them).
  Owned by S0 (types, sources) and S5 (the rest).
- `callouts/generated/race-engineer-catalog.generated.json` — committed output.
- `packages/tooling-catalog/src/race-engineer/` — generator CLI and Markdown rendering.
  Adds a `@raceiq/live-engineer-core` dependency to `tooling-catalog`; no cycle.
- CI entry: `ci:check-race-engineer` in `apps/e2e/package.json` runs
  `race-engineer:catalog:check` directly; no wrapper script.

### Generated matrix

```json
{
  "format": 1,
  "events": [{
    "id": "incident", "family": "Timings", "group": "opponents",
    "games": {
      "acc": {
        "status": "supported", "source": "trigger",
        "method": "gap tracker: cars ahead stopped or slowed",
        "requires": ["timing.lap-fraction"], "readiness": [], "optional": [],
        "variants": {
          "incident-crash":  { "status": "supported", "spoken": true },
          "incident-pileup": { "status": "supported", "spoken": true }
        }
      },
      "lmu": {
        "status": "partial", "source": "trigger", "method": "native gap to car ahead",
        "requires": ["…"], "readiness": [], "optional": [],
        "variants": {
          "incident-crash":  { "status": "supported", "spoken": true },
          "incident-pileup": { "status": "not-built", "reasonCode": "no-game-branch", "why": "gap source sees one car ahead" }
        }
      },
      "fm-2023": { "status": "no-data", "method": "…", "missing": ["…"] }
    }
  }]
}
```

Event status per game: every variant supported → `supported`; some → `partial`;
otherwise the cell's own status (`no-data` or `not-built`). Variant statuses are never
merged into one reason, so mixed reasons cannot arise.

The generator is a pure function of `GAME_CALLOUTS` and the telemetry catalog: no
tracing, no fixtures, no catalog hash. It writes the JSON and
`docs/reference/race-engineer-coverage.md` (player and opponent sections; one row per
event id; a cell shows ✅, 🟡 partial with missing variants, 🔇 not spoken, ❌ no data
with missing ids, or ⛔ not built with the reason; a folded per-variant table).

### Staleness guards (commit hook and CI)

The generated JSON and coverage doc are committed. Two guards keep them
fresh, mirroring the telemetry catalog:

| Layer | Telemetry catalog today | Race Engineer catalog |
|---|---|---|
| Commit hook (auto-fix) | `lefthook.yml` `telemetry catalog` job regenerates and `git add`s the output | new `race engineer catalog` job, placed after the telemetry job: `bun run race-engineer:catalog && git add packages/live-engineer-core/src/callouts/generated docs/reference/race-engineer-coverage.md` |
| Check command | `telemetry:catalog:check` (`--check --repeat`) | `race-engineer:catalog:check` (`--check --repeat`) |
| CI gate | `ci:check-telemetry` in `apps/e2e/package.json`, run by `.github/workflows/build-test.yml`, registered in `turbo.json`, `apps/e2e/turbo.json` and `packages/tooling/ci/affected-verification.ts` | `ci:check-race-engineer`, wired in the same five places |

The hook is a convenience; CI is the gate. The hook alone leaks: `--no-verify`, GitHub
web edits, merge-button commits, and two fresh branches merging into a stale result.

Rules:

- `--check` regenerates in memory, compares bytes with the committed files and exits 1
  with `Stale <path>; run bun run race-engineer:catalog`. `--repeat` generates twice and
  compares, to catch non-deterministic output.
- Output is deterministic: sorted keys, no timestamps, no absolute paths, `\n` line
  endings. The comparison normalises line endings so a CRLF checkout on Windows does
  not fail falsely.
- Order: the Race Engineer matrix reads the telemetry catalog, so the hook job and the
  CI step run after their telemetry counterparts.
- `ci:check-race-engineer` uses `"cache": false` in the root `turbo.json`, as
  `ci:check-telemetry` does, so a cache hit can never pass a stale file. Its
  `apps/e2e/turbo.json` inputs list `packages/live-engineer-core/src/callouts/**`,
  `packages/tooling-catalog/src/race-engineer/**`, `packages/shared/telemetry/**`,
  `docs/reference/race-engineer-coverage.md` and the check script, so affected-test
  selection picks it up.
- The CI step has no `continue-on-error`.
- The hook job has a `glob` (`packages/live-engineer-core/src/callouts/**`,
  `packages/shared/telemetry/**`, `packages/tooling-catalog/src/**`), so unrelated
  commits do not pay for the generator.
- No base-branch baseline: that part of `check-telemetry-catalog.ts` is a compatibility
  check, not a staleness check. The CI script is a direct call to the check command.

### Runtime dispatch

- Game detected → build once per game from `GAME_CALLOUTS[game]`: handler array, state
  array, family membership and derived family gates.
- The exported family triggers (`triggerFuel`, `triggerTimings`, `triggerFlagsMonitor`,
  `triggerLapCounter`, …) keep their names, paths and signatures: tests call them
  directly with frames of a given simulator. Each becomes a thin dispatcher that runs
  the registered handlers of that family for `frame.simulator`, caching the per-game
  list in its state.
- Per frame: one indexed loop over this game's handlers, pushing drafts into a reused
  array; return `null` when nothing fired. No registry or JSON access, no `filter`,
  `flatMap`, `Map` lookups or closures per frame. `HandlerFrame` is a type-only view of
  the existing `RaceEngineerTriggerFrame`, so it adds no runtime cost.

## Parity with today

The refactor must be behaviour-identical, with one intended difference: the F1 25
Spotter capability (see Gates and capabilities). Parity is proven by running the same
inputs through today's code and the new code, not by reading either.

Today's behaviour is written down as executable characterization fixtures **before any
code moves**:

- One fixture file per area, written in S0 against today's exported family triggers
  (`triggerFuel`, `triggerTimings`, …), which keep their names and signatures. The
  files are committed green on today's code as the first milestone.
- For every game × event × variant that fires today: a fixture that makes it fire
  (exact `eventKey` and payload asserted), and one just outside each threshold that
  stays silent. Re-arm, cooldown and once-only rules get a multi-step fixture.
- For every game where a variant does not fire today, the same input asserts silence.
  This pins each `simulator` branch from both sides.
- Each test name states the rule in plain words with its numbers, for example
  `acc fuel-critical: fires once below 1.5 laps of fuel, re-arms after refuel`. The
  test list is the behaviour ledger: exact, per game, and unable to drift.
- Coverage check on today's code: `bun test --coverage` over the characterization and
  existing suites must reach every line in `race-engineer-triggers/player/*` and
  `opponents/*` (Bun reports line and function coverage, not branch coverage). Each
  uncovered line gets a fixture or is listed with a reason. Branches are pinned by the
  fire/silent fixture pairs above, not by the coverage number.
- After S5 the same files run unmodified. A fixture that needs editing is a behaviour
  change and goes to the user.
- The AC7 handler checks (declared ids read, spoken flag) reuse these fixture inputs;
  workers do not invent new ones.

What each layer proves:

| Layer | Proves | Limit |
|---|---|---|
| Characterization fixtures | Every firing rule, threshold and per-game branch, one family at a time | Only what a fixture states; cross-family order is not covered |
| Replay stream (AC5) | Whole-engine order and payloads on real data | Seven recordings; F1's covers opponent lap pace only |
| Capability and gate snapshots (AC6) | What each game reports as available | Not firing |
| Existing suites unchanged (AC4) | Everything already pinned | — |

Not covered by any layer, and stated as such in the handback: voice priority and
renderer text (untouched files), and real-data paths no recording exercises.

## Acceptance criteria

- **AC1** Every `GameId` answers every event id and every variant; removing either
  fails `bun run typecheck`.
- **AC2** Type-level rejections hold, proven by `// @ts-expect-error` cases in a
  type test: (a) handler reads an undeclared id; (b) handler emits an undeclared
  variant; (c) `supported` on a game missing a required id; (d) `noData` on a game that
  has every required id; (e) `supported` leaving a non-emitted variant unanswered;
  (f) a handler reading `context.simulator`; (g) a `frame`-source handler reading
  `context.gapTrend`; (h) `supported` for a gap-trend event on a game whose
  `SOURCE_IDS` entry is `null`; (i) a variant answered with `noData(handler)` on a game
  that has every id of that handler.
- **AC3** No comparison of `frame.simulator` / `context.simulator` against a game id
  remains in `callouts/blocks/` or `race-engineer-triggers/` (excluding
  `strategy-events.ts`); game-specific trigger logic exists only under
  `callouts/games/`. Dispatch by lookup (`GAME_CALLOUTS[simulator]`) is allowed.
- **AC4** Existing tests pass unchanged: everything under
  `packages/live-engineer-core/test/` (trigger, voice-engine and replay suites,
  including direct calls to exported family triggers) and
  `apps/backend/test/integration/routes/engineer-recording-presets.test.ts`.
- **AC5** Replay stream: for every `ENGINEER_REPLAY_PRESETS` entry, the ordered list of
  `(frame sequence, family, eventKey, payload)` from `runLiveEngineerSessionReplay`
  equals the pre-refactor baseline exactly.
- **AC6** `capabilities(game)` for every game, and the family gate id list for every
  game and family, equal the pre-refactor snapshots, with one listed exception:
  `Spotter` is available for each game whose `proximity-spotter` cell is supported
  (the diff is exactly the radar-supported games without `identity.car-left-right`,
  listed in S0; candidates `f1-2025`, `acc`, `ac-evo`; any other diff fails). For every game,
  `capabilities(game).Spotter` availability equals "some Spotter event is supported and
  its ids are fresh".
- **AC7** Handler fixtures: for every handler and every variant in its `emits`, a
  fixture makes the handler emit that variant; across a handler's fixtures every
  `requires` and `optional` id is read and no `readiness` id is read; the emitted
  event, fed through a real `LiveEngineerVoiceEngine`, produces a callout message
  exactly when `CALLOUTS[event].variants[variant].spoken` is true.
- **AC8** `bun run race-engineer:catalog:check` passes. It runs as
  `ci:check-race-engineer` in `build-test.yml`; changing a registration without
  regenerating fails the step, naming the stale file. Committing through lefthook
  regenerates and stages the generated files, so the same change committed normally
  passes CI.
- **AC9** Generated doc shows `proximity-spotter` supported for iRacing, ACC, F1 25 and
  AC Evo, `not-built` for LMU, `no-data` for Forza and AMS2; `incident-pileup`
  not supported for LMU; every cell's text comes from the registry (no hand-written
  notes); the doc lists events that no replay recording exercises.
- **AC10** Performance: total `RaceEngineerTriggerCatalog.consume` time over 20 full
  passes of every replay recording within 10% of baseline, measured with baseline and
  candidate runs interleaved (5 pairs, best of each); a frame that fires nothing
  returns `null`.
- **AC11** Source and projection tests pass: for every game, `GapTrendTracker` and
  `ProximityRadar` detect a source exactly when `SOURCE_IDS` is non-null and the frame
  carries those ids; radar ids equal `liveRadarSemanticIds(game)`; every declared id is
  in the projector's id list for that game.
- **AC12** Command and doc references are current: `race-engineer:catalog` and
  `race-engineer:catalog:check` are listed in `AGENTS.md`;
  `docs/architecture/live-voice-engine.md` and the generated coverage doc header point
  at `callouts/`; `UNRELEASED.md` has an `### Internal` note.
- **AC13** Parity: the characterization fixtures were committed passing on the
  pre-refactor code and pass unmodified after S5 (`git diff` of the fixture files
  between the two commits is empty). Every supported game × event × variant cell in
  `GAME_CALLOUTS` has a firing fixture and a silent boundary fixture; a test fails when
  a cell has none. Line coverage of the pre-refactor trigger files under these suites
  is recorded, with every uncovered line listed.

## Edge cases

| Case | Handling | AC |
|---|---|---|
| One handler emits several variants in one frame | Reused draft array collects all; family returns them together | AC4, AC5 |
| Two families emit the same key (`lap-completed` from LapCounter and LapTimes) | Both stay; the event id names its owning family; the stream baseline pins both | AC5 |
| Fuel pit window depends on critical-fuel state | All four variants in `fuel-warning`, one handler, one state | AC4, AC5 |
| Handler needs context (`pit`, `distanceToPitEntryM`) | `input.context`, typed without `simulator`; fixture steps set context | AC2, AC7 |
| Handler needs `gapTrend` | Event declares `source: "gap-trend"`; ids come from `SOURCE_IDS`, pinned to the tracker by test | AC2, AC11 |
| Family gate is any-of (damage) | Handler declares `gate: "any"`; each game registers its own signal ids | AC6 |
| Variant blocked by missing data, rest of the event supported | `rest` answers it with `noData(biggerHandler)`; matrix lists the ids | AC2, AC9 |
| Handler declares an id the projector never emits | Projection test fails | AC11 |
| Id is in today's gate but no handler reads it | Declared in `readiness`; gate snapshot proves the derived list is unchanged | AC6, AC7 |
| Handler reads an id that is not in today's gate | Declared in `optional`; never gates | AC6, AC7 |
| Today's gate holds an id the telemetry catalog marks `unavailable` for that game | `supported` fails to compile; escalated to the main session as an existing defect, not patched by weakening types | AC2, AC6 |
| Over-declared `requires` (compiles, but would mark a game `no-data` wrongly) | Fixture test fails: declared id never read | AC7 |
| Same block, weaker data (LMU gaps, one car each way) | Separate handler or `supported` with unsupported variants and reasons | AC9 |
| Variant needs a multi-step sequence (green after formation) | Fixture walks the sequence; the check is on the final step's emissions | AC7 |
| Variant emitted but dropped by the voice engine (`opponent-lap-completed`, `spotter-position`) or renderer (`pit-entry`) | Declared `spoken: false`; fixture test compares against the real voice engine | AC7 |
| Fixture fires but real data never matches | Replay stream guards recorded behaviour; the doc lists events no recording exercises | AC5, AC9 |
| Radar event support | `radarEvent` cell; ids pinned to `liveRadarSemanticIds(game)` by test; family capability unchanged | AC6, AC9 |
| Telemetry catalog changes a mapping to `unavailable` | Availability type changes; `supported` cell fails `typecheck` | AC2 |
| GT7 and future games | Must answer everything; `allNotBuilt(reasonCode, why)` helper | AC1 |
| Game switches mid-run | Per-game handler list and states rebuilt; old states dropped. New test: feed frames of game A then game B through one `RaceEngineerTriggerCatalog`, expect B's events only and no A state carried over | AC4 (new test) |
| Commit made with `--no-verify`, in the GitHub web editor, or by a merge of two fresh branches | Hook did not run or could not see the combined result; `ci:check-race-engineer` fails the PR | AC8 |
| CRLF checkout on Windows | Comparison normalises line endings; generator writes `\n` | AC8 |
| Generator output differs between two runs | `--repeat` fails the check | AC8 |
| Telemetry catalog regenerated in the same commit | Hook job runs after the telemetry job, so it reads the fresh catalog | AC8 |

## Validation (end to end)

Real entry points; no engine mocks.

1. **Baseline first (S0, before any move):**
   - snapshot `capabilities(game)` and family gate lists for every game (AC6);
   - ordered replay stream via `runLiveEngineerSessionReplay` (the path behind the dev
     replay routes) over every `ENGINEER_REPLAY_PRESETS` entry (one recording each for
     `fm-2023`, `f1-2025`, `acc`, `ac-evo`, `iracing`, `lmu`, `ams2`), committed as a
     fixture (AC5);
   - new timing harness (none exists today) over the same replays (AC10).
   - characterization fixtures per area, green on today's code, with line coverage of
     the trigger files recorded; committed as milestone 1 (AC13).
2. **Per slice, on return:** main session runs the handler fixture test for that
   slice's handlers (AC7) and `bun run typecheck` (AC1, AC2).
3. **After S5:** replay stream, capability and gate tests assert equality (AC5, AC6);
   existing suites unchanged (AC4); game-switch test; timing harness against baseline
   (AC10); characterization fixtures pass with an empty diff since milestone 1 (AC13);
   source and projection tests (AC11).
4. `bun run race-engineer:catalog:check` (AC8, AC9). Staleness test: edit one
   registration in a temp copy, run the check, expect exit 1 naming the stale file;
   regenerate, expect exit 0. Hook test: commit a registration change through lefthook,
   confirm the generated files are staged in that commit.
5. `bun run typecheck`, `bun run lint`, `bun run telemetry:catalog:check`, fallow audit;
   reference check for the new commands and docs (AC12).
6. Supplementary, not acceptance evidence: `bun run dev`, replay an iRacing and an LMU
   recording from the dev replay page and listen.

## Slices

Main session owns S0, S5, integration and all gates; workers do not run builds or
tests (one exception: a fixture worker may run its own fixture file, see Decisions) and
route questions to the main session.
Fixture files are `packages/live-engineer-core/test/callouts/<area>.fixtures.test.ts`,
one per slice. S0 also owns `callouts/sources.ts` and its test. S5 also owns
`AGENTS.md`, `UNRELEASED.md` and `docs/architecture/live-voice-engine.md`.
Characterization fixtures (see [Parity with today](#parity-with-today)) are written in
S0 before any move, split across four read-only-on-source workers by area, each
writing only its fixture file; the main session runs them and commits them green.

| Slice | Owner | Writable paths | Depends on |
|---|---|---|---|
| S0 Baselines and timing harness; availability types in the telemetry catalog generator; `callouts/types.ts`; event/variant list; handler fixture test harness; per-game skeletons | main | `packages/tooling-catalog/src/catalog/**`, `packages/shared/telemetry/catalog/generated/**`, `callouts/types.ts`, `callouts/games/*/index.ts`, baseline tests and fixtures | — |
| S1 Session: position, race start, final lap, lap completed, pace, race time, finish | worker | `callouts/blocks/session.ts`, `callouts/games/*/session.ts`, its fixture file | S0 |
| S2 Strategy: fuel warning, fuel to finish, push now, pit lane | worker | `callouts/blocks/strategy.ts`, `callouts/games/*/strategy.ts`, its fixture file | S0 |
| S3 Car health, race control, conditions, DRS | worker | `callouts/blocks/{car-health,race-control,conditions}.ts`, `callouts/games/*/{car-health,race-control,conditions}.ts`, its fixture file | S0 |
| S4 Opponents: gap trend, battle, incident, hazard, opponent laps, multiclass, driver swaps, spotters | worker | `callouts/blocks/opponents.ts`, `callouts/games/*/opponents.ts`, its fixture file | S0 |
| S5 Dispatch rewire, family-trigger dispatchers, derived gates, `buildMatrix`, generator, generated outputs, doc, hook and CI wiring, removal of moved logic | main | `race-engineer-triggers/**`, `callouts/matrix.ts`, `callouts/games/*/index.ts`, `callouts/generated/*`, `packages/tooling-catalog/**`, root and package `package.json`, `docs/reference/race-engineer-coverage.md`, `lefthook.yml`, `turbo.json`, `apps/e2e/{package.json,turbo.json}`, `packages/tooling/ci/affected-verification.ts`, `.github/workflows/build-test.yml` | S1–S4 |

Each worker returns changed paths, the fixture inputs each handler reuses, and any behaviour it
could not move without change (escalated, not decided by the worker). One checker
reviews the integrated diff against AC1–AC13 before handback.

## Risks

- **Size:** roughly 2,500–3,500 changed lines across about 60 files (29 events, 8
  games, about 60 variants), plus the characterization fixtures (a firing and a silent
  case per supported game × variant). Baselines and fixtures land before any move.
- **Type cost:** per-game availability unions and mapped cell types add compile work;
  `bun run typecheck` time is compared before and after S0.
- **Hidden cross-family state:** surfaced by the replay stream; resolved per the
  edge-case table, not by changing behaviour.
- **Thin recordings:** one recording per game, and F1's covers opponent lap pace only.
  Events no recording exercises rely on fixtures and unchanged unit tests; the doc
  lists them.
- **Fallow:** new building blocks should lower complexity; audited at S5.

## Open items (resolved in S0 before fan-out)

- Reason-code mapping: confirm every current `capabilities(game)` reason code is
  reproducible from cells (`NotBuiltReason`, `no-data` → `source-unavailable`,
  `accParity`). The AC6 snapshot is the arbiter; any code that cannot be reproduced is
  raised with the user before S1–S4 start.
- Gate ids marked `unavailable` in the telemetry catalog for a game they gate today:
  list them from the S0 snapshot; each is an existing defect to raise, not to hide.
- `typecheck` time after adding availability unions.
- `Payload<E, V>`: take the payload types from the existing event contracts; where a
  trigger builds an untyped payload today, the type is written in S0, not by workers.
- S0 exit gate, before any worker starts: the type test for AC2 (a)–(i) passes against
  `callouts/types.ts` with one real handler and two real games registered (one
  `supported`, one `noData`), and `bun run typecheck` time is within 20% of baseline.
  If the types cannot express a rule, the plan is revised with the user before S1–S4.
- F1 25 spotter (decided: capability follows the radar): list every consumer of
  `capabilities(game).Spotter`. If a consumer is user-visible (settings, UI), the change
  gets a `### Fixes` note in `UNRELEASED.md` instead of `### Internal`.
- Which events read `context.gapTrend` today (sets `source: "gap-trend"`), and the
  exact gap ids per game, listed from `gap-trend.ts` in S0.

## Verified facts

| Assumption | Finding | Effect on plan |
|---|---|---|
| Generator can live in `tooling-catalog` | `tooling-catalog` deps: shared, game-ams2(-metadata), game-iracing-metadata; only `apps/backend` depends on it; `live-engineer-core` deps: capture-formats, event-pipeline, shared, telemetry-core | No cycle; add the dependency |
| Registration needs an init call | Catalog is built in `live-pipeline.ts` and `live-engineer-replay.ts` only; tests build it directly | Static `GAME_CALLOUTS` constant, no init |
| Tests only go through `consume` | Tests import and call exported family triggers directly | Keep those exports as dispatchers |
| Per-game availability exists as a type | No. `telemetry-catalog.types.ts` exports `TelemetryVariableId` and source paths only; availability is `variables[].games[game].kind` in the JSON (`direct`, `derived`, `normalized`, `simplified`, `unavailable`) | Telemetry generator emits `TelemetryAvailableIdByGame` (S0) |
| Frame read API | `RaceEngineerTriggerFrame.ok(id: string)`, `hasFresh(id: string)`, `context()` | `HandlerFrame` is a narrower type-only view |
| Gate semantics | `evaluateRaceEngineerAvailability`: every required id fresh; `requiredSemanticIdsByGame` overrides per game, `null` = none; `DamageReporting` uses any-of in `capabilityMap` | Logic kept; list derived from handlers and pinned by snapshot |
| Capability reason codes | `detector-not-implemented`, `renderer-unavailable`, `no-game-branch`, `source-unavailable`, `semantic-not-projected` | Cells carry the existing codes |
| "Spoken" = renderer non-null | Voice engine also drops `opponent-lap-completed`, `spotter-position` and holds `position-changed` | Declared `spoken`, tested against the real voice engine |
| `lap-completed` has one owner | Emitted by LapCounter (FM, LMU, AMS2) and LapTimes (all) | Two event ids, identity is `(family, eventKey)` |
| Replay entry point | `runLiveEngineerSessionReplay` + `ENGINEER_REPLAY_PRESETS`: seven entries, one per game except GT7; Forza's id is `fuel-shortage-pit-sequence` | Stream baseline uses these |
| Game list | `KNOWN_GAME_IDS` = fm-2023, f1-2025, acc, ac-evo, iracing, lmu, ams2, gt7 | GT7 registered all `not-built` |
| Context available to handlers | `simulator`, `sessionActive`, `formation`, `caution`, `pit`, `spectating`, `distanceToPitEntryM`, `gapTrend` (no `radar` field) | Blocks must not branch on `context.simulator` |
| Radar path | `ProximityRadar.feed(frame, sessionTimeMs)` runs beside `consume` in `live-engineer-replay.ts`; ids from `liveRadarSemanticIds(gameId)` in `telemetry-core`; Spotter family gate is `["identity.car-left-right"]` for all games but LMU and AMS2 (`[]`); the F1 `null` override falls back to that default; `capabilities()` has no production caller | Radar events are cells outside trigger dispatch; Spotter capability follows the radar |
| Staleness wiring to mirror | `lefthook.yml` `telemetry catalog` job; `ci:check-telemetry` in `apps/e2e/package.json`, `apps/e2e/turbo.json`, root `turbo.json` (`cache: false`), `affected-verification.ts`, `build-test.yml` | Same five places for `ci:check-race-engineer` |
| Perf harness exists | None | Built in S0 |
| Trigger call shape | `RaceEngineerTriggerInputV1 = { frame, context, sessionTimeMs }`; triggers are `(input, state) => result` | `HandlerInput` mirrors it; `emit` replaces the result array |
| Damage gate | `damageRequirements` derives ids per game from `damageCallouts[].simulators`; `capabilityMap` treats the list as any-of | `gate: "any"`, per-game `damageFrom([...])` |
| Gap data path | `GapTrendTracker.detectSource(simulator)` picks `lmu-native` / `ac-evo-derived` / default from the ids present; triggers read `context.gapTrend` | `SOURCE_IDS["gap-trend"]`, tracker untouched |
| Other per-game maps | `RACE_ENGINEER_COVERAGE` (reference parity per semantic id) and `RACE_ENGINEER_CALLOUT_SEMANTIC_IDS` (projection list) in `packages/shared/telemetry/live/` | Out of scope; projection test links them |
| Generated TS module consumer | None | Dropped; JSON only |
