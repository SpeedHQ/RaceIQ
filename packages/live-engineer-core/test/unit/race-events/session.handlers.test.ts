import { describe, expect, test } from "bun:test";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import { RACE_ENGINEER_EVENT_SOURCES } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import { RaceEventFrame } from "../../../src/race-events/frame";
import type { RaceEventBatchV1, RaceEventDraftV1, RaceEventInputV1, RaceEventResultV1 } from "../../../src/race-events/contracts";
import { LiveEngineerVoiceEngine } from "../../../src/live-engineer-voice-engine";
import { RENDERER_SILENT_VARIANTS } from "../../support/race-events/handler-harness";
import { CALLOUT_AREAS, CALLOUTS, type AnyHandler, type AreaCallouts, type CalloutEventId } from "../../../src/race-events/types";
import { acEvoSession } from "../../../src/race-events/games/ac-evo/session";
import { accSession } from "../../../src/race-events/games/acc/session";
import { ams2Session } from "../../../src/race-events/games/ams2/session";
import { f12025Session } from "../../../src/race-events/games/f1-2025/session";
import { fm2023Session } from "../../../src/race-events/games/fm-2023/session";
import { gt7Session } from "../../../src/race-events/games/gt7/session";
import { iracingSession } from "../../../src/race-events/games/iracing/session";
import { lmuSession } from "../../../src/race-events/games/lmu/session";
import { raceroomSession } from "../../../src/race-events/games/raceroom/session";

type Values = Record<string, unknown>;
type Out = RaceEventResultV1;
type Trigger = (game: GameId) => readonly CalloutEventId[];

class Marked { constructor(readonly value: unknown, readonly freshness: "fresh" | "stale", readonly state: "ok" | "unavailable") {} }
const stale = (value: unknown): Marked => new Marked(value, "stale", "ok");
const notOk = (value: unknown): Marked => new Marked(value, "fresh", "unavailable");

const resolvedValue = (semanticId: string, raw: unknown): ResolvedValue<unknown> => {
  const marked = raw instanceof Marked ? raw : new Marked(raw, "fresh", "ok");
  return {
    semanticId,
    value: marked.value,
    unit: null,
    mappingStatus: "direct",
    state: marked.state,
    confidence: 1,
    freshness: marked.freshness,
    confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
    provenance: {} as ResolvedValue<unknown>["provenance"],
    schemaVersion: "test",
    limitations: [],
  } as ResolvedValue<unknown>;
};

let frameSequence = 0;
let lastSource: LiveResolvedSemanticFrame;
const makeInput = (simulator: GameId, values: Values, sessionTimeMs: number): RaceEventInputV1 => {
  const entries = Object.entries(values).filter(([id, raw]) => id !== "t" && raw !== undefined);
  const source: LiveResolvedSemanticFrame = {
    simulator,
    sessionId: 7,
    streamId: `${simulator}-session`,
    sequence: frameSequence++,
    observedAt: { domain: "wall-clock", milliseconds: sessionTimeMs },
    ids: entries.map(([id]) => id),
    values: entries.map(([id, raw]) => resolvedValue(id, raw)),
  } as LiveResolvedSemanticFrame;
  lastSource = source;
  const frame = new RaceEventFrame(source);
  return { frame, context: frame.context(), sessionTimeMs };
};

type FrameHandler = Extract<AnyHandler, { kind: "frame" }>;
type SessionCells = { [G in GameId]: AreaCallouts<G, "session"> };
const SESSION_CELLS: SessionCells = {
  "fm-2023": fm2023Session, "f1-2025": f12025Session, acc: accSession, "ac-evo": acEvoSession,
  iracing: iracingSession, lmu: lmuSession, ams2: ams2Session, gt7: gt7Session,
  raceroom: raceroomSession,
};

const triggerPosition: Trigger = () => ["position-changed"];
const triggerLapCounter: Trigger = (game) => (game === "f1-2025" ? ["final-lap", "race-start"] : ["lap-count", "race-start", "final-lap"]);
const triggerRaceTime: Trigger = () => ["race-time-remaining"];
const triggerSessionEndMessages: Trigger = () => ["race-finished", "session-ended"];
const triggerLapTimes: Trigger = () => ["lap-time", "pace-update"];

interface Sample { game: GameId; event: CalloutEventId; draft: RaceEventDraftV1; source: LiveResolvedSemanticFrame; sessionTimeMs: number }
const readsByHandler = new Map<FrameHandler, Set<string>>();
const firedCells = new Set<string>();
const silentCells = new Set<string>();
const emittedByHandler = new Map<FrameHandler, Set<string>>();
const samples = new Map<string, Sample>();

const frameHandler = (game: GameId, event: CalloutEventId): FrameHandler | undefined => {
  const cell = (SESSION_CELLS[game] as Record<string, { status: string; handler?: AnyHandler }>)[event]!;
  return cell.status === "not-built" || cell.handler?.kind !== "frame" ? undefined : cell.handler;
};

const detector = (trigger: Trigger, game: GameId) => {
  const handlers = trigger(game).flatMap((event) => {
    const handler = frameHandler(game, event);
    return handler === undefined ? [] : [{ event, handler, state: handler.createState() }];
  });
  let index = 0;
  return (values: Values, sessionTimeMs: number = index * 1000): Out => {
    index += 1;
    const input = makeInput(game, values, sessionTimeMs);
    const source = lastSource;
    const drafts: RaceEventDraftV1[] = [];
    for (const { event, handler, state } of handlers) {
      const draftsBefore = drafts.length;
      const reads = readsByHandler.get(handler) ?? new Set<string>();
      readsByHandler.set(handler, reads);
      const tracked = {
        ok: (id: string) => { reads.add(id); return input.frame.ok(id as never); },
        hasFresh: (id: string) => { reads.add(id); return input.frame.hasFresh(id as never); },
        resolved: (id: string) => { reads.add(id); return input.frame.resolved(id as never); },
      };
      const { simulator: _simulator, ...context } = input.context;
      handler.run({ frame: tracked, context, sessionTimeMs } as never, state, (variant, payload, evidenceSemanticIds, subjectId) => {
        const draft = { eventKey: variant, payload, evidenceSemanticIds, ...(subjectId === undefined ? {} : { subjectId }) } as RaceEventDraftV1;
        drafts.push(draft);
        firedCells.add(`${game}/${event}/${variant}`);
        const emitted = emittedByHandler.get(handler) ?? new Set<string>();
        emittedByHandler.set(handler, emitted);
        emitted.add(variant);
        const sampleKey = `${game}/${event}/${variant}`;
        if (!samples.has(sampleKey)) samples.set(sampleKey, { game, event, draft, source, sessionTimeMs });
      });
      if (drafts.length === draftsBefore && index > 1 && Object.keys(values).length > 0) {
        for (const variant of handler.emits) silentCells.add(`${game}/${event}/${variant}`);
      }
    }
    return drafts.length === 0 ? null : drafts.length === 1 ? drafts[0]! : drafts;
  };
};

const run = (trigger: Trigger, game: GameId, steps: readonly Values[]): Out[] => {
  const step = detector(trigger, game);
  return steps.map((values) => step(values, typeof values.t === "number" ? values.t : undefined));
};

const draft = (eventKey: string, payload: RaceEventDraftV1["payload"], evidenceSemanticIds: string[]): RaceEventDraftV1 =>
  ({ eventKey, payload, evidenceSemanticIds }) as RaceEventDraftV1;

type Expect = (game: GameId) => Out;
const only = (games: readonly GameId[], out: Out | ((game: GameId) => Out)): Expect => (game) =>
  games.includes(game) ? (typeof out === "function" ? out(game) : out) : null;
const merge = (...parts: Expect[]): Expect => (game) => parts.map((part) => part(game)).find((out) => out !== null) ?? null;
const nobody: Expect = () => null;

interface Scenario { name: string; steps: readonly Values[]; expect: Expect }

const PACE_UNSUPPORTED: readonly GameId[] = ["fm-2023", "acc", "ams2"];

const matrix = (title: string, trigger: Trigger, scenarios: readonly Scenario[]) => {
  describe(title, () => {
    for (const scenario of scenarios) {
      for (const game of KNOWN_GAME_IDS) {
        const outcome = scenario.expect(game);
        const expected = outcome !== null && "eventKey" in outcome && outcome.eventKey === "pace-update" && PACE_UNSUPPORTED.includes(game) ? null : outcome;
        test(`${game} ${scenario.name}: ${expected === null ? "stays silent" : "fires"}`, () => {
          const results = run(trigger, game, scenario.steps);
          expect(results[0]).toBeNull();
          expect(results.at(-1)).toEqual(expected);
        });
      }
    }
  });
};

const eachGame = (name: string, body: (game: GameId) => void) => {
  for (const game of KNOWN_GAME_IDS) test(`${game} ${name}`, () => body(game));
};

const ALL = KNOWN_GAME_IDS;
const without = (...games: GameId[]): GameId[] => ALL.filter((game) => !games.includes(game));


const CLASS_FIELD = { "identity.player-car-class-id": "gt3", "race.competitor.car-class-id": ["gt3", "gt3"], "race.competitor.position": [1, 2], "race.competitor.class-position": [1, 2] };
const MIXED_FIELD = { "identity.player-car-class-id": "gt3", "race.competitor.car-class-id": ["gt3", "gt4"], "race.competitor.position": [1, 2], "race.competitor.class-position": [1, 1] };
const RUNNING_RACE = { "session.session-type": "race", "timing.lap-number": 2 };
const pos = (position: unknown, field: Values = CLASS_FIELD): Values => ({ ...RUNNING_RACE, ...field, "race.race-position": position, "race.player-class-position": position });

const OWN_POSITION: GameId[] = ["fm-2023", "ams2", "ac-evo", "iracing", "raceroom"];
const positionDraft = (game: GameId, payload: Record<string, number>): RaceEventDraftV1 =>
  game === "iracing"
    ? draft("position-changed", { ...payload, scope: "class" }, ["race.player-class-position"])
    : OWN_POSITION.includes(game)
    ? draft("position-changed", { ...payload, scope: "overall" }, ["race.race-position"])
    : game === "lmu"
      ? draft("position-changed", payload, ["race.race-position", "race.competitor.position", "race.competitor.class-position"])
      : draft("position-changed", payload, ["race.race-position", "identity.player-car-class-id", "race.competitor.car-class-id"]);

