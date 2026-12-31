import { describe, expect, test } from "bun:test";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import type { LiveGapTrendData, LiveGapTrendNeighbour, LiveTrackIncident, LiveTrafficHazard } from "@raceiq/shared/telemetry/live/gap-trend";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import { RaceEventFrame } from "../../../src/race-events/frame";
import { GapTrendTracker } from "@raceiq/live-engineer-core/gap-trend";
import { createPreviousValueState, type PreviousValueState } from "@raceiq/live-engineer-core/race-events/common";
import type { RaceEventContextV1, RaceEventDraftV1, RaceEventDetectFunction, RaceEventInputV1, RaceEventResultV1 } from "@raceiq/live-engineer-core/race-events/contracts";
import { familyTrigger } from "../../../src/race-events/dispatch";
const noEvents: RaceEventDetectFunction<PreviousValueState> = () => null;
const triggerDriverSwaps = familyTrigger("DriverSwaps");
const triggerFrozenOrderMonitor = noEvents;
const triggerMulticlassWarnings = familyTrigger("MulticlassWarnings");
const triggerOpponents = familyTrigger("Opponents");
const triggerRatings = noEvents;
const triggerSpotter = familyTrigger("Spotter");
const triggerTimings = familyTrigger("Timings");
const triggerWatchedOpponents = noEvents;

type Values = Record<string, unknown>;
type Draft = RaceEventDraftV1;
type FrameOptions = { stale?: readonly string[]; unavailable?: readonly string[] };

const resolvedValue = (semanticId: string, value: unknown, state: string, freshness: string): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state, confidence: 1, freshness,
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as ResolvedValue<unknown>["provenance"], schemaVersion: "test", limitations: [],
} as ResolvedValue<unknown>);

const frameOf = (values: Values, options: FrameOptions = {}): RaceEventInputV1["frame"] => {
  const stale = new Set(options.stale ?? []);
  const unavailable = new Set(options.unavailable ?? []);
  const ids = Object.keys(values).filter(id => values[id] !== undefined);
  const source: LiveResolvedSemanticFrame = {
    simulator: "acc", sessionId: 1, streamId: "opponents-fixtures", sequence: 0,
    observedAt: { domain: "wall-clock", milliseconds: 0 },
    ids,
    values: ids.map(id => resolvedValue(id, values[id], unavailable.has(id) ? "unavailable" : "ok", stale.has(id) ? "stale" : "fresh")),
  } as LiveResolvedSemanticFrame;
  return new RaceEventFrame(source);
};

const contextOf = (simulator: GameId, over: Partial<RaceEventContextV1> = {}): RaceEventContextV1 =>
  ({ simulator, sessionActive: true, formation: false, caution: false, pit: false, spectating: false, ...over });

const patch = (base: Values, over: Values): Values => {
  const merged: Values = { ...base, ...over };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return merged;
};

const asList = (result: RaceEventResultV1): readonly Draft[] =>
  result === null ? [] : "eventKey" in result ? [result] : result;

const GAP_GAMES: readonly GameId[] = ["acc", "ac-evo", "f1-2025", "iracing", "lmu"];
const NO_GAP_GAMES = KNOWN_GAME_IDS.filter(game => !GAP_GAMES.includes(game));
const TRAFFIC_GAMES: readonly GameId[] = ["ac-evo", "lmu"];
const NO_TRAFFIC_GAMES = KNOWN_GAME_IDS.filter(game => !TRAFFIC_GAMES.includes(game));

const RACE_BASE: Values = {
  "session.session-type": "race",
  "session.session-state": 5,
  "race.pit-status": "out",
  "race.on-pit-road": false,
  "race.flag-status": "green",
  "race.safety-car-status": 0,
  "session.session-flags": 0x4,
  "motion.speed": 50,
  "timing.lap-fraction": 0,
};
const raceValues = (game: GameId, over: Values = {}): Values =>
  patch({ ...RACE_BASE, "session.session-state": game === "iracing" ? 4 : 5 }, over);

const GAP_EVIDENCE: Record<string, readonly string[]> = {
  acc: ["timing.gap-ahead-ms", "timing.gap-behind-ms"],
  "ac-evo": ["timing.gap-ahead-ms", "timing.gap-behind-ms"],
  iracing: ["timing.competitor.relative-gap"],
  "f1-2025": ["timing.competitor.gap-to-ahead"],
  lmu: ["timing.gap.car-ahead", "timing.gap.car-behind"],
};
const anonymousNeighbourGames: readonly GameId[] = ["ac-evo", "lmu"];
const carIdFor = (game: GameId): string | null => anonymousNeighbourGames.includes(game) ? null : "6";

const neighbour = (carId: string | null, gapS: number, closingSPerLap: number | null, closingSPerS: number | null): LiveGapTrendNeighbour =>
  ({ carId, gapS, direction: closingSPerS === null && closingSPerLap === null ? null : "closing", closingSPerLap, closingSPerS, pace: null });
const trend = (parts: Partial<LiveGapTrendData> = {}): LiveGapTrendData =>
  ({ version: 1, state: "live", ahead: null, behind: null, carsAhead: [], trafficAhead: [], carsCloseAhead: 0, incidents: [], riskyCars: [], riskTracked: false, playerPace: null, fastestLap: null, ...parts });

type TimingStep = { game: GameId; values?: Values; context?: Partial<RaceEventContextV1>; gapTrend: LiveGapTrendData | null };
const timingAt = (state: PreviousValueState, ms: number, step: TimingStep): readonly Draft[] => {
  const input: RaceEventInputV1 = {
    frame: frameOf(raceValues(step.game, step.values ?? {})),
    context: { ...contextOf(step.game, step.context), gapTrend: step.gapTrend },
    sessionTimeMs: ms,
  };
  return asList(triggerTimings(input, state));
};

const gapDraft = (game: GameId, key: string, subject: string, payload: { index: number | null; gap: number; perLap: number | null; perS: number | null }): Draft => ({
  eventKey: key,
    subjectId: subject,
  payload: { competitorIndex: payload.index, gapSeconds: payload.gap, closingSPerLap: payload.perLap, closingSPerS: payload.perS, riskReason: null, riskLevel: null },
  evidenceSemanticIds: GAP_EVIDENCE[game] as Draft["evidenceSemanticIds"],
});
const aheadOnly = (game: GameId, gap: number, perLap: number | null, perS: number | null, carId: string | null = carIdFor(game)) =>
  trend({ ahead: neighbour(carId, gap, perLap, perS) });
const expectedAhead = (game: GameId, key: string, gap: number, perLap: number | null, perS: number | null): Draft =>
  gapDraft(game, key, `ahead:${carIdFor(game) ?? "unknown"}`, { index: carIdFor(game) === null ? null : Number(carIdFor(game)), gap, perLap, perS });