matrix("Position (race.race-position changes)", triggerPosition, [
  { name: "position 4 to 3 with single-class field data announces position 3 (previous 4)", steps: [pos(4), pos(3)], expect: (g) => positionDraft(g, { position: 3, previous: 4 }) },
  { name: "position 4 to 3 with mixed-class field data (own-position games still announce)", steps: [pos(4, MIXED_FIELD), pos(3, MIXED_FIELD)], expect: only(OWN_POSITION, (g) => positionDraft(g, { position: 3, previous: 4 })) },
  { name: "position 4 to 3 with no class or competitor data (only own-position games announce)", steps: [pos(4, {}), pos(3, {})], expect: only(OWN_POSITION, (g) => positionDraft(g, { position: 3, previous: 4 })) },
  { name: "position stays 4", steps: [pos(4), pos(4)], expect: nobody },
  { name: "position 4 to 0 (below 1)", steps: [pos(4), pos(0)], expect: nobody },
  { name: "position 4 to 2.5 (non-integer)", steps: [pos(4), pos(2.5)], expect: nobody },
  { name: "position 4 to missing", steps: [pos(4), { ...CLASS_FIELD }], expect: nobody },
  { name: "first valid position 3 after no position (no previous)", steps: [{ ...CLASS_FIELD }, pos(3)], expect: without(...OWN_POSITION).length === 0 ? nobody : only(without(...OWN_POSITION), (g) => positionDraft(g, { position: 3 })) },
  { name: "position 4 to missing to 4 (dropout makes previous unknown, re-announces without previous)", steps: [pos(4), { ...CLASS_FIELD }, pos(4)], expect: only(without(...OWN_POSITION), (g) => positionDraft(g, { position: 4 })) },
  { name: "competitor class-position list shorter than position list (lmu silent, others unaffected)", steps: [pos(4), pos(3, { ...CLASS_FIELD, "race.competitor.class-position": [1] })], expect: (g) => (g === "lmu" ? null : positionDraft(g, { position: 3, previous: 4 })) },
  { name: "competitor lists empty (own-position games still announce, lmu and class games silent)", steps: [pos(4), pos(3, { ...CLASS_FIELD, "race.competitor.position": [], "race.competitor.class-position": [], "race.competitor.car-class-id": [] })], expect: only(OWN_POSITION, (g) => positionDraft(g, { position: 3, previous: 4 })) },
  { name: "player class id missing with competitor classes present", steps: [pos(4, { "race.competitor.car-class-id": ["gt3"], "race.competitor.position": [1], "race.competitor.class-position": [1] }), pos(3, { "race.competitor.car-class-id": ["gt3"], "race.competitor.position": [1], "race.competitor.class-position": [1] })], expect: merge(only(OWN_POSITION, (g) => positionDraft(g, { position: 3, previous: 4 })), only(["lmu"], (g) => positionDraft(g, { position: 3, previous: 4 }))) },
]);

describe("Position multi-step", () => {
  eachGame("position: places gained while parked or in the pits are silent and move the baseline", (game) => {
    const pitted = (position: number) => pos(position, { ...CLASS_FIELD, "race.pit-status": "in_pit", "motion.speed": 20 });
    const still = (position: number) => pos(position, { ...CLASS_FIELD, "motion.speed": 0 });
    const driving = (position: number) => pos(position, { ...CLASS_FIELD, "motion.speed": 50 });
    const results = run(triggerPosition, game, [driving(9), pitted(8), pitted(7), still(6), still(5), driving(5), driving(4)]);
    expect(results).toEqual([null, null, null, null, null, null, positionDraft(game, { position: 4, previous: 5 })]);
  });

  eachGame("position: first frame only arms, then fires once per change and not on repeat", (game) => {
    const [armed, changed, repeated, improved] = run(triggerPosition, game, [pos(5), pos(4), pos(4), pos(3)]);
    expect(armed).toBeNull();
    expect(changed).toEqual(positionDraft(game, { position: 4, previous: 5 }));
    expect(repeated).toBeNull();
    expect(improved).toEqual(positionDraft(game, { position: 3, previous: 4 }));
  });

  test("ac-evo position: lap 1 is silent before the start and called once the race clock runs", () => {
    const lapOne = (position: number, leftMs: number): Values => ({
      "session.session-type": "race", "timing.lap-number": 1, "timing.total-laps": 0, "race.is-timed-race": false,
      "timing.session-time-left-ms": leftMs, "race.race-position": position,
    });
    const results = run(triggerPosition, "ac-evo", [lapOne(5, -9000), lapOne(4, -8000), lapOne(4, 1_200_000), lapOne(3, 1_199_000)]);
    expect(results).toEqual([null, null, null, positionDraft("ac-evo", { position: 3, previous: 4 })]);
  });

  test("acc position: a silent mixed-class change still moves the baseline, next single-class change reports previous 3", () => {
    const results = run(triggerPosition, "acc", [pos(4, MIXED_FIELD), pos(3, MIXED_FIELD), pos(3), pos(2)]);
    expect(results).toEqual([null, null, null, positionDraft("acc", { position: 2, previous: 3 })]);
  });

  test("lmu position: a change with mismatching overall/class lists is silent, matching lists fire", () => {
    const results = run(triggerPosition, "lmu", [pos(4, MIXED_FIELD), pos(3, MIXED_FIELD), pos(2)]);
    expect(results).toEqual([null, null, positionDraft("lmu", { position: 2, previous: 3 })]);
  });
});


const RACE = { "session.session-type": "race" };
const lap = (n: unknown, extra: Values = {}): Values => ({ ...RACE, "timing.lap-number": n, ...extra });
const finalLapByCount = (_game: GameId, current: number, total: number) =>
  draft("final-lap", { lap: current, totalLaps: total }, ["timing.lap-number", "timing.total-laps", "session.session-type"]);
const phaseDraft = (key: "pre-lights" | "green-flag", evidence: string[]) =>
  draft(key, { sessionPhase: key === "pre-lights" ? "formation" : "green" }, evidence);

matrix("LapCounter lap number rules", triggerLapCounter, [
  { name: "lap 1 to 2 with no total laps: no lap-counter callout", steps: [lap(1), lap(2)], expect: nobody },
  { name: "lap stays 2", steps: [lap(2), lap(2)], expect: nobody },
  { name: "lap 3 back to 2 (decrease)", steps: [lap(3), lap(2)], expect: nobody },
  { name: "lap 1 to 2.5 (non-integer)", steps: [lap(1), lap(2.5)], expect: nobody },
  { name: "lap 1 to missing", steps: [lap(1), RACE], expect: nobody },
  { name: "lap number from missing to 2 (no previous)", steps: [RACE, lap(2)], expect: nobody },
  { name: "lap 1 to 2 of 3 (not final)", steps: [lap(1, { "timing.total-laps": 3 }), lap(2, { "timing.total-laps": 3 })], expect: nobody },
  { name: "lap 2 to 3 of 3 in a race: f1/acc final lap", steps: [lap(2, { "timing.total-laps": 3 }), lap(3, { "timing.total-laps": 3 })], expect: only(["f1-2025", "acc"], (g) => finalLapByCount(g, 3, 3)) },
  { name: "lap 2 to 3 of 3 in practice: no final lap", steps: [lap(2, { "session.session-type": "practice", "timing.total-laps": 3 }), lap(3, { "session.session-type": "practice", "timing.total-laps": 3 })], expect: nobody },
  { name: "lap 2 to 3 of 3 in an F1 sprint session type: f1 final lap", steps: [lap(2, { "session.session-type": "race-2", "timing.total-laps": 3 }), lap(3, { "session.session-type": "race-2", "timing.total-laps": 3 })], expect: only(["f1-2025"], (g) => finalLapByCount(g, 3, 3)) },
  { name: "lap 2 to 3 with total laps 0 (unlimited)", steps: [lap(2, { "timing.total-laps": 0 }), lap(3, { "timing.total-laps": 0 })], expect: nobody },
  { name: "lap 3 to 3 of 3 (already on final lap when armed)", steps: [lap(3, { "timing.total-laps": 3 }), lap(3, { "timing.total-laps": 3 })], expect: nobody },
  { name: "lap 2 to 4 of 3 (jumps over the final lap)", steps: [lap(2, { "timing.total-laps": 3 }), lap(4, { "timing.total-laps": 3 })], expect: nobody },
  { name: "lap 2 to 3 of 4 (final lap is 4)", steps: [lap(2, { "timing.total-laps": 4 }), lap(3, { "timing.total-laps": 4 })], expect: nobody },
  { name: "lap 2 to 3 of 3 with total laps missing on the second frame", steps: [lap(2, { "timing.total-laps": 3 }), lap(3)], expect: nobody },
]);

matrix("LapCounter race start (f1 lights out, lmu game phase, acc/iracing session state)", triggerLapCounter, [
  { name: "race-start-at appears in a race (lights out)", steps: [RACE, { ...RACE, "race.race-start-at": 1234 }], expect: only(["f1-2025"], phaseDraft("green-flag", ["race.race-start-at", "session.session-type"])) },
  { name: "race-start-at appears in practice", steps: [{ "session.session-type": "practice" }, { "session.session-type": "practice", "race.race-start-at": 1234 }], expect: nobody },
  { name: "race-start-at already set when armed", steps: [{ ...RACE, "race.race-start-at": 1234 }, { ...RACE, "race.race-start-at": 1234 }], expect: nobody },
  { name: "race-start-at is NaN", steps: [RACE, { ...RACE, "race.race-start-at": Number.NaN }], expect: nobody },
  { name: "session state 2 to 3 in a race (formation)", steps: [{ ...RACE, "session.session-state": 2 }, { ...RACE, "session.session-state": 3 }], expect: merge(only(["acc"], phaseDraft("pre-lights", ["session.session-state"])), only(["iracing"], phaseDraft("pre-lights", ["session.session-state", "session.session-type"]))) },
  { name: "session state 2 to 3 in practice (iracing stays silent)", steps: [{ "session.session-type": "practice", "session.session-state": 2 }, { "session.session-type": "practice", "session.session-state": 3 }], expect: only(["acc"], phaseDraft("pre-lights", ["session.session-state"])) },
  { name: "session state 1 to 3 (formation skips phase 2)", steps: [{ ...RACE, "session.session-state": 1 }, { ...RACE, "session.session-state": 3 }], expect: nobody },
  { name: "session state 3 to 4 (starting lights)", steps: [{ ...RACE, "session.session-state": 3 }, { ...RACE, "session.session-state": 4 }], expect: only(["iracing"], phaseDraft("green-flag", ["session.session-state", "session.session-type"])) },
  { name: "session state 3 to 4 in practice", steps: [{ "session.session-type": "practice", "session.session-state": 3 }, { "session.session-type": "practice", "session.session-state": 4 }], expect: nobody },
  { name: "session state 3 to 5 (green): acc announces, iracing stays silent", steps: [{ ...RACE, "session.session-state": 3 }, { ...RACE, "session.session-state": 5 }], expect: only(["acc"], phaseDraft("green-flag", ["session.session-state"])) },
  { name: "session state 2 to 5 (acc skips formation, announces only green)", steps: [{ ...RACE, "session.session-state": 2 }, { ...RACE, "session.session-state": 5 }], expect: only(["acc"], phaseDraft("green-flag", ["session.session-state"])) },
  { name: "session state 2 to 4 (iracing green straight from phase 2)", steps: [{ ...RACE, "session.session-state": 2 }, { ...RACE, "session.session-state": 4 }], expect: only(["iracing"], phaseDraft("green-flag", ["session.session-state", "session.session-type"])) },
  { name: "session state 4 to 5 (acc already at lights)", steps: [{ ...RACE, "session.session-state": 4 }, { ...RACE, "session.session-state": 5 }], expect: only(["acc"], phaseDraft("green-flag", ["session.session-state"])) },
  { name: "session state armed at 5 stays 5", steps: [{ ...RACE, "session.session-state": 5 }, { ...RACE, "session.session-state": 5 }], expect: nobody },
  { name: "session state armed at 3 stays 3", steps: [{ ...RACE, "session.session-state": 3 }, { ...RACE, "session.session-state": 3 }], expect: nobody },
  { name: "session state 4 to 6 (acc session over)", steps: [{ ...RACE, "session.session-state": 4 }, { ...RACE, "session.session-state": 6 }], expect: nobody },
  { name: "session state 5 back to 4 (acc not a start, iracing green on entering 4)", steps: [{ ...RACE, "session.session-state": 5 }, { ...RACE, "session.session-state": 4 }], expect: only(["iracing"], phaseDraft("green-flag", ["session.session-state", "session.session-type"])) },
  { name: "lmu game phase 2 to 3 in a race (formation lap)", steps: [{ ...RACE, "session.game-phase": 2 }, { ...RACE, "session.game-phase": 3 }], expect: only(["lmu"], phaseDraft("pre-lights", ["session.game-phase", "session.session-type"])) },
  { name: "lmu game phase 2 to 3 in practice", steps: [{ "session.session-type": "practice", "session.game-phase": 2 }, { "session.session-type": "practice", "session.game-phase": 3 }], expect: nobody },
  { name: "lmu game phase 4 to 5 in a race (green flag)", steps: [{ ...RACE, "session.game-phase": 4 }, { ...RACE, "session.game-phase": 5 }], expect: only(["lmu"], phaseDraft("green-flag", ["session.game-phase", "session.session-type"])) },
  { name: "lmu game phase 2 to 5 in a race (green without formation)", steps: [{ ...RACE, "session.game-phase": 2 }, { ...RACE, "session.game-phase": 5 }], expect: only(["lmu"], phaseDraft("green-flag", ["session.game-phase", "session.session-type"])) },
  { name: "lmu game phase 4 to 5 in practice", steps: [{ "session.session-type": "practice", "session.game-phase": 4 }, { "session.session-type": "practice", "session.game-phase": 5 }], expect: nobody },
  { name: "lmu game phase 2 to 4 (countdown only)", steps: [{ ...RACE, "session.game-phase": 2 }, { ...RACE, "session.game-phase": 4 }], expect: nobody },
  { name: "lmu game phase armed at 3 stays 3", steps: [{ ...RACE, "session.game-phase": 3 }, { ...RACE, "session.game-phase": 3 }], expect: nobody },
  { name: "lmu game phase armed at 5 stays 5", steps: [{ ...RACE, "session.game-phase": 5 }, { ...RACE, "session.game-phase": 5 }], expect: nobody },
  { name: "lmu game phase 2 to 2.5 (non-integer)", steps: [{ ...RACE, "session.game-phase": 2 }, { ...RACE, "session.game-phase": 2.5 }], expect: nobody },
]);