describe("gap trend callouts: closing and growing", () => {
  for (const game of GAP_GAMES) {
    test(`${game} gap-ahead-closing: fires when the car ahead is within 5 s and closing at 0.02 s/s or more`, () => {
      const out = timingAt(createPreviousValueState(), 1_000, { game, gapTrend: aheadOnly(game, 2, 0.5, 0.15) });
      expect(out).toEqual([expectedAhead(game, "gap-ahead-closing", 2, 0.5, 0.15)]);
    });

    test(`${game} gap-behind-growing: fires when the car behind is within 5 s and drops back at 0.3 s per lap or more`, () => {
      const id = carIdFor(game);
      const out = timingAt(createPreviousValueState(), 1_000, { game, gapTrend: trend({ behind: neighbour(id, 3.5, -0.4, null) }) });
      expect(out).toEqual([gapDraft(game, "gap-behind-growing", `behind:${id ?? "unknown"}`, { index: id === null ? null : Number(id), gap: 3.5, perLap: -0.4, perS: null })]);
    });

    test(`${game} gap trend: silent just under 0.02 s/s, under 0.3 s per lap, with a flat gap, or with no trend data`, () => {
      const run = (gapTrend: LiveGapTrendData | null) => timingAt(createPreviousValueState(), 1_000, { game, gapTrend });
      expect(run(aheadOnly(game, 2, null, 0.0199))).toEqual([]);
      expect(run(aheadOnly(game, 2, 0.29, null))).toEqual([]);
      expect(run(aheadOnly(game, 2, -0.29, null))).toEqual([]);
      expect(run(aheadOnly(game, 2, null, -0.0199))).toEqual([]);
      expect(run(aheadOnly(game, 2, null, null))).toEqual([]);
      expect(run(null)).toEqual([]);
      expect(run(trend({ state: "waiting" }))).toEqual([]);
    });
  }

  test("closing thresholds: exactly 0.02 s/s, 0.3 s/lap and a 600 s ahead gap fire; 600.01 s does not (acc)", () => {
    const run = (gap: number, perLap: number | null, perS: number | null) => timingAt(createPreviousValueState(), 1_000, { game: "acc", gapTrend: aheadOnly("acc", gap, perLap, perS) }).map(event => event.eventKey);
    expect(run(2, null, 0.02)).toEqual(["gap-ahead-closing"]);
    expect(run(2, null, -0.02)).toEqual(["gap-ahead-growing"]);
    expect(run(2, 0.3, null)).toEqual(["gap-ahead-closing"]);
    expect(run(2, -0.3, null)).toEqual(["gap-ahead-growing"]);
    expect(run(600, null, 0.15)).toEqual(["gap-ahead-closing"]);
    expect(run(600.01, null, 0.15)).toEqual([]);
  });

  test("gap behind fires through 5 s and stays silent above 5 s (acc)", () => {
    const run = (gap: number) => timingAt(createPreviousValueState(), 1_000, {
      game: "acc",
      gapTrend: trend({ behind: neighbour("9", gap, -0.5, -0.15) }),
    }).map(event => event.eventKey);
    expect(run(5)).toEqual(["gap-behind-growing"]);
    expect(run(5.01)).toEqual([]);
  });

  test("closing rate per second wins over the per-lap rate; a sub-threshold rate stays silent", () => {
    const run = (perLap: number | null, perS: number | null) => timingAt(createPreviousValueState(), 1_000, { game: "acc", gapTrend: aheadOnly("acc", 2, perLap, perS) }).map(event => event.eventKey);
    expect(run(-0.5, 0.15)).toEqual(["gap-ahead-closing"]);
    expect(run(0.5, -0.15)).toEqual(["gap-ahead-growing"]);
    expect(run(0.5, 0.0199)).toEqual([]);
    expect(run(-0.5, -0.0199)).toEqual([]);
    expect(run(0.5, 0.05)).toEqual(["gap-ahead-closing"]);
    expect(run(-0.5, -0.05)).toEqual(["gap-ahead-growing"]);
    expect(run(0.5, null)).toEqual(["gap-ahead-closing"]);
    expect(run(-0.5, null)).toEqual(["gap-ahead-growing"]);
  });

  test("both sides announce in one call, ahead first (iracing)", () => {
    const out = timingAt(createPreviousValueState(), 1_000, {
      game: "iracing",
      gapTrend: trend({ ahead: neighbour("6", 2, 0.5, 0.15), behind: neighbour("9", 1.5, -0.5, -0.15) }),
    });
    expect(out.map(event => event.eventKey)).toEqual(["gap-ahead-closing", "gap-behind-growing"]);
    expect(out.map(event => event.subjectId)).toEqual(["ahead:6", "behind:9"]);
  });

  test("acc gap-ahead: announces once, repeats as still-closing after 45 s, not at 44.999 s", () => {
    const state = createPreviousValueState();
    const step = (ms: number, gap: number) => timingAt(state, ms, { game: "acc", gapTrend: aheadOnly("acc", gap, 0.5, 0.15) }).map(event => event.eventKey);
    expect(step(1_000, 2)).toEqual(["gap-ahead-closing"]);
    expect(step(20_000, 1.7)).toEqual([]);
    expect(step(45_999, 1.7)).toEqual([]);
    expect(step(46_000, 1.7)).toEqual(["gap-ahead-still-closing"]);
    expect(step(60_000, 1.7)).toEqual([]);
    expect(step(91_000, 1.4)).toEqual(["gap-ahead-still-closing"]);
  });

  test("acc gap-ahead: reverses to growing only after 15 s, then back to closing after another 15 s", () => {
    const state = createPreviousValueState();
    const closing = (ms: number) => timingAt(state, ms, { game: "acc", gapTrend: aheadOnly("acc", 2, 0.5, 0.15) }).map(event => event.eventKey);
    const growing = (ms: number) => timingAt(state, ms, { game: "acc", gapTrend: aheadOnly("acc", 2, -0.5, -0.15) }).map(event => event.eventKey);
    expect(closing(1_000)).toEqual(["gap-ahead-closing"]);
    expect(growing(15_999)).toEqual([]);
    expect(growing(16_000)).toEqual(["gap-ahead-reversed-growing"]);
    expect(closing(30_999)).toEqual([]);
    expect(closing(31_000)).toEqual(["gap-ahead-reversed-closing"]);
  });

  test("acc gap-ahead: a different car ahead is announced fresh at once, as a first call", () => {
    const state = createPreviousValueState();
    expect(timingAt(state, 1_000, { game: "acc", gapTrend: aheadOnly("acc", 2, 0.5, 0.15, "6") }).map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
    const swapped = timingAt(state, 2_000, { game: "acc", gapTrend: aheadOnly("acc", 2, 0.5, 0.15, "8") });
    expect(swapped.map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
    expect(swapped[0]!.subjectId).toBe("ahead:8");
  });

  test("acc gap-ahead: stays quiet when the car leaves the 5 s window or the trend vanishes, and re-arms after 60 s away", () => {
    const state = createPreviousValueState();
    expect(timingAt(state, 1_000, { game: "acc", gapTrend: aheadOnly("acc", 2, 0.5, 0.15) })).toHaveLength(1);
    expect(timingAt(state, 2_000, { game: "acc", gapTrend: aheadOnly("acc", 6, 0.5, 0.15) })).toEqual([]);
    expect(timingAt(state, 3_000, { game: "acc", gapTrend: aheadOnly("acc", 2, 0.5, 0.15) })).toEqual([]);
    expect(timingAt(state, 4_000, { game: "acc", gapTrend: trend() })).toEqual([]);
    expect(timingAt(state, 5_000, { game: "acc", gapTrend: aheadOnly("acc", 2, 0.5, 0.15) })).toEqual([]);
    expect(timingAt(state, 65_000, { game: "acc", gapTrend: aheadOnly("acc", 2, 0.5, 0.15) }).map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
  });

  test("acc gap-ahead: a closed gate keeps announcements; a clock that runs backwards forgets them", () => {
    const state = createPreviousValueState();
    const open = (ms: number) => timingAt(state, ms, { game: "acc", gapTrend: aheadOnly("acc", 2, 0.5, 0.15) }).map(event => event.eventKey);
    expect(open(10_000)).toEqual(["gap-ahead-closing"]);
    expect(timingAt(state, 11_000, { game: "acc", values: { "session.session-state": 3 }, gapTrend: aheadOnly("acc", 2, 0.5, 0.15) })).toEqual([]);
    expect(open(12_000)).toEqual([]);
    expect(open(5_000)).toEqual(["gap-ahead-closing"]);
  });

  test("a non-finite session time never announces (acc)", () => {
    expect(timingAt(createPreviousValueState(), Number.NaN, { game: "acc", gapTrend: aheadOnly("acc", 2, 0.5, 0.15) })).toEqual([]);
  });

  test("lmu gap-ahead: no car identity, so the event carries competitorIndex null and subject ahead:unknown", () => {
    const out = timingAt(createPreviousValueState(), 1_000, { game: "lmu", gapTrend: aheadOnly("lmu", 1.25, null, 0.15, null) });
    expect(out).toEqual([gapDraft("lmu", "gap-ahead-closing", "ahead:unknown", { index: null, gap: 1.25, perLap: null, perS: 0.15 })]);
  });

  test("lmu gap-ahead: per-lap closing is null without a reference lap, so only 0.02 s/s counts", () => {
    expect(timingAt(createPreviousValueState(), 1_000, { game: "lmu", gapTrend: aheadOnly("lmu", 1.25, null, 0.0199, null) })).toEqual([]);
    expect(timingAt(createPreviousValueState(), 1_000, { game: "lmu", gapTrend: aheadOnly("lmu", 1.25, null, 0.02, null) }).map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
  });

  for (const game of NO_GAP_GAMES) {
    test(`${game} gap trend: silent even with a closing neighbour and every gate value present (no gap gate for this game)`, () => {
      const out = timingAt(createPreviousValueState(), 1_000, { game, gapTrend: trend({ ahead: neighbour("6", 2, 0.5, 0.15), behind: neighbour("7", 2, -0.5, -0.15), carsAhead: [{ carId: "6", gapS: 1 }, { carId: "5", gapS: 1.5 }] }) });
      expect(out).toEqual([]);
    });
  }
});

describe("gap trend gates per game", () => {
  type Closer = { name: string; values?: Values; context?: Partial<RaceEventContextV1> };
  const COMMON_CLOSERS: Closer[] = [
    { name: "the player is spectating", context: { spectating: true } },
  ];
  const NON_AC_EVO_CLOSERS: Closer[] = [
    { name: "the session is not a race", values: { "session.session-type": "qualifying" } },
    { name: "session type is unknown", values: { "session.session-type": undefined } },
  ];
  const CLOSERS: Record<string, Closer[]> = {
    acc: [
      { name: "session state is not 5", values: { "session.session-state": 4 } },
      { name: "pit status is in_pit", values: { "race.pit-status": "in_pit" } },
      { name: "pit status is missing", values: { "race.pit-status": undefined } },
      { name: "caution is active", context: { caution: true } },
    ],
    "ac-evo": [
      { name: "flag status is missing", values: { "race.flag-status": undefined } },
      { name: "pit status is in_pit", values: { "race.pit-status": "in_pit" } },
      { name: "caution is active", context: { caution: true } },
    ],
    "f1-2025": [
      { name: "safety car status is 1", values: { "race.safety-car-status": 1 } },
      { name: "safety car status is missing", values: { "race.safety-car-status": undefined } },
      { name: "flag status is missing", values: { "race.flag-status": undefined } },
      { name: "pit status is missing", values: { "race.pit-status": undefined } },
      { name: "the player is in the pits", context: { pit: true } },
      { name: "caution is active", context: { caution: true } },
    ],
    iracing: [
      { name: "session state is not 4", values: { "session.session-state": 5 } },
      { name: "a red flag bit (0x10) is set", values: { "session.session-flags": 0x4 | 0x10 } },
      { name: "a caution bit (0x4000) is set", values: { "session.session-flags": 0x4 | 0x4000 } },
      { name: "session flags are missing", values: { "session.session-flags": undefined } },
      { name: "on pit road", values: { "race.on-pit-road": true } },
    ],
    lmu: [
      { name: "on pit road", values: { "race.on-pit-road": true } },
      { name: "pit road state is missing", values: { "race.on-pit-road": undefined } },
      { name: "caution is active", context: { caution: true } },
    ],
  };
  for (const game of GAP_GAMES) {
    for (const closer of [...COMMON_CLOSERS, ...(game === "ac-evo" ? [] : NON_AC_EVO_CLOSERS), ...CLOSERS[game]!]) {
      test(`${game} gap-ahead-closing: silent when ${closer.name}`, () => {
        const out = timingAt(createPreviousValueState(), 1_000, { game, values: closer.values, context: closer.context, gapTrend: aheadOnly(game, 2, 0.5, 0.15) });
        expect(out).toEqual([]);
      });
    }
  }

  test("ac-evo gap-ahead-closing fires outside a race session", () => {
    const out = timingAt(createPreviousValueState(), 1_000, { game: "ac-evo", values: { "session.session-type": "practice" }, gapTrend: aheadOnly("ac-evo", 2, 0.5, 0.15) });
    expect(out.map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
  });

  test("iracing gap-ahead-closing: still fires under context.caution because its gate reads session flags, not the caution context", () => {
    const out = timingAt(createPreviousValueState(), 1_000, { game: "iracing", context: { caution: true }, gapTrend: aheadOnly("iracing", 2, 0.5, 0.15) });
    expect(out.map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
  });

  test("iracing gap-ahead-closing: a clear flags word of just 0x4 fires, extra harmless bits (0x1) still fire", () => {
    expect(timingAt(createPreviousValueState(), 1_000, { game: "iracing", values: { "session.session-flags": 0x4 | 0x1 }, gapTrend: aheadOnly("iracing", 2, 0.5, 0.15) })).toHaveLength(1);
  });

  test("f1-2025 gap-ahead-closing: pit status 'in_pit' in frame alone does not close the gate, only context.pit does", () => {
    const out = timingAt(createPreviousValueState(), 1_000, { game: "f1-2025", values: { "race.pit-status": "in_pit" }, gapTrend: aheadOnly("f1-2025", 2, 0.5, 0.15) });
    expect(out.map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
  });

  test("lmu gap-ahead-closing: does not need session state or flag status values", () => {
    const out = timingAt(createPreviousValueState(), 1_000, {
      game: "lmu",
      values: { "session.session-state": undefined, "race.flag-status": undefined, "race.pit-status": undefined, "race.safety-car-status": undefined },
      gapTrend: aheadOnly("lmu", 2, 0.5, 0.15, null),
    });
    expect(out.map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
  });
});

describe("battle-ahead callout", () => {
  const cars = (...gaps: number[]) => gaps.map((gapS, index) => ({ carId: String(index + 4), gapS }));
  const battleDraft = (game: GameId, carCount: number, gap: number): Draft => ({
    eventKey: "battle-ahead",
        subjectId: "battle-ahead",
    payload: { carCount, gapSeconds: gap },
    evidenceSemanticIds: GAP_EVIDENCE[game] as Draft["evidenceSemanticIds"],
  });
  const nextCarGapDraft = (game: GameId, gap: number): Draft => ({ ...battleDraft(game, 2, gap), payload: { distant: true, gapSeconds: gap } });
  const battleAt = (state: PreviousValueState, ms: number, game: GameId, carsAhead: LiveGapTrendData["carsAhead"], values?: Values) =>
    timingAt(state, ms, { game, values, gapTrend: trend({ carsAhead }) });

  for (const game of GAP_GAMES) {
    test(`${game} battle-ahead: fires after two cars within 10 s stay within 1 s of each other for 5 s`, () => {
      const state = createPreviousValueState();
      expect(battleAt(state, 1_000, game, cars(8, 8.8))).toEqual([]);
      expect(battleAt(state, 5_999, game, cars(8, 8.8))).toEqual([]);
      expect(battleAt(state, 6_000, game, cars(8, 8.8))).toEqual([battleDraft(game, 2, 8)]);
    });

    test(`${game} battle-ahead: silent when the first car is only 2.99 s ahead or the pair is 1.01 s apart`, () => {
      const wide = createPreviousValueState();
      battleAt(wide, 1_000, game, cars(2.99, 3.5));
      expect(battleAt(wide, 10_000, game, cars(2.99, 3.5))).toEqual([]);
      const spread = createPreviousValueState();
      battleAt(spread, 1_000, game, cars(12, 13.01));
      expect(battleAt(spread, 10_000, game, cars(12, 13.01))).toEqual([]);
    });
  }

  for (const game of NO_GAP_GAMES) {
    test(`${game} battle-ahead: silent after 10 s of a close pair (no gap gate for this game)`, () => {
      const state = createPreviousValueState();
      battleAt(state, 1_000, game, cars(12, 12.5));
      expect(battleAt(state, 11_000, game, cars(12, 12.5))).toEqual([]);
    });
  }

  test("battle-ahead boundaries: nearest gap of 3 s to 10 s and spread of exactly 1 s still count (acc)", () => {
    for (const gap of [3, 10]) {
      const state = createPreviousValueState();
      battleAt(state, 1_000, "acc", cars(gap, gap + 1));
      expect(battleAt(state, 6_000, "acc", cars(gap, gap + 1))).toEqual([battleDraft("acc", 2, gap)]);
    }
  });

  test("battle-ahead gives the gap to the next car when the fight is more than 10 s ahead (acc)", () => {
    const state = createPreviousValueState();
    battleAt(state, 1_000, "acc", cars(10.01, 10.5, 11));
    expect(battleAt(state, 6_000, "acc", cars(10.01, 10.5, 11))).toEqual([nextCarGapDraft("acc", 10.01)]);
  });

  test("battle-ahead calls the fight once it comes within 10 s after a next-car gap call, 90 s apart (acc)", () => {
    const state = createPreviousValueState();
    battleAt(state, 0, "acc", cars(12, 12.5));
    expect(battleAt(state, 5_000, "acc", cars(12, 12.5))).toEqual([nextCarGapDraft("acc", 12)]);
    expect(battleAt(state, 94_999, "acc", cars(9, 9.5))).toEqual([]);
    expect(battleAt(state, 95_000, "acc", cars(9, 9.5))).toEqual([battleDraft("acc", 2, 9)]);
    expect(battleAt(state, 200_000, "acc", cars(12, 12.5))).toEqual([]);
    expect(battleAt(state, 300_000, "acc", cars(9, 9.5))).toEqual([]);
  });

  test("battle-ahead counts a third car only if it is within 1 s of the second (acc)", () => {
    const three = createPreviousValueState();
    battleAt(three, 1_000, "acc", cars(8, 8.5, 9.5));
    expect(battleAt(three, 6_000, "acc", cars(8, 8.5, 9.5))).toEqual([battleDraft("acc", 3, 8)]);
    const two = createPreviousValueState();
    battleAt(two, 1_000, "acc", cars(8, 8.5, 9.51));
    expect(battleAt(two, 6_000, "acc", cars(8, 8.5, 9.51))).toEqual([battleDraft("acc", 2, 8)]);
  });

  test("battle-ahead sustain timer restarts when the pair breaks up for even one sample (acc)", () => {
    const state = createPreviousValueState();
    battleAt(state, 1_000, "acc", cars(12, 12.5));
    battleAt(state, 4_000, "acc", cars(12));
    battleAt(state, 5_000, "acc", cars(12, 12.5));
    expect(battleAt(state, 9_999, "acc", cars(12, 12.5))).toEqual([]);
    expect(battleAt(state, 10_000, "acc", cars(12, 12.5))).toHaveLength(1);
  });

  test("battle-ahead: one call while the same fight continues, even 200 s later (acc)", () => {
    const state = createPreviousValueState();
    battleAt(state, 1_000, "acc", cars(12, 12.5));
    expect(battleAt(state, 6_000, "acc", cars(12, 12.5))).toHaveLength(1);
    expect(battleAt(state, 100_000, "acc", cars(12, 12.5))).toEqual([]);
    expect(battleAt(state, 206_000, "acc", cars(12, 12.5))).toEqual([]);
  });

  test("battle-ahead re-arms after the pair has been 1.5 s apart for 20 s, but not before 90 s since the last call (acc)", () => {
    const state = createPreviousValueState();
    battleAt(state, 0, "acc", cars(12, 12.5));
    expect(battleAt(state, 5_000, "acc", cars(12, 12.5))).toHaveLength(1);
    battleAt(state, 6_000, "acc", cars(12));
    battleAt(state, 26_000, "acc", cars(12));
    battleAt(state, 30_000, "acc", cars(12, 12.5));
    expect(battleAt(state, 40_000, "acc", cars(12, 12.5))).toEqual([]);
    expect(battleAt(state, 94_999, "acc", cars(12, 12.5))).toEqual([]);
    expect(battleAt(state, 95_000, "acc", cars(12, 12.5))).toEqual([nextCarGapDraft("acc", 12)]);
  });

  test("battle-ahead does not re-arm when the break-up lasts 19.999 s or is interrupted by a close pair, even after 90 s (acc)", () => {
    const state = createPreviousValueState();
    battleAt(state, 0, "acc", cars(12, 12.5));
    expect(battleAt(state, 5_000, "acc", cars(12, 12.5))).toHaveLength(1);
    battleAt(state, 6_000, "acc", cars(12));
    battleAt(state, 25_999, "acc", cars(12));
    battleAt(state, 26_000, "acc", cars(12, 12.5));
    expect(battleAt(state, 120_000, "acc", cars(12, 12.5))).toEqual([]);
  });

  test("battle-ahead does not re-arm when the pair is only 1.5 s apart (not wider than 1.5 s) (acc)", () => {
    const state = createPreviousValueState();
    battleAt(state, 0, "acc", cars(12, 12.5));
    expect(battleAt(state, 5_000, "acc", cars(12, 12.5))).toHaveLength(1);
    battleAt(state, 6_000, "acc", cars(12, 13.5));
    battleAt(state, 100_000, "acc", cars(12, 13.5));
    battleAt(state, 101_000, "acc", cars(12, 12.5));
    expect(battleAt(state, 110_000, "acc", cars(12, 12.5))).toEqual([]);
  });

  test("battle-ahead: needs two cars; a single car ahead (lmu native gap) never fires", () => {
    const state = createPreviousValueState();
    battleAt(state, 0, "lmu", [{ carId: null, gapS: 1 }]);
    expect(battleAt(state, 60_000, "lmu", [{ carId: null, gapS: 1 }])).toEqual([]);
  });

  test("battle-ahead is gated like the gap callouts: pit road closes it (iracing)", () => {
    const state = createPreviousValueState();
    battleAt(state, 0, "iracing", cars(12, 12.5));
    expect(battleAt(state, 10_000, "iracing", cars(12, 12.5), { "race.on-pit-road": true })).toEqual([]);
  });
});

describe("real gap tracker feeding the gap callouts", () => {
  const resolved = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
    semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
    confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
    provenance: {} as never, schemaVersion: "test", limitations: [],
  });
  const trackerFrame = (simulator: GameId, sequence: number, entries: Values): LiveResolvedSemanticFrame => {
    const ids = Object.keys(entries);
    return { simulator, sessionId: 1, streamId: `${simulator}-tracker`, sequence, observedAt: { domain: "wall-clock", milliseconds: sequence }, ids, values: ids.map(id => resolved(id, entries[id])) } as LiveResolvedSemanticFrame;
  };
  const playerState: Values = { "race.pit-status": "out", "race.on-pit-road": false, "timing.last-lap": 90 };

  test("lmu native gap shrinking 0.2 s per second for 12 s: tracker reports a closing neighbour without a car id and the engineer calls it", () => {
    const tracker = new GapTrendTracker();
    let latest: LiveGapTrendData | null = null;
    for (let second = 0; second <= 12; second++) latest = tracker.feed(trackerFrame("lmu", second, { ...playerState, "timing.gap.car-ahead": 4 - second * 0.2, "timing.gap.car-behind": 4 }), second * 1_000);
    expect(latest!.ahead!.carId).toBeNull();
    expect(latest!.carsAhead).toEqual([{ carId: null, gapS: 4 - 12 * 0.2 }]);
    const out = timingAt(createPreviousValueState(), 12_000, { game: "lmu", gapTrend: latest });
    expect(out.map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
    expect(out[0]!.subjectId).toBe("ahead:unknown");
    expect(out[0]!.payload.competitorIndex).toBeNull();
    expect(out[0]!.payload.gapSeconds).toBe(4 - 12 * 0.2);
    expect(out[0]!.payload.closingSPerS as number).toBeGreaterThan(0.09);
  });

  test("lmu: tracker has no data (so no callouts) when no native gap ids are present", () => {
    const tracker = new GapTrendTracker();
    expect(tracker.feed(trackerFrame("lmu", 0, playerState), 0)).toBeNull();
  });

  test("acc neighbour-ms gaps growing 0.2 s per second for 12 s: the engineer calls gap-behind-growing", () => {
    const tracker = new GapTrendTracker();
    let latest: LiveGapTrendData | null = null;
    for (let second = 0; second <= 12; second++) latest = tracker.feed(trackerFrame("acc", second, { ...playerState, "timing.gap-ahead-ms": 9_000, "timing.gap-behind-ms": 2_000 + second * 200 }), second * 1_000);
    const out = timingAt(createPreviousValueState(), 12_000, { game: "acc", gapTrend: latest });
    expect(out.map(event => event.eventKey)).toEqual(["gap-behind-growing"]);
  });

  test("ams2 with neighbour gap ids: tracker still reports gaps by id, but the engineer stays silent for ams2", () => {
    const tracker = new GapTrendTracker();
    let latest: LiveGapTrendData | null = null;
    for (let second = 0; second <= 12; second++) latest = tracker.feed(trackerFrame("ams2", second, { ...playerState, "timing.gap-ahead-ms": 3_000 - second * 100, "timing.gap-behind-ms": 9_000 }), second * 1_000);
    expect(latest).not.toBeNull();
    expect(timingAt(createPreviousValueState(), 12_000, { game: "ams2", gapTrend: latest })).toEqual([]);
  });
});

const timingCallAt = (state: PreviousValueState, ms: number, game: GameId, gapTrend: LiveGapTrendData | null, prefix: string, values?: Values, context?: Partial<RaceEventContextV1>): Draft | null =>
  timingAt(state, ms, { game, values, context, gapTrend }).find(event => event.eventKey.startsWith(prefix)) ?? null;
const hazardState = createPreviousValueState;
const incidentState = createPreviousValueState;

const hazard = (carId: string | null, distanceM: number, kind: LiveTrafficHazard["kind"]): LiveTrafficHazard => ({ carId, distanceM, speedMps: kind === "stopped" ? 0 : 10, kind, side: null, blocking: null, coverage: null, clearSide: null });
const HAZARD_EVIDENCE: Draft["evidenceSemanticIds"] = ["motion.speed", "motion.competitor.position-x", "motion.competitor.position-z"];

type TrafficClosers = { name: string; values?: Values; context?: Partial<RaceEventContextV1> };
const TRAFFIC_CLOSERS: Record<string, TrafficClosers[]> = {
  "ac-evo": [{ name: "flag status is missing", values: { "race.flag-status": undefined } }, { name: "pit status is in_pit", values: { "race.pit-status": "in_pit" } }],
  lmu: [{ name: "on pit road", values: { "race.on-pit-road": true } }, { name: "pit road state is missing", values: { "race.on-pit-road": undefined } }],
};
const TRAFFIC_COMMON_CLOSERS: TrafficClosers[] = [
  { name: "the player is spectating", context: { spectating: true } },
  { name: "the player is in the pits", context: { pit: true } },
];

const hazardAt = (state: PreviousValueState, ms: number, game: GameId, trafficAhead: readonly LiveTrafficHazard[], values: Values = {}, context: Partial<RaceEventContextV1> = {}) =>
  timingCallAt(state, ms, game, trend({ trafficAhead }), "hazard-", values, context);

describe("hazard-ahead callout", () => {
  for (const game of TRAFFIC_GAMES) {
    test(`${game} hazard-stopped-ahead: fires for a stopped car within 8 seconds with the player above 20 m/s`, () => {
      expect(hazardAt(hazardState(), 1_000, game, [hazard("12", 400, "stopped")])).toEqual({
        eventKey: "hazard-stopped-ahead", subjectId: "hazard:12",
        payload: { carCount: 1, distanceM: 400 }, evidenceSemanticIds: HAZARD_EVIDENCE,
      });
    });

    test(`${game} hazard-slow-ahead: fires for a slow car within 8 seconds`, () => {
      expect(hazardAt(hazardState(), 1_000, game, [hazard("12", 300, "slow")])).toEqual({
        eventKey: "hazard-slow-ahead", subjectId: "hazard:12",
        payload: { carCount: 1, distanceM: 300 }, evidenceSemanticIds: HAZARD_EVIDENCE,
      });
    });

    for (const closer of [...TRAFFIC_COMMON_CLOSERS, ...TRAFFIC_CLOSERS[game]!]) {
      test(`${game} hazard-stopped-ahead: silent when ${closer.name}`, () => {
        expect(hazardAt(hazardState(), 1_000, game, [hazard("12", 100, "stopped")], closer.values, closer.context)).toBeNull();
      });
    }
  }

  for (const game of NO_TRAFFIC_GAMES) {
    test(`${game} hazard-stopped-ahead: silent with a stopped car 100 m ahead and every gate value present (no traffic gate for this game)`, () => {
      expect(hazardAt(hazardState(), 1_000, game, [hazard("12", 100, "stopped")])).toBeNull();
    });
  }

  test("hazard ranges: stopped car at 400.01 m and slow car at 320.01 m are silent (ac-evo)", () => {
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [hazard("12", 400.01, "stopped")])).toBeNull();
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [hazard("12", 320.01, "slow")])).toBeNull();
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [hazard("12", 350, "slow")])).toBeNull();
  });

  test("hazard player speed: fires at 20 m/s, silent at 19.99 m/s, silent with no speed (ac-evo)", () => {
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [hazard("12", 100, "stopped")], { "motion.speed": 20 })).not.toBeNull();
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [hazard("12", 100, "stopped")], { "motion.speed": 19.99 })).toBeNull();
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [hazard("12", 100, "stopped")], { "motion.speed": undefined })).toBeNull();
  });

  test("hazard needs a gap trend; no trend means silence (ac-evo)", () => {
    const out = timingCallAt(hazardState(), 1_000, "ac-evo", null, "hazard-");
    expect(out).toBeNull();
  });

  test("a stopped car hides slow cars: the call counts only stopped cars and names the nearest stopped one (ac-evo)", () => {
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [hazard("3", 120, "slow"), hazard("4", 200, "stopped"), hazard("5", 250, "stopped")])).toEqual({
      eventKey: "hazard-stopped-ahead", subjectId: "hazard:4",
      payload: { carCount: 2, distanceM: 200 }, evidenceSemanticIds: HAZARD_EVIDENCE,
    });
  });

  test("a hazard with no car id is called under subject hazard:unknown (ac-evo)", () => {
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [hazard(null, 100, "stopped")])!.subjectId).toBe("hazard:unknown");
  });

  test("ac-evo hazard-stopped-ahead: same car is called once per 30 s, again at exactly 30 s", () => {
    const state = hazardState();
    const cars = [hazard("12", 100, "stopped")];
    expect(hazardAt(state, 1_000, "ac-evo", cars)).not.toBeNull();
    expect(hazardAt(state, 10_000, "ac-evo", cars)).toBeNull();
    expect(hazardAt(state, 30_999, "ac-evo", cars)).toBeNull();
    expect(hazardAt(state, 31_000, "ac-evo", cars)).not.toBeNull();
  });

  test("ac-evo hazard: a new stopped car is called at once even inside another car's 30 s cooldown", () => {
    const state = hazardState();
    expect(hazardAt(state, 1_000, "ac-evo", [hazard("12", 100, "stopped")])).not.toBeNull();
    expect(hazardAt(state, 2_000, "ac-evo", [hazard("12", 100, "stopped"), hazard("13", 150, "stopped")])!.payload).toEqual({ carCount: 2, distanceM: 100 });
  });

  test("ac-evo hazard: a slow car that stops right after its call waits 5 s, unless it blocks the track; a stopped car easing to slow is not called again", () => {
    const state = hazardState();
    expect(hazardAt(state, 1_000, "ac-evo", [hazard("12", 100, "slow")])!.eventKey).toBe("hazard-slow-ahead");
    expect(hazardAt(state, 2_000, "ac-evo", [hazard("12", 100, "stopped")])).toBeNull();
    expect(hazardAt(state, 6_000, "ac-evo", [hazard("12", 100, "stopped")])!.eventKey).toBe("hazard-stopped-ahead");
    expect(hazardAt(state, 7_000, "ac-evo", [hazard("12", 100, "slow")])).toBeNull();
    const blocked = hazardState();
    hazardAt(blocked, 1_000, "ac-evo", [hazard("12", 100, "slow")]);
    expect(hazardAt(blocked, 2_000, "ac-evo", [{ ...hazard("12", 100, "stopped"), clearSide: "none" }])!.eventKey).toBe("hazard-stopped-ahead");
  });

  test("ac-evo hazard-slow-ahead: only one slow call per 30 s across different cars, and the silenced car is also held for 30 s", () => {
    const state = hazardState();
    expect(hazardAt(state, 1_000, "ac-evo", [hazard("12", 100, "slow")])).not.toBeNull();
    expect(hazardAt(state, 2_000, "ac-evo", [hazard("13", 100, "slow")])).toBeNull();
    expect(hazardAt(state, 31_000, "ac-evo", [hazard("13", 100, "slow")])).toBeNull();
    expect(hazardAt(state, 32_000, "ac-evo", [hazard("13", 100, "slow")])).not.toBeNull();
  });

  test("ac-evo hazard: a clock that runs backwards forgets earlier calls", () => {
    const state = hazardState();
    const cars = [hazard("12", 100, "stopped")];
    expect(hazardAt(state, 100_000, "ac-evo", cars)).not.toBeNull();
    expect(hazardAt(state, 100_001, "ac-evo", cars)).toBeNull();
    expect(hazardAt(state, 50_000, "ac-evo", cars)).not.toBeNull();
  });

  test("hazard: non-finite session time is silent (ac-evo)", () => {
    expect(hazardAt(hazardState(), Number.NaN, "ac-evo", [hazard("12", 100, "stopped")])).toBeNull();
  });
});

const crash = (id: string, startedAtMs: number, over: Partial<LiveTrackIncident> = {}): LiveTrackIncident =>
  ({ id, kind: "crash", carCount: 1, cornerLabel: "turn 10", afterCorner: false, lapFraction: 0.5, distanceM: 100, startedAtMs, onTrack: null, side: null, coverage: null, clearSide: null, ...over });
const pileup = (id: string, startedAtMs: number, over: Partial<LiveTrackIncident> = {}): LiveTrackIncident =>
  ({ id, kind: "pileup", carCount: 3, cornerLabel: "turn 10", afterCorner: false, lapFraction: 0.5, distanceM: 100, startedAtMs, onTrack: null, side: null, coverage: null, clearSide: null, ...over });
const INCIDENT_EVIDENCE = ["motion.competitor.position-x", "motion.competitor.position-z"];
const incidentDraft = (key: "incident-crash" | "incident-pileup", id: string, carCount: number, corner: string, afterCorner: boolean, ahead: boolean): Draft =>
  ({ eventKey: key, subjectId: `incident:${id}`, payload: { carCount, corner, afterCorner, ahead }, evidenceSemanticIds: INCIDENT_EVIDENCE as Draft["evidenceSemanticIds"] });

const incidentAt = (state: PreviousValueState, ms: number, game: GameId, incidents: readonly LiveTrackIncident[], values: Values = {}, context: Partial<RaceEventContextV1> = {}) =>
  timingCallAt(state, ms, game, trend({ incidents }), "incident-", values, context);