const EVO_RACE = (extra: Values): Values => ({ ...RACE, ...extra });
const evoFinalLap = (counted: boolean) => counted
  ? draft("final-lap", { lap: 5, totalLaps: 5 }, ["timing.is-last-lap", "session.session-type", "timing.lap-number", "timing.total-laps"])
  : draft("final-lap", {}, ["timing.is-last-lap", "session.session-type"]);

test("ac-evo final lap: the leader starting a lap the race clock cannot outlast is on the final lap", () => {
  const atLine = (lapNumber: number, leftMs: number): Values => EVO_RACE({
    "race.pit-status": "out", "timing.is-last-lap": false, "timing.lap-number": lapNumber, "timing.total-laps": 0, "race.is-timed-race": false,
    "timing.session-time-left-ms": leftMs, "timing.last-lap": 141, "race.race-position": 1,
  });
  const clockEvidence = ["timing.session-time-left-ms", "timing.last-lap", "timing.lap-number", "session.session-type"];
  expect(run(triggerLapCounter, "ac-evo", [atLine(7, 281_000), atLine(8, 140_000), atLine(9, 100_000)])).toEqual([null, null, draft("final-lap", { lap: 9 }, clockEvidence)]);
});

const IRACING_FINAL_LAP_EVIDENCE = ["session.session-flags", "session.session-type", "timing.lap-number"];

matrix("LapCounter ac-evo pit exit and last lap, iracing white flag", triggerLapCounter, [
  { name: "pit-status in_pit to out in a race (grid teleport) announces formation", steps: [EVO_RACE({ "race.pit-status": "in_pit" }), EVO_RACE({ "race.pit-status": "out" })], expect: only(["ac-evo"], phaseDraft("pre-lights", ["race.pit-status", "session.session-type"])) },
  { name: "pit-status in_pit to out in practice", steps: [{ "session.session-type": "practice", "race.pit-status": "in_pit" }, { "session.session-type": "practice", "race.pit-status": "out" }], expect: nobody },
  { name: "pit-status out to in_pit", steps: [EVO_RACE({ "race.pit-status": "out" }), EVO_RACE({ "race.pit-status": "in_pit" })], expect: nobody },
  { name: "pit-status pit_lane to out (only in_pit counts)", steps: [EVO_RACE({ "race.pit-status": "pit_lane" }), EVO_RACE({ "race.pit-status": "out" })], expect: nobody },
  { name: "pit-status missing to out", steps: [EVO_RACE({}), EVO_RACE({ "race.pit-status": "out" })], expect: nobody },
  { name: "is-last-lap false to true on lap 5 of 5 in a race", steps: [EVO_RACE({ "timing.is-last-lap": false, "timing.lap-number": 5, "timing.total-laps": 5 }), EVO_RACE({ "timing.is-last-lap": true, "timing.lap-number": 5, "timing.total-laps": 5 })], expect: only(["ac-evo"], evoFinalLap(true)) },
  { name: "is-last-lap false to true with no lap counts", steps: [EVO_RACE({ "timing.is-last-lap": false }), EVO_RACE({ "timing.is-last-lap": true })], expect: only(["ac-evo"], evoFinalLap(false)) },
  { name: "is-last-lap false to true with total laps 0", steps: [EVO_RACE({ "timing.is-last-lap": false, "timing.lap-number": 5, "timing.total-laps": 0 }), EVO_RACE({ "timing.is-last-lap": true, "timing.lap-number": 5, "timing.total-laps": 0 })], expect: only(["ac-evo"], evoFinalLap(false)) },
  { name: "is-last-lap false to true in practice", steps: [{ "session.session-type": "practice", "timing.is-last-lap": false }, { "session.session-type": "practice", "timing.is-last-lap": true }], expect: nobody },
  { name: "is-last-lap missing to true", steps: [EVO_RACE({}), EVO_RACE({ "timing.is-last-lap": true })], expect: nobody },
  { name: "is-last-lap true stays true", steps: [EVO_RACE({ "timing.is-last-lap": true }), EVO_RACE({ "timing.is-last-lap": true })], expect: nobody },
  { name: "iracing lap 6 to 7 as flags go 0 to white(0x2) in a race", steps: [lap(6, { "session.session-flags": 0 }), lap(7, { "session.session-flags": 2 })], expect: only(["iracing"], draft("final-lap", { lap: 7 }, IRACING_FINAL_LAP_EVIDENCE)) },
  { name: "iracing flags 0 to white(0x2) with no lap number", steps: [{ ...RACE, "session.session-flags": 0 }, { ...RACE, "session.session-flags": 2 }], expect: nobody },
  { name: "iracing lap 6 to 7 as flags go 0x10 to 0x12 (white among other flags)", steps: [lap(6, { "session.session-flags": 0x10 }), lap(7, { "session.session-flags": 0x12 })], expect: only(["iracing"], draft("final-lap", { lap: 7 }, IRACING_FINAL_LAP_EVIDENCE)) },
  { name: "iracing lap 6 to 7 as flags go 0 to white in practice", steps: [lap(6, { "session.session-type": "practice", "session.session-flags": 0 }), lap(7, { "session.session-type": "practice", "session.session-flags": 2 })], expect: nobody },
  { name: "iracing lap 6 to 7 as flags go 0 to checkered(0x1) only", steps: [lap(6, { "session.session-flags": 0 }), lap(7, { "session.session-flags": 1 })], expect: nobody },
  { name: "iracing lap 6 to 7 under white and checkered together", steps: [lap(6, { "session.session-flags": 2 }), lap(7, { "session.session-flags": 3 })], expect: nobody },
  { name: "iracing flags already white when armed", steps: [lap(7, { "session.session-flags": 2 }), lap(7, { "session.session-flags": 2 })], expect: nobody },
  { name: "iracing flags missing to white", steps: [lap(7), lap(7, { "session.session-flags": 2 })], expect: nobody },
]);