describe("incident callouts", () => {
  for (const game of TRAFFIC_GAMES) {
    test(`${game} incident-crash: fires for a lone crash once it has been stopped 3 s`, () => {
      expect(incidentAt(incidentState(), 4_000, game, [crash("c1", 1_000)])).toEqual(incidentDraft("incident-crash", "c1", 1, "turn 10", false, true));
    });

    test(`${game} incident-pileup: fires at once for a group of 3 stopped cars`, () => {
      expect(incidentAt(incidentState(), 1_000, game, [pileup("p1", 1_000)])).toEqual(game === "lmu" ? null : incidentDraft("incident-pileup", "p1", 3, "turn 10", false, true));
    });

    for (const closer of [...TRAFFIC_COMMON_CLOSERS, ...TRAFFIC_CLOSERS[game]!]) {
      test(`${game} incident-crash: silent when ${closer.name}`, () => {
        expect(incidentAt(incidentState(), 4_000, game, [crash("c1", 1_000)], closer.values, closer.context)).toBeNull();
      });
    }
  }

  for (const game of NO_TRAFFIC_GAMES) {
    test(`${game} incident-crash: silent for a settled crash and every gate value present (no traffic gate for this game)`, () => {
      expect(incidentAt(incidentState(), 4_000, game, [crash("c1", 1_000)])).toBeNull();
      expect(incidentAt(incidentState(), 1_000, game, [pileup("p1", 1_000)])).toBeNull();
    });
  }

  test("incident-crash waits a second, then stays callable while it is active (ac-evo)", () => {
    expect(incidentAt(incidentState(), 1_999, "ac-evo", [crash("c1", 1_000)])).toBeNull();
    expect(incidentAt(incidentState(), 2_000, "ac-evo", [crash("c1", 1_000)])).not.toBeNull();
    expect(incidentAt(incidentState(), 40_000, "ac-evo", [crash("c1", 1_000)])).not.toBeNull();
  });

  test("a crash is not called while the player is parked (ac-evo)", () => {
    expect(incidentAt(incidentState(), 4_000, "ac-evo", [crash("c1", 1_000)], { "motion.speed": 0 })).toBeNull();
    expect(incidentAt(incidentState(), 4_000, "ac-evo", [crash("c1", 1_000)], { "motion.speed": 30 })).not.toBeNull();
  });

  test("an incident that starts far ahead is called once, when the player gets within 500 m (ac-evo)", () => {
    const state = incidentState();
    expect(incidentAt(state, 4_000, "ac-evo", [crash("c1", 1_000, { distanceM: 2_000 })])).toBeNull();
    expect(incidentAt(state, 30_000, "ac-evo", [crash("c1", 1_000, { distanceM: 480 })])).not.toBeNull();
    expect(incidentAt(state, 39_000, "ac-evo", [crash("c1", 1_000, { distanceM: 100 })])).toBeNull();
  });

  test("incidents behind, beyond 500 m, or without a distance are not called (ac-evo)", () => {
    expect(incidentAt(incidentState(), 4_000, "ac-evo", [crash("behind", 1_000, { distanceM: -10 })])).toBeNull();
    expect(incidentAt(incidentState(), 4_000, "ac-evo", [crash("far", 1_000, { distanceM: 500.01 })])).toBeNull();
    expect(incidentAt(incidentState(), 4_000, "ac-evo", [crash("unknown", 1_000, { distanceM: null })])).toBeNull();
    expect(incidentAt(incidentState(), 4_000, "ac-evo", [crash("limit", 1_000, { distanceM: 500 })])).not.toBeNull();
  });

  test("incident payload carries afterCorner and car count from the incident (ac-evo)", () => {
    expect(incidentAt(incidentState(), 1_000, "ac-evo", [pileup("p1", 1_000, { carCount: 5, cornerLabel: "Eau Rouge", afterCorner: true, lapFraction: 0.1 })])).toEqual(
      incidentDraft("incident-pileup", "p1", 5, "Eau Rouge", true, true),
    );
  });

  test("ac-evo incident-crash: one call per crash; repeated frames of the same crash stay silent", () => {
    const state = incidentState();
    expect(incidentAt(state, 4_000, "ac-evo", [crash("c1", 1_000)])).not.toBeNull();
    expect(incidentAt(state, 5_000, "ac-evo", [crash("c1", 1_000)])).toBeNull();
    expect(incidentAt(state, 12_000, "ac-evo", [crash("c1", 1_000)])).toBeNull();
  });

  test("ac-evo incident calls keep 8 s apart; a second crash is called after the spacing", () => {
    const state = incidentState();
    expect(incidentAt(state, 4_000, "ac-evo", [crash("c1", 1_000)])).not.toBeNull();
    expect(incidentAt(state, 6_000, "ac-evo", [crash("c1", 1_000), crash("c2", 3_000)])).toBeNull();
    expect(incidentAt(state, 12_000, "ac-evo", [crash("c1", 1_000), crash("c2", 5_000)])).toEqual(incidentDraft("incident-crash", "c2", 1, "turn 10", false, true));
  });

  test("ac-evo incident: the incident nearest ahead of the player is called first", () => {
    const out = incidentAt(incidentState(), 4_000, "ac-evo", [crash("far", 1_000, { distanceM: 400 }), crash("near", 1_000, { distanceM: 100 })]);
    expect(out!.subjectId).toBe("incident:near");
  });

  test("ac-evo incident: at equal distance a pileup is called before a crash", () => {
    const out = incidentAt(incidentState(), 4_000, "ac-evo", [crash("c", 1_000, { distanceM: 100 }), pileup("p", 3_500, { distanceM: 100 })]);
    expect(out!.eventKey).toBe("incident-pileup");
  });

  test("ac-evo incident: a crash that grows into a pileup is called again as a pileup and counted as fresh news", () => {
    const state = incidentState();
    expect(incidentAt(state, 4_000, "ac-evo", [crash("g", 1_000)])!.eventKey).toBe("incident-crash");
    expect(incidentAt(state, 13_000, "ac-evo", [pileup("g", 1_000, { carCount: 2 })])).toEqual(incidentDraft("incident-pileup", "g", 2, "turn 10", false, true));
    expect(incidentAt(state, 22_000, "ac-evo", [pileup("g", 1_000, { carCount: 2 })])).toBeNull();
  });

  test("ac-evo incident-pileup: a group still blocking long after it formed is called", () => {
    expect(incidentAt(incidentState(), 40_000, "ac-evo", [pileup("p", 1_000)])).not.toBeNull();
  });

  test("ac-evo incident-pileup: calling again for the same id after it cleared and returned 8 s later", () => {
    const state = incidentState();
    expect(incidentAt(state, 20_000, "ac-evo", [pileup("p", 20_000)])).not.toBeNull();
    expect(incidentAt(state, 22_000, "ac-evo", [pileup("p", 20_000)])).toBeNull();
    expect(incidentAt(state, 24_000, "ac-evo", [])).toBeNull();
    expect(incidentAt(state, 27_999, "ac-evo", [pileup("p", 20_000)])).toBeNull();
    expect(incidentAt(state, 28_000, "ac-evo", [pileup("p", 20_000)])).not.toBeNull();
  });

  test("ac-evo incident: a clock that runs backwards forgets earlier calls", () => {
    const state = incidentState();
    expect(incidentAt(state, 100_000, "ac-evo", [pileup("p", 100_000)])).not.toBeNull();
    expect(incidentAt(state, 100_001, "ac-evo", [pileup("p", 100_000)])).toBeNull();
    expect(incidentAt(state, 99_000, "ac-evo", [pileup("p", 100_000)])).not.toBeNull();
  });

  test("incident: no gap trend or non-finite time is silent (ac-evo)", () => {
    expect(timingCallAt(incidentState(), 4_000, "ac-evo", null, "incident-")).toBeNull();
    expect(incidentAt(incidentState(), Number.NaN, "ac-evo", [crash("c1", 1_000)])).toBeNull();
  });

  test("ac-evo triggerTimings forwards hazard and incident calls after gap calls in one batch", () => {
    const out = timingAt(createPreviousValueState(), 4_000, {
      game: "ac-evo",
      gapTrend: trend({ ahead: neighbour("6", 2, 0.5, 0.15), trafficAhead: [hazard("12", 100, "stopped")], incidents: [crash("c1", 1_000)] }),
    });
    expect(out.map(event => event.eventKey)).toEqual(["gap-ahead-closing", "hazard-stopped-ahead", "incident-crash"]);
  });

  test("ac-evo triggerTimings returns hazard and incident calls even with no gap call", () => {
    const out = timingAt(createPreviousValueState(), 4_000, {
      game: "ac-evo",
      gapTrend: trend({ trafficAhead: [hazard("12", 100, "stopped")], incidents: [crash("c1", 1_000)] }),
    });
    expect(out.map(event => event.eventKey)).toEqual(["hazard-stopped-ahead", "incident-crash"]);
  });

  test("ac-evo triggerTimings: gap and hazard calls both fire in a non-race session", () => {
    const out = timingAt(createPreviousValueState(), 4_000, {
      game: "ac-evo",
      values: { "session.session-type": "practice" },
      gapTrend: trend({ ahead: neighbour("6", 2, 0.5, 0.15), trafficAhead: [hazard("12", 100, "stopped")] }),
    });
    expect(out.map(event => event.eventKey)).toEqual(["gap-ahead-closing", "hazard-stopped-ahead"]);
  });
});

const oppInput = (game: GameId, values: Values, ms = 1_000, options: FrameOptions = {}, context: Partial<RaceEventContextV1> = {}): RaceEventInputV1 =>
  ({ frame: frameOf(values, options), context: contextOf(game, context), sessionTimeMs: ms });
const run = (trigger: RaceEventDetectFunction<PreviousValueState>, state: PreviousValueState, input: RaceEventInputV1) => asList(trigger(input, state));

const SILENT_GAMES: Record<"lap" | "multiclass" | "spotter", readonly GameId[]> = {
  lap: ["fm-2023", "ac-evo", "ams2", "gt7", "raceroom"],
  multiclass: ["fm-2023", "f1-2025", "ac-evo", "iracing", "lmu", "ams2", "gt7", "raceroom"],
  spotter: ["fm-2023", "f1-2025", "acc", "ac-evo", "lmu", "ams2", "gt7", "raceroom"],
};
const firedFor = (game: GameId, family: keyof typeof SILENT_GAMES, drafts: Draft[]): Draft[] => (SILENT_GAMES[family].includes(game) ? [] : drafts);

describe("opponent lap callouts", () => {
  const lapsFrame = (cars: unknown, laps: unknown): Values => ({ "race.competitor.car-index": cars, "race.competitor.laps-complete": laps });
  const lapDraft = (car: number, lap: number): Draft => ({ eventKey: "opponent-lap-completed", payload: { competitorIndex: car, lap }, evidenceSemanticIds: ["race.competitor.car-index", "race.competitor.laps-complete"] });

  for (const game of KNOWN_GAME_IDS) {
    test(`${game} opponent-lap-completed: first frame is silent, a rival whose lap count rises fires, an unchanged one does not`, () => {
      const state = createPreviousValueState();
      expect(run(triggerOpponents, state, oppInput(game, lapsFrame([1, 2], [3, 3])))).toEqual([]);
      expect(run(triggerOpponents, state, oppInput(game, lapsFrame([1, 2], [4, 3]), 2_000))).toEqual(firedFor(game, "lap", [lapDraft(1, 4)]));
    });
  }

  test("opponent laps: a new car appearing is only remembered, a lap count falling is silent, each rising car fires (acc)", () => {
    const state = createPreviousValueState();
    run(triggerOpponents, state, oppInput("acc", lapsFrame([1, 2], [3, 3])));
    expect(run(triggerOpponents, state, oppInput("acc", lapsFrame([1, 2, 5], [3, 2, 9]), 2_000))).toEqual([]);
    expect(run(triggerOpponents, state, oppInput("acc", lapsFrame([1, 2, 5], [4, 3, 10]), 3_000))).toEqual([lapDraft(1, 4), lapDraft(2, 3), lapDraft(5, 10)]);
  });

  test("opponent laps: skips non-finite car or lap entries, silent for mismatched or oversized columns (acc)", () => {
    const state = createPreviousValueState();
    run(triggerOpponents, state, oppInput("acc", lapsFrame([1, 2], [3, 3])));
    expect(run(triggerOpponents, state, oppInput("acc", lapsFrame([1, Number.NaN], [4, 4]), 2_000))).toEqual([lapDraft(1, 4)]);
    expect(run(triggerOpponents, state, oppInput("acc", lapsFrame([1, 2], [5]), 3_000))).toEqual([]);
    expect(run(triggerOpponents, state, oppInput("acc", lapsFrame(Array.from({ length: 65 }, (_, i) => i), Array.from({ length: 65 }, () => 9)), 4_000))).toEqual([]);
    expect(run(triggerOpponents, state, oppInput("acc", { "race.competitor.car-index": [1] }, 5_000))).toEqual([]);
  });
});