describe("LapCounter multi-step", () => {
  test("f1-2025 final lap: fires once on 3 of 3, never again on lap 3 or lap 4", () => {
    const total = { "timing.total-laps": 3 };
    const results = run(triggerLapCounter, "f1-2025", [lap(2, total), lap(3, total), lap(3, total), lap(4, total)]);
    expect(results).toEqual([null, finalLapByCount("f1-2025", 3, 3), null, null]);
  });

  test("acc final lap: fires on 3 of 3 only in race, race-ness read on the firing frame", () => {
    const total = { "timing.total-laps": 3 };
    const results = run(triggerLapCounter, "acc", [lap(2, total), { "session.session-type": "practice", "timing.lap-number": 3, ...total }, lap(2, total), lap(3, total)]);
    expect(results).toEqual([null, null, null, finalLapByCount("acc", 3, 3)]);
  });

  test("f1-2025 green after lights out: fires once, re-arms when race-start-at clears then returns", () => {
    const started = { ...RACE, "race.race-start-at": 100 };
    const results = run(triggerLapCounter, "f1-2025", [RACE, started, started, RACE, started]);
    const green = phaseDraft("green-flag", ["race.race-start-at", "session.session-type"]);
    expect(results).toEqual([null, green, null, null, green]);
  });

  test("acc green after formation: pre-lights on 2 to 3, green on 3 to 5, neither repeats when phase wanders 5 to 4 to 5", () => {
    const phases = [2, 3, 4, 5, 4, 5, 3, 5];
    const results = run(triggerLapCounter, "acc", phases.map((phase) => ({ ...RACE, "session.session-state": phase })));
    expect(results).toEqual([null, phaseDraft("pre-lights", ["session.session-state"]), null, phaseDraft("green-flag", ["session.session-state"]), null, null, null, null]);
  });

  test("acc start phases: an out-of-range phase (0 or 9) or missing phase disarms and the next frame only re-arms", () => {
    const frames = [2, 0, 3, 5, 9, 2, 3].map((phase) => ({ ...RACE, "session.session-state": phase }));
    expect(run(triggerLapCounter, "acc", frames)).toEqual([null, null, null, phaseDraft("green-flag", ["session.session-state"]), null, null, phaseDraft("pre-lights", ["session.session-state"])]);
    const missing = run(triggerLapCounter, "acc", [{ ...RACE, "session.session-state": 2 }, RACE, { ...RACE, "session.session-state": 3 }]);
    expect(missing).toEqual([null, null, null]);
  });

  test("lmu start: formation then green each exactly once; green on a 5 to 4 to 5 wobble stays silent", () => {
    const phases = [2, 3, 4, 5, 4, 5, 3, 3];
    const results = run(triggerLapCounter, "lmu", phases.map((phase) => ({ ...RACE, "session.game-phase": phase })));
    const evidence = ["session.game-phase", "session.session-type"];
    expect(results).toEqual([null, phaseDraft("pre-lights", evidence), null, phaseDraft("green-flag", evidence), null, null, null, null]);
  });

  test("lmu start: formation seen in practice is consumed, a race green later still announces green", () => {
    const practice = (phase: number) => ({ "session.session-type": "practice", "session.game-phase": phase });
    const results = run(triggerLapCounter, "lmu", [practice(2), practice(3), { ...RACE, "session.game-phase": 4 }, { ...RACE, "session.game-phase": 5 }]);
    expect(results).toEqual([null, null, null, phaseDraft("green-flag", ["session.game-phase", "session.session-type"])]);
  });

  test("lmu start: a frame without game phase neither arms nor disturbs the stored phase", () => {
    const results = run(triggerLapCounter, "lmu", [RACE, { ...RACE, "session.game-phase": 2 }, RACE, { ...RACE, "session.game-phase": 3 }]);
    expect(results).toEqual([null, null, null, phaseDraft("pre-lights", ["session.game-phase", "session.session-type"])]);
  });

  test("lmu: green flag on the frame the lap number ticks", () => {
    const results = run(triggerLapCounter, "lmu", [lap(1, { "session.game-phase": 4 }), lap(2, { "session.game-phase": 5 })]);
    expect(results[1]).toEqual(phaseDraft("green-flag", ["session.game-phase", "session.session-type"]));
  });

  test("f1-2025: final lap and lights out on the same frame return both events", () => {
    const total = { "timing.total-laps": 3 };
    const results = run(triggerLapCounter, "f1-2025", [lap(2, total), lap(3, { ...total, "race.race-start-at": 9 })]);
    expect(results[1]).toEqual([finalLapByCount("f1-2025", 3, 3), phaseDraft("green-flag", ["race.race-start-at", "session.session-type"])]);
  });

  test("ac-evo last lap: fires once per false-to-true edge, re-arms after the flag drops", () => {
    const frame = (flag: boolean) => EVO_RACE({ "timing.is-last-lap": flag, "timing.lap-number": 5, "timing.total-laps": 5 });
    const results = run(triggerLapCounter, "ac-evo", [frame(false), frame(true), frame(true), frame(false), frame(true)]);
    expect(results).toEqual([null, evoFinalLap(true), null, null, evoFinalLap(true)]);
  });

  test("ac-evo: pit exit takes priority over last lap when both flip on the same frame", () => {
    const results = run(triggerLapCounter, "ac-evo", [
      EVO_RACE({ "race.pit-status": "in_pit", "timing.is-last-lap": false }),
      EVO_RACE({ "race.pit-status": "out", "timing.is-last-lap": true }),
    ]);
    expect(results[1]).toEqual(phaseDraft("pre-lights", ["race.pit-status", "session.session-type"]));
  });

  test("iracing final lap: called once at the own crossing under white, and again only after the lap count restarts", () => {
    const frame = (lapNumber: number, flags: number) => lap(lapNumber, { "session.session-flags": flags });
    const final = (lapNumber: number) => draft("final-lap", { lap: lapNumber }, IRACING_FINAL_LAP_EVIDENCE);
    const results = run(triggerLapCounter, "iracing", [frame(6, 0), frame(6, 2), frame(7, 2), frame(7, 0), frame(8, 2), frame(1, 0), frame(2, 2)]);
    expect(results).toEqual([null, null, final(7), null, null, null, final(2)]);
  });

  test("iracing start: pre-lights only on exactly 2 to 3; green on any change into 4 (re-announces after 4 to 5 to 4)", () => {
    const results = run(triggerLapCounter, "iracing", [2, 3, 4, 4, 5, 4].map((state) => ({ ...RACE, "session.session-state": state })));
    const evidence = ["session.session-state", "session.session-type"];
    expect(results).toEqual([null, phaseDraft("pre-lights", evidence), phaseDraft("green-flag", evidence), null, null, phaseDraft("green-flag", evidence)]);
  });

  test("iracing start: green needs a known previous state, missing then 4 is silent", () => {
    const results = run(triggerLapCounter, "iracing", [RACE, { ...RACE, "session.session-state": 4 }]);
    expect(results).toEqual([null, null]);
  });

  eachGame("lap counter: gt7 and games without a handler ignore every input", (game) => {
    if (game !== "gt7") return;
    const busy = (n: number): Values => lap(n, { "timing.total-laps": 3, "session.session-state": n + 2, "session.game-phase": n + 2, "race.race-start-at": n, "timing.is-last-lap": n === 3, "session.session-flags": n === 3 ? 2 : 0 });
    expect(run(triggerLapCounter, game, [busy(1), busy(2), busy(3), busy(4)])).toEqual([null, null, null, null]);
  });
});


const clock = (remainingSeconds: number | undefined, extra: Values = {}): Values => ({
  "race.is-race-on": true,
  "race.is-timed-race": true,
  ...RACE,
  ...(remainingSeconds === undefined ? {} : { "timing.session-time-remain": remainingSeconds, "timing.session-time-left-ms": remainingSeconds * 1000 }),
  ...extra,
});
const TIMED: GameId[] = ["acc", "ac-evo"];
const raceTimeDraft = (game: GameId, remainingSeconds: number, milestoneSeconds: number, nativePhase?: number) =>
  draft("race-time-remaining", { remainingSeconds, milestoneSeconds, minutesRemaining: milestoneSeconds / 60 },
    game === "ac-evo"
      ? ["timing.session-time-left-ms", "race.is-timed-race", "race.is-race-on"]
      : nativePhase === undefined
        ? ["timing.session-time-remain", "race.is-race-on", "session.session-type"]
        : ["timing.session-time-remain", "race.is-race-on", "session.session-type", "session.session-state"]);
const at = (remaining: number, milestone: number, phase?: number): Expect => only(TIMED, (g) => raceTimeDraft(g, remaining, milestone, phase));

matrix("RaceTime milestones (acc seconds clock, ac-evo millisecond clock)", triggerRaceTime, [
  { name: "remaining 1000s to 899.5s crosses the 900s (15 min) milestone", steps: [clock(1000), clock(899.5)], expect: at(899.5, 900) },
  { name: "remaining 901s to 900s (exactly at 900 counts)", steps: [clock(901), clock(900)], expect: at(900, 900) },
  { name: "remaining 901s to 900.5s (still above 900)", steps: [clock(901), clock(900.5)], expect: nobody },
  { name: "remaining 700s to 599s crosses 600s (10 min)", steps: [clock(700), clock(599)], expect: at(599, 600) },
  { name: "remaining 400s to 299s crosses 300s (5 min)", steps: [clock(400), clock(299)], expect: at(299, 300) },
  { name: "remaining 200s to 119s crosses 120s (2 min)", steps: [clock(200), clock(119)], expect: at(119, 120) },
  { name: "remaining 61s to 60s crosses 60s (1 min)", steps: [clock(61), clock(60)], expect: at(60, 60) },
  { name: "remaining 61s to 60.5s (still above 60)", steps: [clock(61), clock(60.5)], expect: nobody },
  { name: "remaining 1000s to 100s announces only the latest crossed milestone, 120s", steps: [clock(1000), clock(100)], expect: at(100, 120) },
  { name: "joined at 500s: elapsed 900s and 600s milestones never announce, 400s is silent", steps: [clock(500), clock(400)], expect: nobody },
  { name: "joined at 500s: 300s milestone announces at 299s", steps: [clock(500), clock(299)], expect: at(299, 300) },
  { name: "joined at 50s: every milestone already consumed", steps: [clock(50), clock(40)], expect: nobody },
  { name: "remaining 61s to 0s (finish) is silent", steps: [clock(61), clock(0)], expect: nobody },
  { name: "remaining 100s to -1s (negative) is silent", steps: [clock(100), clock(-1)], expect: nobody },
  { name: "race-on 1 (numeric) counts as on", steps: [clock(1000, { "race.is-race-on": 1 }), clock(899, { "race.is-race-on": 1 })], expect: at(899, 900) },
  { name: "race-on false", steps: [clock(1000, { "race.is-race-on": false }), clock(899, { "race.is-race-on": false })], expect: nobody },
  { name: "race-on 0", steps: [clock(1000, { "race.is-race-on": 0 }), clock(899, { "race.is-race-on": 0 })], expect: nobody },
  { name: "race-on missing", steps: [clock(1000, { "race.is-race-on": undefined }), clock(899, { "race.is-race-on": undefined })], expect: nobody },
  { name: "clock missing on the crossing frame", steps: [clock(1000), clock(undefined)], expect: nobody },
  { name: "practice session: acc needs a race, ac-evo does not", steps: [clock(1000, { "session.session-type": "practice" }), clock(899, { "session.session-type": "practice" })], expect: only(["ac-evo"], raceTimeDraft("ac-evo", 899, 900)) },
  { name: "timed-race flag false: ac-evo needs a timed race, acc does not", steps: [clock(1000, { "race.is-timed-race": false }), clock(899, { "race.is-timed-race": false })], expect: only(["acc"], raceTimeDraft("acc", 899, 900)) },
  { name: "session state 5 (running): acc evidence adds session-state, ac-evo unchanged", steps: [clock(1000, { "session.session-state": 5 }), clock(899, { "session.session-state": 5 })], expect: merge(only(["acc"], raceTimeDraft("acc", 899, 900, 5)), only(["ac-evo"], raceTimeDraft("ac-evo", 899, 900))) },
  { name: "session state 4 (racing in iracing): acc is inactive, ac-evo ignores it", steps: [clock(1000, { "session.session-state": 4 }), clock(899, { "session.session-state": 4 })], expect: merge(only(["iracing"], raceTimeDraft("iracing", 899, 900, 4)), only(["ac-evo"], raceTimeDraft("ac-evo", 899, 900))) },
  { name: "session state 4 with a lap limit: iracing runs to laps", steps: [clock(1000, { "session.session-state": 4, "timing.total-laps": 20 }), clock(899, { "session.session-state": 4, "timing.total-laps": 20 })], expect: only(["ac-evo"], raceTimeDraft("ac-evo", 899, 900)) },
  { name: "session state 3 (formation): acc is inactive, ac-evo ignores it", steps: [clock(1000, { "session.session-state": 3 }), clock(899, { "session.session-state": 3 })], expect: only(["ac-evo"], raceTimeDraft("ac-evo", 899, 900)) },
]);