describe("multiclass-traffic callout", () => {
  const multiValues = (distance: number, over: Values = {}): Values => ({
    "identity.player-car-class-id": "gt3",
    "motion.position-x": 0,
    "motion.position-z": 0,
    "race.competitor.car-class-id": ["hypercar"],
    "race.competitor.car-index": [7],
    "race.competitor.connected": [true],
    "race.competitor.pit-status": ["out"],
    "motion.competitor.position-x": [distance],
    "motion.competitor.position-z": [0],
    ...over,
  });
  const multiDraft = (car: number): Draft => ({
    eventKey: "multiclass-traffic", subjectId: String(car), payload: { competitorIndex: car },
    evidenceSemanticIds: ["identity.player-car-class-id", "motion.position-x", "motion.position-z", "race.competitor.car-index", "race.competitor.connected", "race.competitor.pit-status", "race.competitor.car-class-id", "motion.competitor.position-x", "motion.competitor.position-z"],
  });

  for (const game of KNOWN_GAME_IDS) {
    test(`${game} multiclass-traffic: fires when a different-class car closes to within 25 m`, () => {
      const state = createPreviousValueState();
      expect(run(triggerMulticlassWarnings, state, oppInput(game, multiValues(40)))).toEqual([]);
      expect(run(triggerMulticlassWarnings, state, oppInput(game, multiValues(24), 2_000))).toEqual(firedFor(game, "multiclass", [multiDraft(7)]));
    });

    test(`${game} multiclass-traffic: silent for a same-class car at the same distance`, () => {
      const state = createPreviousValueState();
      run(triggerMulticlassWarnings, state, oppInput(game, multiValues(40, { "race.competitor.car-class-id": ["gt3"] })));
      expect(run(triggerMulticlassWarnings, state, oppInput(game, multiValues(24, { "race.competitor.car-class-id": ["gt3"] }), 2_000))).toEqual([]);
    });
  }

  test("multiclass: exactly 25 m fires, 25.001 m does not (acc)", () => {
    const near = createPreviousValueState();
    run(triggerMulticlassWarnings, near, oppInput("acc", multiValues(30)));
    expect(run(triggerMulticlassWarnings, near, oppInput("acc", multiValues(25), 2_000))).toEqual([multiDraft(7)]);
    const far = createPreviousValueState();
    run(triggerMulticlassWarnings, far, oppInput("acc", multiValues(30)));
    expect(run(triggerMulticlassWarnings, far, oppInput("acc", multiValues(25.001), 2_000))).toEqual([]);
  });

  test("multiclass: a car already inside 25 m on first sight is silent (needs a closing trend), a receding car is silent (acc)", () => {
    const first = createPreviousValueState();
    expect(run(triggerMulticlassWarnings, first, oppInput("acc", multiValues(10)))).toEqual([]);
    const receding = createPreviousValueState();
    run(triggerMulticlassWarnings, receding, oppInput("acc", multiValues(10)));
    expect(run(triggerMulticlassWarnings, receding, oppInput("acc", multiValues(12), 2_000))).toEqual([]);
    expect(run(triggerMulticlassWarnings, receding, oppInput("acc", multiValues(11), 3_000))).toEqual([multiDraft(7)]);
  });

  test("multiclass: one call while the car stays within 25 m, again after it leaves and returns (acc)", () => {
    const state = createPreviousValueState();
    run(triggerMulticlassWarnings, state, oppInput("acc", multiValues(40)));
    expect(run(triggerMulticlassWarnings, state, oppInput("acc", multiValues(20), 2_000))).toHaveLength(1);
    expect(run(triggerMulticlassWarnings, state, oppInput("acc", multiValues(10), 3_000))).toEqual([]);
    expect(run(triggerMulticlassWarnings, state, oppInput("acc", multiValues(24), 4_000))).toEqual([]);
    expect(run(triggerMulticlassWarnings, state, oppInput("acc", multiValues(30), 5_000))).toEqual([]);
    expect(run(triggerMulticlassWarnings, state, oppInput("acc", multiValues(20), 6_000))).toEqual([multiDraft(7)]);
  });

  test("multiclass: silent for disconnected, pitting or position-less cars (acc)", () => {
    const quiet = (over: Values) => {
      const state = createPreviousValueState();
      run(triggerMulticlassWarnings, state, oppInput("acc", multiValues(40, over)));
      return run(triggerMulticlassWarnings, state, oppInput("acc", multiValues(20, over), 2_000));
    };
    expect(quiet({ "race.competitor.connected": [false] })).toEqual([]);
    expect(quiet({ "race.competitor.pit-status": ["in_pit"] })).toEqual([]);
    expect(quiet({ "race.competitor.pit-status": [true] })).toEqual([]);
    expect(quiet({ "race.competitor.car-class-id": [null] })).toEqual([]);
    expect(quiet({ "motion.competitor.position-x": [Number.NaN] })).toEqual([]);
  });

  test("multiclass: silent without a player class, player position or any matching column length (acc)", () => {
    const quiet = (over: Values) => {
      const state = createPreviousValueState();
      run(triggerMulticlassWarnings, state, oppInput("acc", multiValues(40, over)));
      return run(triggerMulticlassWarnings, state, oppInput("acc", multiValues(20, over), 2_000));
    };
    expect(quiet({ "identity.player-car-class-id": undefined })).toEqual([]);
    expect(quiet({ "identity.player-car-class-id": 3 })).toEqual([]);
    expect(quiet({ "motion.position-x": undefined })).toEqual([]);
    expect(quiet({ "race.competitor.connected": [true, true] })).toEqual([]);
  });
});