describe("RaceTime multi-step", () => {
  test("acc each milestone announces once: 900, 600, 300, 120, 60, never repeated by later samples", () => {
    const remaining = [1000, 899, 898, 599, 598, 299, 119, 118, 59, 58, 0];
    const results = run(triggerRaceTime, "acc", remaining.map((r) => clock(r)));
    expect(results).toEqual([
      null,
      raceTimeDraft("acc", 899, 900), null,
      raceTimeDraft("acc", 599, 600), null,
      raceTimeDraft("acc", 299, 300),
      raceTimeDraft("acc", 119, 120), null,
      raceTimeDraft("acc", 59, 60), null,
      null,
    ]);
  });

  test("ac-evo converts milliseconds to seconds: 899500 ms reports 899.5 s", () => {
    const results = run(triggerRaceTime, "ac-evo", [clock(1000), clock(899.5)]);
    expect(results[1]).toEqual(raceTimeDraft("ac-evo", 899.5, 900));
  });

  test("acc race time: leaving the running phase disarms, returning re-baselines and re-announces milestones", () => {
    const running = (r: number) => clock(r, { "session.session-state": 5 });
    const paused = (r: number) => clock(r, { "session.session-state": 6 });
    const results = run(triggerRaceTime, "acc", [running(1000), running(899), paused(850), running(1000), running(899)]);
    expect(results).toEqual([null, raceTimeDraft("acc", 899, 900, 5), null, null, raceTimeDraft("acc", 899, 900, 5)]);
  });

  test("acc race time: clock jumping back up does not disarm, so a repeated 900s crossing stays silent", () => {
    const results = run(triggerRaceTime, "acc", [clock(1000), clock(899), clock(1000), clock(899)]);
    expect(results).toEqual([null, raceTimeDraft("acc", 899, 900), null, null]);
  });

  test("acc race time: negative remaining disarms, the next sample re-baselines", () => {
    const results = run(triggerRaceTime, "acc", [clock(1000), clock(-1), clock(899), clock(598)]);
    expect(results).toEqual([null, null, null, raceTimeDraft("acc", 598, 600)]);
  });

  eachGame("race time: unrelated games never announce", (game) => {
    if (TIMED.includes(game) || game === "iracing") return;
    expect(run(triggerRaceTime, game, [clock(1000), clock(899), clock(598)])).toEqual([null, null, null]);
  });
});


const FINISH_FLAG_GAMES: GameId[] = ["acc", "ac-evo", "iracing"];
const STATUS_GAMES: GameId[] = ["f1-2025", "lmu", "ams2"];
const finishDraft = (game: GameId, position?: number) => {
  const source = game === "iracing" ? "session.session-flags" : game === "f1-2025" ? "race.result-status" : game === "lmu" || game === "ams2" ? "race.finish-status" : "race.flag-status";
  const evidence = STATUS_GAMES.includes(game) ? [source, "session.session-type"] : [source, "timing.lap-number", "session.session-type"];
  return draft("race-finished", position === undefined ? {} : { position }, position === undefined ? evidence : [...evidence, game === "iracing" ? "race.player-class-position" : "race.race-position"]);
};
const flags = (checkered: boolean): Values => ({ "race.flag-status": checkered ? "checkered" : "green", "session.session-flags": checkered ? 1 : 0 });
const statuses = (finished: boolean): Values => ({ "race.result-status": finished ? 3 : 2, "race.finish-status": finished ? 1 : 0 });
const end = (lapNumber: number | undefined, position: number | undefined, checkered: boolean, finished: boolean, extra: Values = {}): Values =>
  ({ ...RACE, ...flags(checkered), ...statuses(finished), "timing.lap-number": lapNumber, "race.race-position": position, "race.player-class-position": position, ...extra });
const FINISHERS = (position?: number): Expect => (g) => (FINISH_FLAG_GAMES.includes(g) || STATUS_GAMES.includes(g) ? finishDraft(g, position) : null);

matrix("SessionEndMessages race finished", triggerSessionEndMessages, [
  { name: "flag raised and own lap 5 to 6 crossing in P3 (all finish signals set) announces race-finished position 3", steps: [end(5, 3, false, false), end(6, 3, true, true)], expect: FINISHERS(3) },
  { name: "flag raised and lap crossing with position missing announces without position", steps: [end(5, undefined, false, false), end(6, undefined, true, true)], expect: FINISHERS(undefined) },
  { name: "flag raised and lap crossing with position 0 (invalid) announces without position", steps: [end(5, 0, false, false), end(6, 0, true, true)], expect: FINISHERS(undefined) },
  { name: "finish signals set in practice", steps: [end(5, 3, false, false, { "session.session-type": "practice" }), end(6, 3, true, true, { "session.session-type": "practice" })], expect: nobody },
  { name: "flag raised, lap stays 5, P3: only status games announce (checkered flag games wait for a crossing)", steps: [end(5, 3, false, false), end(5, 3, true, true)], expect: only(STATUS_GAMES, (g) => finishDraft(g, 3)) },
  { name: "lap crossing 5 to 6 while flag not raised: flag games silent", steps: [end(5, 3, false, false), end(6, 3, false, false)], expect: nobody },
  { name: "flag raised, lap 5 to 4 (decrease) is not a crossing", steps: [end(5, 3, false, false), end(4, 3, true, false)], expect: nobody },
  { name: "flag raised, lap missing on second frame", steps: [end(5, 3, false, false), end(undefined, 3, true, false)], expect: nobody },
  { name: "flag raised and lap 5 to 6 without finish status: status games silent", steps: [end(5, 3, false, false), end(6, 3, true, false)], expect: only(FINISH_FLAG_GAMES, (g) => finishDraft(g, 3)) },
  { name: "winner flag lag: lap 5 to 6 at 10s, flag raised at 13s (exactly 3000 ms) in P1", steps: [end(5, 1, false, false, { t: 0 }), end(6, 1, false, false, { t: 10_000 }), end(6, 1, true, false, { t: 13_000 })], expect: only(FINISH_FLAG_GAMES, (g) => finishDraft(g, 1)) },
  { name: "winner flag lag: flag raised at 13.001s (3001 ms after the lap tick) in P1", steps: [end(5, 1, false, false, { t: 0 }), end(6, 1, false, false, { t: 10_000 }), end(6, 1, true, false, { t: 13_001 })], expect: nobody },
  { name: "winner flag lag: flag raised 2s after the lap tick but in P2", steps: [end(5, 2, false, false, { t: 0 }), end(6, 2, false, false, { t: 10_000 }), end(6, 2, true, false, { t: 12_000 })], expect: nobody },
  { name: "winner flag lag: flag raised in P1 but no lap tick was ever seen", steps: [end(5, 1, false, false, { t: 0 }), end(5, 1, false, false, { t: 1_000 }), end(5, 1, true, false, { t: 2_000 })], expect: nobody },
  { name: "finish status flips with lap 5 unchanged and position missing: status games announce without position", steps: [end(5, undefined, false, false), end(5, undefined, false, true)], expect: only(STATUS_GAMES, (g) => finishDraft(g, undefined)) },
]);

const accEnd = (phase: unknown): Values => ({ ...RACE, "session.session-state": phase });
const sessionEnded = draft("session-ended", { sessionPhase: "finished" }, ["session.session-state"]);

matrix("SessionEndMessages acc session over", triggerSessionEndMessages, [
  { name: "session state 5 to 6 (SessionOver) announces session-ended", steps: [accEnd(5), accEnd(6)], expect: only(["acc"], sessionEnded) },
  { name: "session state 5 to 7 (PostSession) announces session-ended", steps: [accEnd(5), accEnd(7)], expect: only(["acc"], sessionEnded) },
  { name: "session state 5 to 8 (ResultUI) announces session-ended", steps: [accEnd(5), accEnd(8)], expect: only(["acc"], sessionEnded) },
  { name: "session state 6 to 7 after already armed at 6 (once only)", steps: [accEnd(6), accEnd(7)], expect: nobody },
  { name: "session state 4 to 6 (never reached running)", steps: [accEnd(4), accEnd(6)], expect: nobody },
  { name: "session state 5 to 4", steps: [accEnd(5), accEnd(4)], expect: nobody },
  { name: "session state 5 to 9 (out of range)", steps: [accEnd(5), accEnd(9)], expect: nobody },
  { name: "session state 6 announces even in practice", steps: [{ "session.session-type": "practice", "session.session-state": 5 }, { "session.session-type": "practice", "session.session-state": 6 }], expect: only(["acc"], sessionEnded) },
]);

describe("SessionEndMessages multi-step", () => {
  test("acc session over: fires once, a 6 to 5 to 6 wobble stays silent, out-of-range phase disarms and re-arms", () => {
    const results = run(triggerSessionEndMessages, "acc", [5, 6, 6, 5, 6, 9, 5, 6].map(accEnd));
    expect(results).toEqual([null, sessionEnded, null, null, null, null, null, sessionEnded]);
  });

  eachGame("race finished: checkered then own crossing fires once, later crossings silent, flag dropped then raised re-arms", (game) => {
    if (!FINISH_FLAG_GAMES.includes(game)) return;
    const frames = [
      end(5, 3, false, false),
      end(5, 3, true, false),
      end(6, 3, true, false),
      end(7, 3, true, false),
      end(7, 3, false, false),
      end(7, 3, true, false),
      end(8, 3, true, false),
    ];
    expect(run(triggerSessionEndMessages, game, frames)).toEqual([null, null, finishDraft(game, 3), null, null, null, finishDraft(game, 3)]);
  });

  eachGame("race finished: status flips to finished fire once, re-arm after leaving finished, missing status keeps the previous value", (game) => {
    if (!STATUS_GAMES.includes(game)) return;
    const frames = [end(5, 2, false, false), end(5, 2, false, true), end(5, 2, false, true), end(5, 2, false, false), end(5, 2, false, true)];
    expect(run(triggerSessionEndMessages, game, frames)).toEqual([null, finishDraft(game, 2), null, null, finishDraft(game, 2)]);
    const gap = { ...RACE, "race.race-position": 2 };
    expect(run(triggerSessionEndMessages, game, [end(5, 2, false, false), gap, end(5, 2, false, true)])).toEqual([null, null, finishDraft(game, 2)]);
    expect(run(triggerSessionEndMessages, game, [end(5, 2, false, true), end(5, 2, false, true)])).toEqual([null, null]);
  });

  eachGame("race finished: fm-2023 and gt7 have no finish handler", (game) => {
    if (game !== "fm-2023" && game !== "gt7") return;
    expect(run(triggerSessionEndMessages, game, [end(5, 1, false, false), end(6, 1, true, true), end(7, 1, true, true)])).toEqual([null, null, null]);
  });

  test("acc: checkered finish and session-over on the same frame return both events", () => {
    const frame = (lapNumber: number, phase: number, checkered: boolean) => ({ ...RACE, "race.flag-status": checkered ? "checkered" : "green", "timing.lap-number": lapNumber, "race.race-position": 2, "session.session-state": phase });
    const results = run(triggerSessionEndMessages, "acc", [frame(5, 5, false), frame(6, 6, true)]);
    expect(results[1]).toEqual([finishDraft("acc", 2), sessionEnded]);
  });
});