describe("driver-changed callout", () => {
  const swapValues = (drivers: unknown[], over: Values = {}): Values => ({
    "race.competitor.car-index": [0, 7],
    "race.competitor.driver-id": drivers,
    "race.competitor.connected": [true, true],
    ...over,
  });
  const swapDraft = (car: number, previous: string, driver: string): Draft => ({
    eventKey: "driver-changed", subjectId: String(car),
    payload: { competitorIndex: car, previousDriverId: previous, driverId: driver },
    evidenceSemanticIds: ["race.competitor.car-index", "race.competitor.driver-id", "race.competitor.connected"],
  });

  test("acc driver-changed: fires when a connected car's driver id changes between frames", () => {
    const state = createPreviousValueState();
    expect(run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:0"])))).toEqual([]);
    expect(run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:1"]), 2_000))).toEqual([swapDraft(7, "7:0", "7:1")]);
    expect(run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:1"]), 3_000))).toEqual([]);
  });

  for (const game of KNOWN_GAME_IDS.filter(g => g !== "acc")) {
    test(`${game} driver-changed: silent for the same driver change that fires in acc`, () => {
      const state = createPreviousValueState();
      run(triggerDriverSwaps, state, oppInput(game, swapValues(["0:0", "7:0"])));
      expect(run(triggerDriverSwaps, state, oppInput(game, swapValues(["0:0", "7:1"]), 2_000))).toEqual([]);
    });
  }

  test("acc driver-changed: several swaps in one frame are all reported in car order", () => {
    const state = createPreviousValueState();
    run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:0"])));
    expect(run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:1", "7:1"]), 2_000))).toEqual([swapDraft(0, "0:0", "0:1"), swapDraft(7, "7:0", "7:1")]);
  });

  test("acc driver-changed: a disconnected car is ignored and has no memory, so its return is not a swap", () => {
    const state = createPreviousValueState();
    run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:0"])));
    expect(run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:1"], { "race.competitor.connected": [true, false] }), 2_000))).toEqual([]);
    expect(run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:2"]), 3_000))).toEqual([]);
    expect(run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:3"]), 4_000))).toEqual([swapDraft(7, "7:2", "7:3")]);
  });

  test("acc driver-changed: an invalid roster (duplicate car, blank driver, bad length, missing connected) drops memory, so the next change is silent", () => {
    const bad: Values[] = [
      swapValues(["0:0", "7:0"], { "race.competitor.car-index": [0, 0] }),
      swapValues(["0:0", "  "]),
      swapValues(["0:0"]),
      swapValues(["0:0", "7:0"], { "race.competitor.connected": undefined }),
      swapValues(["0:0", "7:0"], { "race.competitor.car-index": [0, -1] }),
      swapValues(["0:0", 5]),
    ];
    for (const values of bad) {
      const state = createPreviousValueState();
      run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:0"])));
      expect(run(triggerDriverSwaps, state, oppInput("acc", values, 2_000))).toEqual([]);
      expect(run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:9"]), 3_000))).toEqual([]);
    }
  });

  test("acc driver-changed: a clock that runs backwards does not report swaps; non-finite time drops memory", () => {
    const state = createPreviousValueState();
    run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:0"]), 5_000));
    expect(run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:1"]), 4_000))).toEqual([]);
    expect(run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:2"]), Number.NaN))).toEqual([]);
    expect(run(triggerDriverSwaps, state, oppInput("acc", swapValues(["0:0", "7:3"]), 6_000))).toEqual([]);
  });

  test("acc driver-changed: more than 64 cars is not a valid roster", () => {
    const cars = Array.from({ length: 65 }, (_, i) => i);
    const state = createPreviousValueState();
    run(triggerDriverSwaps, state, oppInput("acc", { "race.competitor.car-index": cars, "race.competitor.driver-id": cars.map(c => `${c}:0`), "race.competitor.connected": cars.map(() => true) }));
    expect(run(triggerDriverSwaps, state, oppInput("acc", { "race.competitor.car-index": cars, "race.competitor.driver-id": cars.map(c => `${c}:1`), "race.competitor.connected": cars.map(() => true) }, 2_000))).toEqual([]);
  });
});

describe("spotter-position callout", () => {
  const spotDraft = (previous: number, current: number): Draft => ({ eventKey: "spotter-position", payload: { previous, current }, evidenceSemanticIds: ["identity.car-left-right"] });
  const spot = (value: unknown) => ({ "identity.car-left-right": value });

  for (const game of KNOWN_GAME_IDS) {
    test(`${game} spotter-position: first reading arms silently, then a change fires with previous and current, an unchanged reading is silent`, () => {
      const state = createPreviousValueState();
      expect(run(triggerSpotter, state, oppInput(game, spot(1)))).toEqual([]);
      expect(run(triggerSpotter, state, oppInput(game, spot(1), 2_000))).toEqual([]);
      expect(run(triggerSpotter, state, oppInput(game, spot(4), 3_000))).toEqual(firedFor(game, "spotter", [spotDraft(1, 4)]));
      expect(run(triggerSpotter, state, oppInput(game, spot(4), 4_000))).toEqual([]);
      expect(run(triggerSpotter, state, oppInput(game, spot(1), 5_000))).toEqual(firedFor(game, "spotter", [spotDraft(4, 1)]));
    });

    test(`${game} spotter-position: silent when the native left/right reading is absent, stale or unavailable`, () => {
      for (const options of [{}, { stale: ["identity.car-left-right"] }, { unavailable: ["identity.car-left-right"] }]) {
        const state = createPreviousValueState();
        const values = options && Object.keys(options).length ? spot(1) : {};
        run(triggerSpotter, state, oppInput(game, values, 1_000, options));
        expect(run(triggerSpotter, state, oppInput(game, options && Object.keys(options).length ? spot(4) : {}, 2_000, options))).toEqual([]);
      }
    });
  }

  test("spotter-position: a reading that drops out and comes back keeps the last value for comparison (acc)", () => {
    const state = createPreviousValueState();
    run(triggerSpotter, state, oppInput("acc", spot(1)));
    expect(run(triggerSpotter, state, oppInput("acc", spot(4), 2_000, { stale: ["identity.car-left-right"] }))).toEqual([]);
    expect(run(triggerSpotter, state, oppInput("acc", spot(4), 3_000))).toEqual([]);
  });
});

describe("unsourced callouts", () => {
  const triggers: [string, RaceEventDetectFunction<PreviousValueState>][] = [
    ["triggerWatchedOpponents", triggerWatchedOpponents],
    ["triggerRatings", triggerRatings],
    ["triggerFrozenOrderMonitor", triggerFrozenOrderMonitor],
  ];
  const everything: Values = {
    ...raceValues("acc"),
    "race.competitor.car-index": [0, 7], "race.competitor.driver-id": ["0:0", "7:0"], "race.competitor.connected": [true, true],
    "race.competitor.laps-complete": [3, 3], "race.competitor.position": [2, 1], "identity.player-car-index": 0,
    "identity.car-left-right": 1,
  };
  for (const game of KNOWN_GAME_IDS) {
    for (const [name, trigger] of triggers) {
      test(`${game} ${name}: never fires, however rich the frame, across repeated frames`, () => {
        const state = createPreviousValueState();
        for (let step = 0; step < 3; step++) {
          expect(trigger(oppInput(game, { ...everything, "race.competitor.laps-complete": [3 + step, 3] }, 1_000 * (step + 1)), state)).toBeNull();
        }
        expect(state).toEqual({ previous: undefined, armed: false });
      });
    }
  }
});

describe("gap trend variants for every gap game", () => {
  type Side = "ahead" | "behind";
  type Dir = "closing" | "growing";
  const rate = (dir: Dir) => dir === "closing" ? { perLap: 0.5, perS: 0.15 } : { perLap: -0.5, perS: -0.15 };
  const sideId = (game: GameId, side: Side): string | null => anonymousNeighbourGames.includes(game) ? null : side === "ahead" ? "6" : "9";
  const sideTrend = (game: GameId, side: Side, dir: Dir, gap = 2): LiveGapTrendData =>
    trend({ [side]: neighbour(sideId(game, side), gap, rate(dir).perLap, rate(dir).perS) });
  const expectedSide = (game: GameId, side: Side, dir: Dir, key: string, gap = 2): Draft => {
    const id = sideId(game, side);
    return gapDraft(game, key, `${side}:${id ?? "unknown"}`, { index: id === null ? null : Number(id), gap, perLap: rate(dir).perLap, perS: rate(dir).perS });
  };
  const other = (dir: Dir): Dir => dir === "closing" ? "growing" : "closing";

  for (const game of GAP_GAMES) {
    for (const side of ["ahead", "behind"] as const) {
      for (const dir of ["closing", "growing"] as const) {
        test(`${game} gap-${side}-${dir}: first call fires with full payload at a 2 s gap and 0.15 s/s ${dir}`, () => {
          expect(timingAt(createPreviousValueState(), 1_000, { game, gapTrend: sideTrend(game, side, dir) })).toEqual([expectedSide(game, side, dir, `gap-${side}-${dir}`)]);
        });

        test(`${game} gap-${side}-still-${dir}: repeats after 45 s of the same trend, silent at 44.999 s`, () => {
          const state = createPreviousValueState();
          const progressed = dir === "closing" ? 2.25 : 2.75;
          const step = (ms: number, gap: number) => timingAt(state, ms, { game, gapTrend: sideTrend(game, side, dir, gap) });
          expect(step(1_000, 2.5)).toEqual([expectedSide(game, side, dir, `gap-${side}-${dir}`, 2.5)]);
          expect(step(45_999, progressed)).toEqual([]);
          expect(step(46_000, progressed)).toEqual([expectedSide(game, side, dir, `gap-${side}-still-${dir}`, progressed)]);
        });

        test(`${game} gap-${side}-reversed-${other(dir)}: fires after 15 s of the opposite trend, silent at 14.999 s`, () => {
          const state = createPreviousValueState();
          expect(timingAt(state, 1_000, { game, gapTrend: sideTrend(game, side, dir) })).toHaveLength(1);
          expect(timingAt(state, 15_999, { game, gapTrend: sideTrend(game, side, other(dir)) })).toEqual([]);
          expect(timingAt(state, 16_000, { game, gapTrend: sideTrend(game, side, other(dir)) })).toEqual([expectedSide(game, side, other(dir), `gap-${side}-reversed-${other(dir)}`)]);
        });
      }

      test(`${game} gap-${side}: silent at a 600.01 s gap, fires at 600 s, silent below 0.02 s/s (0.0199) with no per-lap rate`, () => {
        expect(timingAt(createPreviousValueState(), 1_000, { game, gapTrend: sideTrend(game, side, "closing", 600.01) })).toEqual([]);
        expect(timingAt(createPreviousValueState(), 1_000, { game, gapTrend: sideTrend(game, side, "closing", 5) })).toHaveLength(1);
        const slow = (perS: number) => trend({ [side]: neighbour(sideId(game, side), 2, null, perS) });
        expect(timingAt(createPreviousValueState(), 1_000, { game, gapTrend: slow(0.0199) })).toEqual([]);
        expect(timingAt(createPreviousValueState(), 1_000, { game, gapTrend: slow(-0.0199) })).toEqual([]);
        expect(timingAt(createPreviousValueState(), 1_000, { game, gapTrend: slow(0.02) }).map(event => event.eventKey)).toEqual([`gap-${side}-closing`]);
      });
    }
  }
});

describe("located hazard payload", () => {
  const located = (distanceM: number): LiveTrafficHazard => ({ ...hazard("12", distanceM, "stopped"), side: "left", blocking: true, coverage: 0.3, clearSide: "right" });

  test("a stopped car carries its side, blocking, coverage and clear side (ac-evo)", () => {
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [located(250)])?.payload).toEqual({ carCount: 1, distanceM: 250, side: "left", blocking: true, coverage: 0.3, clearSide: "right" });
  });

  test("a single slow car within 250 m carries its side; farther away or with another slow car it does not (ac-evo)", () => {
    const slow = (carId: string, distanceM: number): LiveTrafficHazard => ({ ...hazard(carId, distanceM, "slow"), side: "left" });
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [slow("12", 250)])?.payload).toEqual({ carCount: 1, distanceM: 250, side: "left" });
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [slow("12", 251)])?.payload).toEqual({ carCount: 1, distanceM: 251 });
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [slow("12", 100), slow("13", 110)])?.payload).toEqual({ carCount: 2, distanceM: 100 });
  });

  test("a stopped car far ahead still carries its side (ac-evo)", () => {
    expect(hazardAt(hazardState(), 1_000, "ac-evo", [located(400)])?.payload).toMatchObject({ distanceM: 400, side: "left" });
  });
});