const PIT_ROAD_GAMES: GameId[] = ["iracing", "lmu", "ams2", "raceroom"];
const lapTimeEvidence = (game: GameId): string[] =>
  game === "fm-2023" ? ["timing.lap-number", "timing.last-lap"]
    : PIT_ROAD_GAMES.includes(game) ? ["timing.lap-number", "timing.last-lap", "race.on-pit-road"]
      : ["timing.lap-number", "timing.last-lap", "race.pit-status"];
const lapDone = (lapNumber: number, time: number, improvement?: "personal-best" | "faster"): Expect => (game) =>
  {
  const lap = game === "fm-2023" ? lapNumber + 1 : lapNumber;
  return draft("lap-completed", improvement ? { lap, time, improvement } : { lap, time }, lapTimeEvidence(game));
};
const lt = (lapNumber: unknown, extra: Values = {}): Values => ({ "timing.lap-number": lapNumber, ...extra });
const paceDraft = (lapNumber: number, deltaMs: number) => draft("pace-update", { lap: lapNumber, deltaMs }, ["timing.lap-fraction", "timing.current-lap"]);

matrix("LapTimes lap completed", triggerLapTimes, [
  { name: "lap 1 to 2 with last lap 90.5s announces lap 1 time 90.5", steps: [lt(1), lt(2, { "timing.last-lap": 90.5 })], expect: lapDone(1, 90.5) },
  { name: "lap 1 to 2 with last lap 0 (no time yet)", steps: [lt(1), lt(2, { "timing.last-lap": 0 })], expect: nobody },
  { name: "last lap published a few frames after the line announces lap 1 time", steps: [lt(1, { "timing.last-lap": 0 }), lt(2, { "timing.last-lap": 0 }), lt(2, { "timing.last-lap": 90.5, "timing.current-lap": 0.2 })], expect: lapDone(1, 90.5) },
  { name: "previous lap time still shown at the line waits for the new time", steps: [lt(1, { "timing.last-lap": 88 }), lt(2, { "timing.last-lap": 88 }), lt(2, { "timing.last-lap": 90.5, "timing.current-lap": 0.2 })], expect: lapDone(1, 90.5) },
  { name: "last lap published more than 10 s after the line is never announced with its time", steps: [lt(1, { "timing.last-lap": 0 }), ...Array.from({ length: 12 }, () => lt(2, { "timing.last-lap": 0 })), lt(2, { "timing.last-lap": 90.5 })], expect: nobody },
  { name: "lap 1 to 2 with last lap -5", steps: [lt(1), lt(2, { "timing.last-lap": -5 })], expect: nobody },
  { name: "lap 1 to 2 with last lap missing", steps: [lt(1), lt(2)], expect: nobody },
  { name: "lap 1 to 2 with last lap NaN", steps: [lt(1), lt(2, { "timing.last-lap": Number.NaN })], expect: nobody },
  { name: "lap stays 1 with a last lap time", steps: [lt(1), lt(1, { "timing.last-lap": 90 })], expect: nobody },
  { name: "lap 2 back to 1 with a last lap time", steps: [lt(2), lt(1, { "timing.last-lap": 90 })], expect: nobody },
  { name: "lap number missing on the new frame", steps: [lt(1), { "timing.last-lap": 90 }], expect: nobody },
  { name: "lap number missing on the arming frame", steps: [{}, lt(2, { "timing.last-lap": 90 })], expect: nobody },
  { name: "lap 1 to 2 with pit-status in_pit: only fm-2023 and the on-pit-road games ignore pit-status", steps: [lt(1), lt(2, { "timing.last-lap": 90, "race.pit-status": "in_pit" })], expect: only(["fm-2023", ...PIT_ROAD_GAMES], lapDone(1, 90)) },
  { name: "lap 1 to 2 with pit-status true", steps: [lt(1), lt(2, { "timing.last-lap": 90, "race.pit-status": true })], expect: only(["fm-2023", ...PIT_ROAD_GAMES], lapDone(1, 90)) },
  { name: "lap 1 to 2 with pit-status pit_lane", steps: [lt(1), lt(2, { "timing.last-lap": 90, "race.pit-status": "pit_lane" })], expect: only(["fm-2023", ...PIT_ROAD_GAMES], lapDone(1, 90)) },
  { name: "lap 1 to 2 with pit-status out", steps: [lt(1), lt(2, { "timing.last-lap": 90, "race.pit-status": "out" })], expect: lapDone(1, 90) },
  { name: "lap 1 to 2 with on-pit-road true: the on-pit-road games are silent", steps: [lt(1), lt(2, { "timing.last-lap": 90, "race.on-pit-road": true })], expect: only(without(...PIT_ROAD_GAMES), lapDone(1, 90)) },
  { name: "lap 1 to 2 with on-pit-road false", steps: [lt(1), lt(2, { "timing.last-lap": 90, "race.on-pit-road": false })], expect: lapDone(1, 90) },
  { name: "lap 1 to 2 invalid lap (current-lap-valid false before the tick) still announces the time without improvement", steps: [lt(1, { "timing.current-lap-valid": false }), lt(2, { "timing.last-lap": 80 })], expect: lapDone(1, 80) },
]);

describe("one lap callout per completed lap", () => {
  for (const game of ["fm-2023", "ams2", "lmu"] as const) {
    test(`${game}: a published time gives one callout, a lap with no known time none`, () => {
      const timed = run(triggerLapTimes, game, [lt(1, { "timing.current-lap": 89 }), lt(2, { "timing.last-lap": 90, "timing.current-lap": 0.1 }), lt(2, { "timing.last-lap": 90, "timing.current-lap": 12 })]);
      expect(timed).toEqual([null, lapDone(1, 90)(game), null]);
      const untimed = run(triggerLapTimes, game, [lt(1), ...Array.from({ length: 13 }, () => lt(2, { "timing.last-lap": 0 }))]);
      expect(untimed.filter((outcome) => outcome !== null)).toEqual([]);
    });
  }
});

const paceFrames = (final: Values, options: { mid?: boolean; previousFraction?: number } = {}): Values[] => [
  lt(1, { "timing.lap-fraction": 0.3, "timing.current-lap": 27 }),
  ...(options.mid === false ? [] : [lt(1, { "timing.lap-fraction": 0.6, "timing.current-lap": 45 })]),
  lt(2, { "timing.last-lap": 90, "timing.lap-fraction": 0.05, "timing.current-lap": 2 }),
  lt(2, { "timing.lap-fraction": options.previousFraction ?? 0.3, "timing.current-lap": 27 }),
  lt(2, final),
];
const crossing = (current: unknown, extra: Values = {}): Values => ({ "timing.lap-fraction": 0.6, "timing.current-lap": current, ...extra });

const withPreviousLap = (late: Values): Values[] => {
  const frames = paceFrames(crossing(45.25));
  return [...frames.slice(0, 2), lt(1, { "timing.lap-fraction": 0.9, "timing.current-lap": 80, ...late }), ...frames.slice(2)];
};

matrix("LapTimes mid-lap pace update", triggerLapTimes, [
  { name: "mid-lap 45.25s vs last lap's 45s midpoint reports deltaMs 250", steps: paceFrames(crossing(45.25)), expect: () => paceDraft(2, 250) },
  { name: "mid-lap 44.5s vs last lap's 45s midpoint reports deltaMs -500", steps: paceFrames(crossing(44.5)), expect: () => paceDraft(2, -500) },
  { name: "mid-lap 45.44s vs last lap's 45s midpoint reports deltaMs 440", steps: paceFrames(crossing(45.44)), expect: () => paceDraft(2, 440) },
  { name: "mid-lap 45.46s vs last lap's 45s midpoint reports deltaMs 460", steps: paceFrames(crossing(45.46)), expect: () => paceDraft(2, 460) },
  { name: "lap fraction reaches exactly 0.5 from 0.3", steps: paceFrames(crossing(45.25, { "timing.lap-fraction": 0.5 })), expect: () => paceDraft(2, 250) },
  { name: "lap fraction reaches 0.49 from 0.3", steps: paceFrames(crossing(45.25, { "timing.lap-fraction": 0.49 })), expect: nobody },
  { name: "lap fraction already 0.5 on the previous frame", steps: paceFrames(crossing(45.25), { previousFraction: 0.5 }), expect: nobody },
  { name: "lap fraction missing on the crossing frame", steps: paceFrames({ "timing.current-lap": 45.25 }), expect: nobody },
  { name: "current lap time 0", steps: paceFrames(crossing(0)), expect: nobody },
  { name: "current lap time missing", steps: paceFrames({ "timing.lap-fraction": 0.6 }), expect: nobody },
  { name: "no last-lap mid sample recorded yet (first lap had no mid-lap sample)", steps: paceFrames(crossing(45.25), { mid: false }), expect: nobody },
  { name: "invalid current lap is not compared", steps: paceFrames(crossing(45.25, { "timing.current-lap-valid": false })), expect: only(["ac-evo"], paceDraft(2, 250)) },
  { name: "invalid previous lap is not a reference", steps: withPreviousLap({ "timing.current-lap-valid": false }), expect: only(["ac-evo"], paceDraft(2, 250)) },
  { name: "previous lap through the pits is not a reference on pit-road games", steps: withPreviousLap({ "race.on-pit-road": true }), expect: only(without(...PIT_ROAD_GAMES), paceDraft(2, 250)) },
  { name: "a lap without a midpoint clears the older reference", steps: [...paceFrames(crossing(45.25)), lt(4, { "timing.lap-fraction": 0.3, "timing.current-lap": 27 }), lt(4, crossing(44))], expect: nobody },
  { name: "midpoint more than a fifth away from the last lap is not comparable", steps: paceFrames(crossing(60)), expect: nobody },
  { name: "rewinding across the midpoint does not repeat the call", steps: [...paceFrames(crossing(45.25)), lt(2, { "timing.lap-fraction": 0.3, "timing.current-lap": 27 }), lt(2, crossing(44))], expect: nobody },
  { name: "rewinding to the previous lap drops the reference", steps: [...paceFrames(crossing(45.25)), lt(1, { "timing.lap-fraction": 0.9, "timing.current-lap": 80 }), lt(2, { "timing.lap-fraction": 0.3, "timing.current-lap": 27 }), lt(2, crossing(44))], expect: nobody },
  { name: "pit-status in_pit at the mid-lap mark: every game except fm-2023 is silent", steps: paceFrames(crossing(45.25, { "race.pit-status": "in_pit" })), expect: only(["fm-2023"], paceDraft(2, 250)) },
  { name: "pit-status true at the mid-lap mark", steps: paceFrames(crossing(45.25, { "race.pit-status": true })), expect: only(["fm-2023"], paceDraft(2, 250)) },
  { name: "pit-status out at the mid-lap mark", steps: paceFrames(crossing(45.25, { "race.pit-status": "out" })), expect: () => paceDraft(2, 250) },
  { name: "on-pit-road true at the mid-lap mark: iracing/lmu/ams2 silent", steps: paceFrames(crossing(45.25, { "race.on-pit-road": true })), expect: only(without(...PIT_ROAD_GAMES), paceDraft(2, 250)) },
  { name: "on-pit-road false at the mid-lap mark", steps: paceFrames(crossing(45.25, { "race.on-pit-road": false })), expect: () => paceDraft(2, 250) },
]);

describe("LapTimes multi-step", () => {
  eachGame("lap times: personal best, faster-than-last, slower and invalid laps (90, 89.5, 91, 90.5, invalid 80, 89.5)", (game) => {
    const frames = [
      lt(1),
      lt(2, { "timing.last-lap": 90 }),
      lt(3, { "timing.last-lap": 89.5 }),
      lt(4, { "timing.last-lap": 91 }),
      lt(5, { "timing.last-lap": 90.5 }),
      lt(5, { "timing.current-lap-valid": false }),
      lt(6, { "timing.last-lap": 80, "timing.current-lap-valid": false }),
      lt(7, { "timing.last-lap": 89.5 }),
    ];
    const results = run(triggerLapTimes, game, frames);
    expect(results).toEqual([
      null,
      lapDone(1, 90)(game),
      lapDone(2, 89.5, "personal-best")(game),
      lapDone(3, 91)(game),
      lapDone(4, 90.5, "faster")(game),
      null,
      lapDone(5, 80)(game),
      lapDone(6, 89.5)(game),
    ]);
  });

  eachGame("lap times: an in-lap through the pits is skipped and leaves best and last untouched", (game) => {
    const pitted = PIT_ROAD_GAMES.includes(game) ? { "race.on-pit-road": true } : { "race.pit-status": "in_pit" };
    const results = run(triggerLapTimes, game, [lt(1), lt(2, { "timing.last-lap": 90 }), lt(3, { "timing.last-lap": 70, ...pitted }), lt(4, { "timing.last-lap": 89 })]);
    expect(results[1]).toEqual(lapDone(1, 90)(game));
    expect(results[2]).toEqual(game === "fm-2023" ? lapDone(2, 70, "personal-best")(game) : null);
    expect(results[3]).toEqual(game === "fm-2023" ? lapDone(3, 89)(game) : lapDone(3, 89, "personal-best")(game));
  });

  eachGame("lap times: pace update compares every lap against the previous lap's midpoint", (game) => {
    const lapCycle = (n: number, mid: number): Values[] => [
      lt(n, { "timing.last-lap": 90, "timing.lap-fraction": 0.05, "timing.current-lap": 2 }),
      lt(n, { "timing.lap-fraction": 0.3, "timing.current-lap": 27 }),
      lt(n, { "timing.lap-fraction": 0.6, "timing.current-lap": mid }),
    ];
    const detect = detector(triggerLapTimes, game);
    if (PACE_UNSUPPORTED.includes(game)) {
      expect(paceFrames(crossing(45.25)).map((values) => detect(values)).at(-1)).toBeNull();
      return;
    }
    expect(paceFrames(crossing(45.25)).map((values) => detect(values)).at(-1)).toEqual(paceDraft(2, 250));
    expect([lapCycle(3, 44.75), lapCycle(4, 45.25), lapCycle(5, 45.25)].map((frames) => frames.map((values) => detect(values))[2]))
      .toEqual([paceDraft(3, -500), paceDraft(4, 500), null]);
  });

  eachGame("lap times: first frame arms silently even when the lap and last lap time are present", (game) => {
    expect(run(triggerLapTimes, game, [lt(5, { "timing.last-lap": 90, "timing.lap-fraction": 0.6, "timing.current-lap": 45 })])).toEqual([null]);
  });
});


const TOTAL3 = { "timing.total-laps": 3 };

matrix("Position with stale or not-ok inputs", triggerPosition, [
  { name: "race-position stale on the changing frame (4 to stale 3)", steps: [pos(4), { ...CLASS_FIELD, "race.race-position": stale(3), "race.player-class-position": stale(3) }], expect: nobody },
  { name: "race-position state not ok on the changing frame", steps: [pos(4), { ...CLASS_FIELD, "race.race-position": notOk(3), "race.player-class-position": notOk(3) }], expect: nobody },
  { name: "race-position stale on the arming frame then fresh 3 (no previous)", steps: [{ ...CLASS_FIELD, "race.race-position": stale(4), "race.player-class-position": stale(4) }, pos(3)], expect: only(without(...OWN_POSITION), (g) => positionDraft(g, { position: 3 })) },
  { name: "player class id stale on the changing frame (class games silent)", steps: [pos(4), pos(3, { ...CLASS_FIELD, "identity.player-car-class-id": stale("gt3") })], expect: merge(only(OWN_POSITION, (g) => positionDraft(g, { position: 3, previous: 4 })), only(["lmu"], (g) => positionDraft(g, { position: 3, previous: 4 }))) },
  { name: "competitor class ids stale on the changing frame (class games silent)", steps: [pos(4), pos(3, { ...CLASS_FIELD, "race.competitor.car-class-id": stale(["gt3", "gt3"]) })], expect: merge(only(OWN_POSITION, (g) => positionDraft(g, { position: 3, previous: 4 })), only(["lmu"], (g) => positionDraft(g, { position: 3, previous: 4 }))) },
  { name: "competitor position list stale on the changing frame (lmu silent)", steps: [pos(4), pos(3, { ...CLASS_FIELD, "race.competitor.position": stale([1, 2]) })], expect: (g) => (g === "lmu" ? null : positionDraft(g, { position: 3, previous: 4 })) },
  { name: "competitor class-position list not ok on the changing frame (lmu silent)", steps: [pos(4), pos(3, { ...CLASS_FIELD, "race.competitor.class-position": notOk([1, 2]) })], expect: (g) => (g === "lmu" ? null : positionDraft(g, { position: 3, previous: 4 })) },
]);

matrix("LapCounter with stale or not-ok inputs", triggerLapCounter, [
  { name: "lap-number stale on the 1 to 2 frame", steps: [lap(1), { ...RACE, "timing.lap-number": stale(2) }], expect: nobody },
  { name: "lap-number not ok on the 1 to 2 frame", steps: [lap(1), { ...RACE, "timing.lap-number": notOk(2) }], expect: nobody },
  { name: "lap-number stale on the arming frame then fresh 2", steps: [{ ...RACE, "timing.lap-number": stale(1) }, lap(2)], expect: nobody },
  { name: "total-laps stale on the 2 to 3 of 3 frame (f1/acc lose final lap)", steps: [lap(2, TOTAL3), lap(3, { "timing.total-laps": stale(3) })], expect: nobody },
  { name: "session-type stale on the 2 to 3 of 3 frame (acc and f1 need a race)", steps: [lap(2, TOTAL3), { "session.session-type": stale("race"), "timing.lap-number": 3, ...TOTAL3 }], expect: nobody },
  { name: "race-start-at stale on the lights-out frame", steps: [RACE, { ...RACE, "race.race-start-at": stale(1234) }], expect: nobody },
  { name: "race-start-at stale on the arming frame then fresh (counts as not started)", steps: [{ ...RACE, "race.race-start-at": stale(1234) }, { ...RACE, "race.race-start-at": 1234 }], expect: only(["f1-2025"], phaseDraft("green-flag", ["race.race-start-at", "session.session-type"])) },
  { name: "session-type stale on the lights-out frame", steps: [RACE, { "session.session-type": stale("race"), "race.race-start-at": 1234 }], expect: nobody },
  { name: "session-state stale on the 2 to 3 frame", steps: [{ ...RACE, "session.session-state": 2 }, { ...RACE, "session.session-state": stale(3) }], expect: nobody },
  { name: "session-state not ok on the 3 to 5 frame", steps: [{ ...RACE, "session.session-state": 3 }, { ...RACE, "session.session-state": notOk(5) }], expect: nobody },
  { name: "session-state stale on the arming frame then fresh 3 (previous 2 unknown)", steps: [{ ...RACE, "session.session-state": stale(2) }, { ...RACE, "session.session-state": 3 }], expect: nobody },
  { name: "session-state stale on the arming frame then fresh 4 (iracing needs a known previous)", steps: [{ ...RACE, "session.session-state": stale(3) }, { ...RACE, "session.session-state": 4 }], expect: nobody },
  { name: "game-phase stale on the 2 to 3 frame", steps: [{ ...RACE, "session.game-phase": 2 }, { ...RACE, "session.game-phase": stale(3) }], expect: nobody },
  { name: "game-phase stale on the arming frame then fresh 3 (lmu arms later, no announcement)", steps: [{ ...RACE, "session.game-phase": stale(2) }, { ...RACE, "session.game-phase": 3 }], expect: nobody },
  { name: "session-type stale on the lmu game-phase 2 to 3 frame", steps: [{ ...RACE, "session.game-phase": 2 }, { "session.session-type": stale("race"), "session.game-phase": 3 }], expect: nobody },
  { name: "pit-status stale on the in_pit to out frame (ac-evo)", steps: [EVO_RACE({ "race.pit-status": "in_pit" }), EVO_RACE({ "race.pit-status": stale("out") })], expect: nobody },
  { name: "is-last-lap stale on the false to true frame (ac-evo)", steps: [EVO_RACE({ "timing.is-last-lap": false, "timing.lap-number": 5, "timing.total-laps": 5 }), EVO_RACE({ "timing.is-last-lap": stale(true), "timing.lap-number": 5, "timing.total-laps": 5 })], expect: nobody },
  { name: "is-last-lap stale on the arming frame then fresh true (ac-evo treats unknown as not false)", steps: [EVO_RACE({ "timing.is-last-lap": stale(false) }), EVO_RACE({ "timing.is-last-lap": true })], expect: nobody },
  { name: "session-flags stale on the white-flag frame (iracing)", steps: [lap(6, { "session.session-flags": 0 }), lap(7, { "session.session-flags": stale(2) })], expect: nobody },
  { name: "session-type stale on the white-flag frame (iracing)", steps: [lap(6, { "session.session-flags": 0 }), { "session.session-type": stale("race"), "timing.lap-number": 7, "session.session-flags": 2 }], expect: nobody },
]);

matrix("RaceTime with stale or not-ok inputs", triggerRaceTime, [
  { name: "clock stale on the 899s frame", steps: [clock(1000), clock(899, { "timing.session-time-remain": stale(899), "timing.session-time-left-ms": stale(899_000) })], expect: nobody },
  { name: "clock not ok on the 899s frame", steps: [clock(1000), clock(899, { "timing.session-time-remain": notOk(899), "timing.session-time-left-ms": notOk(899_000) })], expect: nobody },
  { name: "race-on stale on the 899s frame", steps: [clock(1000), clock(899, { "race.is-race-on": stale(true) })], expect: nobody },
  { name: "session-type stale on the 899s frame (acc needs a fresh race, ac-evo does not)", steps: [clock(1000), clock(899, { "session.session-type": stale("race") })], expect: only(["ac-evo"], raceTimeDraft("ac-evo", 899, 900)) },
  { name: "timed-race flag stale on the 899s frame (ac-evo inactive, acc unaffected)", steps: [clock(1000), clock(899, { "race.is-timed-race": stale(true) })], expect: only(["acc"], raceTimeDraft("acc", 899, 900)) },
  { name: "session-state stale 3 on the 899s frame is ignored (acc active, evidence without session-state)", steps: [clock(1000), clock(899, { "session.session-state": stale(3) })], expect: at(899, 900) },
  { name: "session-state not ok 3 on the 899s frame is ignored", steps: [clock(1000), clock(899, { "session.session-state": notOk(3) })], expect: at(899, 900) },
]);

describe("RaceTime stale multi-step", () => {
  test("acc: one stale clock sample disarms, the next fresh sample re-baselines and the crossing is announced one sample later", () => {
    const results = run(triggerRaceTime, "acc", [clock(1000), clock(950, { "timing.session-time-remain": stale(950) }), clock(899), clock(598)]);
    expect(results).toEqual([null, null, null, raceTimeDraft("acc", 598, 600)]);
  });
});

matrix("SessionEnd with stale or not-ok inputs", triggerSessionEndMessages, [
  { name: "flag signals stale on the finishing crossing (flag games silent, status games unaffected)", steps: [end(5, 3, false, false), end(6, 3, true, true, { "race.flag-status": stale("checkered"), "session.session-flags": stale(1) })], expect: only(STATUS_GAMES, (g) => finishDraft(g, 3)) },
  { name: "lap-number stale on the finishing crossing (flag games silent)", steps: [end(5, 3, false, false), end(6, 3, true, false, { "timing.lap-number": stale(6) })], expect: nobody },
  { name: "result-status and finish-status stale on the finish frame (status games silent)", steps: [end(5, 3, false, false), end(5, 3, false, true, { "race.result-status": stale(3), "race.finish-status": stale(1) })], expect: nobody },
  { name: "finish status not ok on the finish frame", steps: [end(5, 3, false, false), end(5, 3, false, true, { "race.result-status": notOk(3), "race.finish-status": notOk(1) })], expect: nobody },
  { name: "session-type stale on the finish frame", steps: [end(5, 3, false, false), end(6, 3, true, true, { "session.session-type": stale("race") })], expect: nobody },
  { name: "position stale on the finishing crossing announces without position", steps: [end(5, 3, false, false), end(6, 3, true, true, { "race.race-position": stale(3), "race.player-class-position": stale(3) })], expect: FINISHERS(undefined) },
  { name: "position not ok on the finishing crossing announces without position", steps: [end(5, 3, false, false), end(6, 3, true, true, { "race.race-position": notOk(3), "race.player-class-position": notOk(3) })], expect: FINISHERS(undefined) },
  { name: "acc session-state stale 6 on the session-over frame", steps: [accEnd(5), { ...RACE, "session.session-state": stale(6) }], expect: nobody },
  { name: "acc session-state not ok 6 on the session-over frame", steps: [accEnd(5), { ...RACE, "session.session-state": notOk(6) }], expect: nobody },
]);

describe("SessionEnd stale multi-step", () => {
  test("acc: stale session-state disarms the session-over detector, so 5 then stale then 6 only re-arms", () => {
    const results = run(triggerSessionEndMessages, "acc", [accEnd(5), { ...RACE, "session.session-state": stale(5) }, accEnd(6)]);
    expect(results).toEqual([null, null, null]);
  });

  eachGame("race finished: a stale status frame keeps the previous value, fresh finished afterwards still fires once", (game) => {
    if (!STATUS_GAMES.includes(game)) return;
    const staleFrame = end(5, 2, false, false, { "race.result-status": stale(3), "race.finish-status": stale(1) });
    expect(run(triggerSessionEndMessages, game, [end(5, 2, false, false), staleFrame, end(5, 2, false, true)])).toEqual([null, null, finishDraft(game, 2)]);
  });
});

matrix("LapTimes with stale or not-ok inputs", triggerLapTimes, [
  { name: "last-lap stale on the 1 to 2 frame", steps: [lt(1), lt(2, { "timing.last-lap": stale(90) })], expect: nobody },
  { name: "last-lap not ok on the 1 to 2 frame", steps: [lt(1), lt(2, { "timing.last-lap": notOk(90) })], expect: nobody },
  { name: "lap-number stale on the 1 to 2 frame", steps: [lt(1), lt(stale(2), { "timing.last-lap": 90 })], expect: nobody },
  { name: "lap-number stale on the arming frame then fresh 2", steps: [lt(stale(1)), lt(2, { "timing.last-lap": 90 })], expect: nobody },
  { name: "pit-status in_pit stale on the 1 to 2 frame is ignored (announces everywhere)", steps: [lt(1), lt(2, { "timing.last-lap": 90, "race.pit-status": stale("in_pit") })], expect: lapDone(1, 90) },
  { name: "pit-status in_pit not ok on the 1 to 2 frame is ignored", steps: [lt(1), lt(2, { "timing.last-lap": 90, "race.pit-status": notOk("in_pit") })], expect: lapDone(1, 90) },
  { name: "on-pit-road true stale on the 1 to 2 frame is ignored", steps: [lt(1), lt(2, { "timing.last-lap": 90, "race.on-pit-road": stale(true) })], expect: lapDone(1, 90) },
  { name: "mid-lap fraction stale on the crossing frame", steps: paceFrames({ "timing.lap-fraction": stale(0.6), "timing.current-lap": 45.25 }), expect: nobody },
  { name: "mid-lap current-lap time stale on the crossing frame", steps: paceFrames({ "timing.lap-fraction": 0.6, "timing.current-lap": stale(45.25) }), expect: nobody },
  { name: "mid-lap current-lap-valid false but stale is read as valid", steps: paceFrames(crossing(45.25, { "timing.current-lap-valid": stale(false) })), expect: () => paceDraft(2, 250) },
  { name: "mid-lap pit-status in_pit stale is ignored", steps: paceFrames(crossing(45.25, { "race.pit-status": stale("in_pit") })), expect: () => paceDraft(2, 250) },
  { name: "mid-lap on-pit-road true stale is ignored", steps: paceFrames(crossing(45.25, { "race.on-pit-road": stale(true) })), expect: () => paceDraft(2, 250) },
]);

describe("LapTimes stale multi-step", () => {
  eachGame("lap times: stale current-lap-valid false is read as valid so a faster lap is a personal best", (game) => {
    const results = run(triggerLapTimes, game, [lt(1), lt(2, { "timing.last-lap": 90 }), lt(3, { "timing.current-lap-valid": stale(false) }), lt(4, { "timing.last-lap": 89 })]);
    expect(results[3]).toEqual(lapDone(3, 89, "personal-best")(game));
  });
});


describe("session area cells", () => {
  const NO_DATA: Record<string, readonly string[]> = { gt7: ["position-changed", "lap-time", "pace-update"] };
  test("a cell is no-data exactly where its gate holds an id the game does not provide", () => {
    for (const game of KNOWN_GAME_IDS) {
      for (const event of CALLOUT_AREAS.session) {
        const status: string = SESSION_CELLS[game][event].status;
        if (status === "no-data") expect(NO_DATA[game]).toContain(event);
        else if (NO_DATA[game]?.includes(event)) expect(status).toBe("no-data");
      }
    }
  });

  test("every supported or no-data cell has a fixture that fires each variant its handler emits", () => {
    const missing: string[] = [];
    for (const game of KNOWN_GAME_IDS) {
      for (const event of CALLOUT_AREAS.session) {
        const handler = frameHandler(game, event);
        if (handler === undefined) continue;
        for (const variant of handler.emits) if (!firedCells.has(`${game}/${event}/${variant}`)) missing.push(`${game}/${event}/${variant}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test("every supported or no-data cell has a fixture where it stays silent past its arming frame for each variant its handler emits", () => {
    const missing: string[] = [];
    for (const game of KNOWN_GAME_IDS) {
      for (const event of CALLOUT_AREAS.session) {
        const handler = frameHandler(game, event);
        if (handler === undefined) continue;
        for (const variant of handler.emits) if (!silentCells.has(`${game}/${event}/${variant}`)) missing.push(`${game}/${event}/${variant}`);
      }
    }
    expect(missing).toEqual([]);
  });

  const readProblems = (game: GameId, event: (typeof CALLOUT_AREAS.session)[number]): string[] => {
    const handler = frameHandler(game, event);
    if (handler === undefined) return [];
    const reads = readsByHandler.get(handler) ?? new Set<string>();
    const unread = [...handler.requires, ...handler.optional].filter((id) => !reads.has(id)).map((id) => `${game}/${event}: ${id} never read`);
    const readReadiness = handler.readiness.filter((id) => reads.has(id)).map((id) => `${game}/${event}: readiness ${id} read`);
    return [...unread, ...readReadiness];
  };

  test("every handler reads each requires and optional id and never a readiness id", () => {
    const problems = KNOWN_GAME_IDS.flatMap((game) => CALLOUT_AREAS.session.flatMap((event) => readProblems(game, event)));
    expect([...new Set(problems)]).toEqual([]);
  });

  test("an emitted draft reaches the voice engine as a callout exactly when its variant is spoken", () => {
    const wrong: string[] = [];
    for (const sample of samples.values()) {
      const family = CALLOUTS[sample.event].family;
      const messages: unknown[] = [];
      const engine = new LiveEngineerVoiceEngine({ emit: (message) => messages.push(message) });
      const sessionId = String(sample.source.sessionId ?? "");
      const batch = (sequence: number, sessionTimeMs: number, events: RaceEventBatchV1["events"]): RaceEventBatchV1 => ({
        streamId: sample.source.streamId, sessionId, timelineEpoch: 1, sourceSequence: sequence, sessionTimeMs,
        context: { simulator: sample.game, sessionActive: true, formation: false, caution: false, pit: false, spectating: false },
        events, semanticFrame: { ...sample.source, sequence, observedAt: { domain: "wall-clock", milliseconds: sessionTimeMs } } as LiveResolvedSemanticFrame,
      });
      engine.consume(batch(1, sample.sessionTimeMs - 1000, []));
      engine.consume(batch(2, sample.sessionTimeMs, [{
        ...sample.draft, family, eventId: `${sample.game}/1/2/${family}/${sample.draft.eventKey}/0`, sessionId, timelineEpoch: 1,
        sourceSequence: 2, sessionTimeMs: sample.sessionTimeMs, source: RACE_ENGINEER_EVENT_SOURCES[family]![0]!,
      }]));
      engine.consume(batch(3, sample.sessionTimeMs + 5_000, []));
      engine.consume(batch(4, sample.sessionTimeMs + 15_000, []));
      const { position, previous } = sample.draft.payload;
      const gain = typeof position === "number" && typeof previous === "number" && position < previous;
      const spoken = !RENDERER_SILENT_VARIANTS.has(sample.draft.eventKey) && (sample.draft.eventKey !== "position-changed" || gain);
      if ((messages.length > 0) !== spoken) wrong.push(`${sample.game}/${sample.event}/${sample.draft.eventKey}`);
    }
    expect(wrong).toEqual([]);
  });
});
