import { describe, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import { LiveEngineerVoiceEngine } from "@raceiq/live-engineer-core/live-engineer-voice-engine";
import { raceEventSource, type RaceEventV1 } from "@raceiq/live-engineer-core/race-events/contracts";
import { acEvoStrategy } from "../../../src/race-events/games/ac-evo/strategy";
import { accStrategy } from "../../../src/race-events/games/acc/strategy";
import { ams2Strategy } from "../../../src/race-events/games/ams2/strategy";
import { f12025Strategy } from "../../../src/race-events/games/f1-2025/strategy";
import { fm2023Strategy } from "../../../src/race-events/games/fm-2023/strategy";
import { gt7Strategy } from "../../../src/race-events/games/gt7/strategy";
import { iracingStrategy } from "../../../src/race-events/games/iracing/strategy";
import { lmuStrategy } from "../../../src/race-events/games/lmu/strategy";
import { CALLOUTS, type AnyHandler, type CalloutEventId } from "../../../src/race-events/types";
import { raceroomStrategy } from "../../../src/race-events/games/raceroom/strategy";
import { SINGLE_BATCH_SILENT_VARIANTS, runHandlerSteps, type EmittedDraft, type HandlerStep } from "../../support/race-events/handler-harness";

type FrameHandler = Extract<AnyHandler, { kind: "frame" }>;
type Values = Record<string, unknown>;
type Cell = { status: string; handler?: AnyHandler };

const AREAS: Record<GameId, Record<string, Cell>> = {
  "fm-2023": fm2023Strategy, "f1-2025": f12025Strategy, acc: accStrategy, "ac-evo": acEvoStrategy,
  iracing: iracingStrategy, lmu: lmuStrategy, ams2: ams2Strategy, gt7: gt7Strategy,
  raceroom: raceroomStrategy as Record<string, Cell>,
};

const handlerOf = (game: GameId, event: CalloutEventId): FrameHandler => {
  const cell = AREAS[game][event];
  if (!cell?.handler || cell.handler.kind !== "frame") throw new Error(`${game} ${event} has no frame handler`);
  return cell.handler;
};

const readsByHandler = new Map<FrameHandler, Set<string>>();
const firedCells = new Set<string>();
const silentCells = new Set<string>();
const firstDraftByVariant = new Map<string, { event: CalloutEventId; draft: EmittedDraft }>();

const drive = (game: GameId, event: CalloutEventId, steps: readonly { values?: Values; context?: HandlerStep["context"] }[]): EmittedDraft[][] => {
  const handler = handlerOf(game, event);
  const heldFrames = game === "ac-evo" && event === "fuel-warning" ? 2 : 1;
  const stepMs = heldFrames === 1 ? 1000 : 4000;
  const { emitted: frames, readIds } = runHandlerSteps(game, handler, steps.flatMap((step) => Array.from({ length: heldFrames }, () => step))
    .map((step, index) => ({ values: step.values ?? {}, sessionTimeMs: index * stepMs, context: step.context })));
  const emitted = steps.map((_, index) => frames.slice(index * heldFrames, (index + 1) * heldFrames).flat());
  const reads = readsByHandler.get(handler) ?? new Set<string>();
  for (const id of readIds) reads.add(id);
  readsByHandler.set(handler, reads);
  emitted.forEach((drafts, index) => {
    for (const draft of drafts) firedCells.add(`${game}/${event}/${draft.variant}`);
    if (drafts.length === 0 && index > 0 && Object.keys(steps[index]!.values ?? {}).length > 0) {
      for (const variant of handler.emits) silentCells.add(`${game}/${event}/${variant}`);
    }
  });
  for (const drafts of emitted) for (const draft of drafts) if (!firstDraftByVariant.has(draft.variant)) firstDraftByVariant.set(draft.variant, { event, draft });
  return emitted;
};

const variants = (emitted: EmittedDraft[][]): string[][] => emitted.map((drafts) => drafts.map((draft) => draft.variant));

const LAPS_ONLY: readonly GameId[] = ["f1-2025", "fm-2023"];
const FUEL_GAMES: readonly GameId[] = ["fm-2023", "acc", "ac-evo", "iracing", "lmu", "ams2"];
const lapsOnly = (game: GameId) => LAPS_ONLY.includes(game);

const fuelInputs = (game: GameId, laps: number, lap?: number): Values => ({
  ...(lapsOnly(game) ? { "fuel.laps-remaining": laps } : { "fuel.remaining-volume": Math.round(laps * 10), "fuel.fuel-per-lap": 10 }),
  ...(lap === undefined ? {} : { "timing.lap-number": lap }),
});
const fuelEvidence = (game: GameId) => lapsOnly(game) ? ["fuel.laps-remaining"] : ["fuel.remaining-volume", "fuel.fuel-per-lap"];
const fuelPayload = (game: GameId, laps: number) => lapsOnly(game)
  ? { remainingLaps: laps }
  : { remainingLaps: Math.round(laps * 10) / 10, remainingVolume: Math.round(laps * 10), fuelPerLap: 10 };
const fuelDraft = (game: GameId, variant: "fuel-low" | "fuel-critical", laps: number): EmittedDraft =>
  ({ variant, payload: fuelPayload(game, laps), evidenceSemanticIds: fuelEvidence(game) });
const fuelSteps = (game: GameId, lapsSequence: readonly number[]) => lapsSequence.map((laps) => ({ values: fuelInputs(game, laps) }));
const fuelWarning = (game: GameId, lapsSequence: readonly number[]) => drive(game, "fuel-warning", fuelSteps(game, lapsSequence));

describe("fuel-warning handlers: fuel-low and fuel-critical", () => {
  for (const game of FUEL_GAMES) {
    test(`${game} fuel-low fires once when fuel drops below 2 laps`, () => {
      expect(fuelWarning(game, [3, 2, 1.9, 1.8, 1])).toEqual([[], [], [fuelDraft(game, "fuel-low", 1.9)], [], []]);
    });
    test(`${game} fuel-low stays silent at exactly 2 laps and above`, () => {
      expect(fuelWarning(game, [3, 2, 2.5])).toEqual([[], [], []]);
    });
    test(`${game} fuel-low re-arms after refuel back to 2 laps or more, not after a refuel that stays below`, () => {
      expect(fuelWarning(game, [3, 1.5, 1.4, 3, 1.5])).toEqual([[], [fuelDraft(game, "fuel-low", 1.5)], [], [], [fuelDraft(game, "fuel-low", 1.5)]]);
      expect(fuelWarning(game, [3, 1.5, 1.9, 1.2])).toEqual([[], [fuelDraft(game, "fuel-low", 1.5)], [], []]);
    });
    test(`${game} fuel-critical fires once below 1 lap and re-arms after refuel to 2 laps`, () => {
      expect(fuelWarning(game, [3, 0.9, 0.8, 1.5, 0.5, 3, 0.5])).toEqual([
        [], [fuelDraft(game, "fuel-critical", 0.9)], [], [], [], [], [fuelDraft(game, "fuel-critical", 0.5)],
      ]);
    });
    test(`${game} exactly 1 lap is fuel-low, a critical jump suppresses the later low, low then critical fires both`, () => {
      expect(fuelWarning(game, [3, 1])).toEqual([[], [fuelDraft(game, "fuel-low", 1)]]);
      expect(fuelWarning(game, [3, 0.9, 1.5])).toEqual([[], [fuelDraft(game, "fuel-critical", 0.9)], []]);
      expect(fuelWarning(game, [3, 1.5, 0.9, 0.8])).toEqual([[], [fuelDraft(game, "fuel-low", 1.5)], [fuelDraft(game, "fuel-critical", 0.9)], []]);
    });
  }
  for (const game of FUEL_GAMES.filter(lapsOnly)) {
    test(`${game} baseline never fires on the first frame; missing laps-remaining is silent without disarming`, () => {
      expect(fuelWarning(game, [0.5, 0.5])).toEqual([[], [fuelDraft(game, "fuel-critical", 0.5)]]);
      expect(drive(game, "fuel-warning", [{ values: fuelInputs(game, 3) }, { values: {} }, { values: fuelInputs(game, 1.5) }]))
        .toEqual([[], [], [fuelDraft(game, "fuel-low", 1.5)]]);
    });
  }
  for (const game of FUEL_GAMES.filter((candidate) => !lapsOnly(candidate))) {
    test(`${game} baseline latches the starting tier and only fires on the next lower one`, () => {
      expect(fuelWarning(game, [1.5, 1.2, 0.5])).toEqual([[], [], [fuelDraft(game, "fuel-critical", 0.5)]]);
      expect(fuelWarning(game, [0.5, 0.4])).toEqual([[], []]);
    });
    test(`${game} late-arriving estimate below 2 laps fires fuel-low once`, () => {
      expect(drive(game, "fuel-warning", [
        { values: { "fuel.remaining-volume": 15 } },
        { values: fuelInputs(game, 1.5) },
      ])).toEqual([[], [fuelDraft(game, "fuel-low", 1.5)]]);
    });
    test(`${game} late-arriving estimate below 1 lap fires only fuel-critical`, () => {
      expect(drive(game, "fuel-warning", [
        { values: { "fuel.remaining-volume": 5 } },
        { values: fuelInputs(game, 0.5) },
      ])).toEqual([[], [fuelDraft(game, "fuel-critical", 0.5)]]);
    });
    test(`${game} temporary missing estimate preserves latches and restarting recovery re-arms`, () => {
      expect(drive(game, "fuel-warning", [
        { values: fuelInputs(game, 3) },
        { values: fuelInputs(game, 1.5) },
        { values: { "fuel.remaining-volume": 15 } },
        { values: fuelInputs(game, 1.2) },
        { values: fuelInputs(game, 0.9) },
      ])).toEqual([[], [fuelDraft(game, "fuel-low", 1.5)], [], [], [fuelDraft(game, "fuel-critical", 0.9)]]);
      expect(drive(game, "fuel-warning", [
        { values: fuelInputs(game, 3) },
        { values: fuelInputs(game, 1.5) },
        { values: { "fuel.remaining-volume": 15 } },
        { values: fuelInputs(game, 3) },
        { values: fuelInputs(game, 1.5) },
      ])).toEqual([[], [fuelDraft(game, "fuel-low", 1.5)], [], [], [fuelDraft(game, "fuel-low", 1.5)]]);
    });
    test(`${game} fuel-per-lap of 0 or missing preserves the baseline for the next reliable estimate`, () => {
      expect(drive(game, "fuel-warning", [
        { values: fuelInputs(game, 3) }, { values: { "fuel.remaining-volume": 15, "fuel.fuel-per-lap": 0 } },
        { values: fuelInputs(game, 1.5) }, { values: fuelInputs(game, 0.9) },
      ])).toEqual([[], [], [fuelDraft(game, "fuel-low", 1.5)], [fuelDraft(game, "fuel-critical", 0.9)]]);
      expect(drive(game, "fuel-warning", [
        { values: fuelInputs(game, 3) }, { values: { "fuel.remaining-volume": 15 } }, { values: fuelInputs(game, 1.5) },
      ])).toEqual([[], [], [fuelDraft(game, "fuel-low", 1.5)]]);
    });
    test(`${game} estimate missing during refuel preserves latches until a reliable recovery clears them`, () => {
      expect(drive(game, "fuel-warning", [
        { values: fuelInputs(game, 3) },
        { values: fuelInputs(game, 0.9) },
        { values: { "fuel.remaining-volume": 30 } },
        { values: fuelInputs(game, 0.9) },
        { values: { "fuel.remaining-volume": 30 } },
        { values: fuelInputs(game, 3) },
        { values: fuelInputs(game, 0.9) },
      ])).toEqual([[], [fuelDraft(game, "fuel-critical", 0.9)], [], [], [], [], [fuelDraft(game, "fuel-critical", 0.9)]]);
    });
    test(`${game} negative volume disarms and the next valid frame re-baselines`, () => {
      expect(drive(game, "fuel-warning", [
        { values: fuelInputs(game, 3) }, { values: { "fuel.remaining-volume": -1, "fuel.fuel-per-lap": 10 } },
        { values: fuelInputs(game, 1.5) }, { values: fuelInputs(game, 0.5) },
      ])).toEqual([[], [], [], [fuelDraft(game, "fuel-critical", 0.5)]]);
    });
  }
});

describe("fuel-warning handler: pit-this-lap and pit-pit-pit (fm-2023)", () => {
  const game = "fm-2023";
  const critical = (lap: number, pit = false): Values => ({ ...fuelInputs(game, 0.9, lap), ...(pit ? { "race.pit-status": "pit" } : {}) });
  const pitThisLap = (lap: number): EmittedDraft => ({
    variant: "pit-this-lap", payload: { lap, remainingLaps: 0.9 }, evidenceSemanticIds: ["fuel.laps-remaining", "timing.lap-number"],
  });
  const pitPitPit = (distance: number): EmittedDraft => ({
    variant: "pit-pit-pit", payload: { distanceToPitEntryM: distance, remainingLaps: 0.9 }, evidenceSemanticIds: ["fuel.laps-remaining", "timing.distance-traveled"],
  });
  const crit = fuelDraft(game, "fuel-critical", 0.9);
  const run = (...values: Values[]) => drive(game, "fuel-warning", values.map((entry) => ({ values: entry })));

  test("pit-this-lap fires on the next start-finish crossing after fuel-critical, once", () => {
    expect(run(fuelInputs(game, 3, 5), critical(5), critical(5), critical(6), critical(6), critical(7))).toEqual([[], [crit], [], [pitThisLap(6)], [], []]);
  });
  test("pit-this-lap is silent when the lap jumps by more than 1, fuel recovers, or critical fired in the pit lane", () => {
    expect(run(fuelInputs(game, 3, 5), critical(5), critical(7), critical(8))).toEqual([[], [crit], [], []]);
    expect(run(fuelInputs(game, 3, 5), critical(5), fuelInputs(game, 1, 5), fuelInputs(game, 1, 6))).toEqual([[], [crit], [], []]);
    expect(run(fuelInputs(game, 3, 5), critical(5, true), critical(6, true), critical(6))).toEqual([[], [crit], [], []]);
  });
  test("pit-this-lap is silent when entering the pit lane before the crossing or when critical fired without a lap number", () => {
    expect(run(fuelInputs(game, 3, 5), critical(5), critical(5, true), critical(6))).toEqual([[], [crit], [], []]);
    expect(run(fuelInputs(game, 3, 5), fuelInputs(game, 0.9), critical(6))).toEqual([[], [crit], []]);
  });
  test("pit-this-lap re-arms after refuel to 2 laps", () => {
    expect(run(fuelInputs(game, 3, 5), critical(5), critical(6), fuelInputs(game, 3, 7), critical(8), critical(9)))
      .toEqual([[], [crit], [pitThisLap(6)], [], [crit], [pitThisLap(9)]]);
  });
  test("pit-this-lap treats a missing lap number as clearing the pending advice", () => {
    expect(run(fuelInputs(game, 3, 5), fuelInputs(game, 0.9, 5), fuelInputs(game, 0.9), fuelInputs(game, 0.9, 6))).toEqual([[], [crit], [], []]);
  });

  const primed = [fuelInputs(game, 3, 5), critical(5), critical(6)];
  const withDistance = (distance: number | undefined, ...extra: Values[]) =>
    drive(game, "fuel-warning", [...primed.map((values) => ({ values })), ...extra.map((values) => ({ values, context: distance === undefined ? undefined : { distanceToPitEntryM: distance } }))]).slice(3);
  test("pit-pit-pit fires once at 200 m or less from pit entry on the advised lap", () => {
    expect(withDistance(201, critical(6))).toEqual([[]]);
    expect(drive(game, "fuel-warning", [...primed.map((values) => ({ values })), { values: critical(6), context: { distanceToPitEntryM: 201 } }, { values: critical(6), context: { distanceToPitEntryM: 200 } }, { values: critical(6), context: { distanceToPitEntryM: 150 } }]).slice(2))
      .toEqual([[pitThisLap(6)], [], [pitPitPit(200)], []]);
  });
  test("pit-pit-pit fires at 0.5 m but a distance of exactly 0 spends the advice silently", () => {
    expect(withDistance(0.5, critical(6))[0]).toEqual([pitPitPit(0.5)]);
    expect(drive(game, "fuel-warning", [...primed.map((values) => ({ values })), { values: critical(6), context: { distanceToPitEntryM: 0 } }, { values: critical(6), context: { distanceToPitEntryM: 100 } }]).slice(3))
      .toEqual([[], []]);
  });
  test("pit-pit-pit is silent without a distance, when the lap changes, in the pit lane, or after fuel recovers", () => {
    expect(withDistance(undefined, critical(6))).toEqual([[]]);
    expect(drive(game, "fuel-warning", [...primed.map((values) => ({ values })), { values: critical(7), context: { distanceToPitEntryM: 100 } }, { values: critical(6), context: { distanceToPitEntryM: 100 } }]).slice(3))
      .toEqual([[], []]);
    expect(drive(game, "fuel-warning", [...primed.map((values) => ({ values })), { values: critical(6, true), context: { distanceToPitEntryM: 100 } }, { values: critical(6), context: { distanceToPitEntryM: 100 } }]).slice(3))
      .toEqual([[], []]);
    expect(drive(game, "fuel-warning", [...primed.map((values) => ({ values })), { values: fuelInputs(game, 1.2, 6), context: { distanceToPitEntryM: 100 } }, { values: critical(6), context: { distanceToPitEntryM: 100 } }]).slice(3))
      .toEqual([[], []]);
  });
});

const accRace: Values = { "session.session-type": "race", "session.session-state": 5, "race.is-race-on": true, "timing.session-time-remain": 600, "timing.last-lap": 100, "fuel.remaining-volume": 100, "fuel.fuel-per-lap": 10 };
const evoTimedRace: Values = { "session.session-type": "race", "race.is-race-on": true, "race.is-timed-race": true, "timing.session-time-left-ms": 600_000, "timing.last-lap": 100, "fuel.remaining-volume": 100, "fuel.fuel-per-lap": 10 };
const evoLapRace: Values = { "session.session-type": "race", "race.is-race-on": true, "race.is-timed-race": false, "timing.total-laps": 20, "timing.lap-number": 18, "fuel.remaining-volume": 100, "fuel.fuel-per-lap": 10 };
const ACC_EVIDENCE = ["timing.session-time-remain", "timing.last-lap", "fuel.remaining-volume", "fuel.fuel-per-lap"];
const EVO_TIMED_EVIDENCE = ["race.is-timed-race", "timing.session-time-left-ms", "timing.last-lap", "fuel.remaining-volume", "fuel.fuel-per-lap"];
const EVO_LAP_EVIDENCE = ["race.is-timed-race", "timing.total-laps", "timing.lap-number", "fuel.remaining-volume", "fuel.fuel-per-lap"];
const iracingTimedRace: Values = {
  "session.session-type": "race", "session.session-state": 4, "session.session-flags": 0x4, "race.is-race-on": true, "race.on-pit-road": false,
  "timing.session-time-remain": 640, "timing.total-laps": 32_767, "timing.lap-number": 5, "timing.lap-fraction": 0.5, "timing.last-lap": 100,
  "race.race-position": 1, "fuel.remaining-volume": 100, "fuel.fuel-per-lap": 10,
};
const iracingLapRace: Values = { ...iracingTimedRace, "timing.total-laps": 20, "timing.lap-number": 18 };
const iracingFollower: Values = {
  ...iracingTimedRace, "race.race-position": 2, "identity.player-car-index": 0, "race.competitor.position": [2, 0, 1],
  "race.competitor.car-index": [0, 2], "timing.competitor.lap-fraction": [0.5, 0, 0.3], "timing.competitor.last-lap-time": [100, 90],
};
const IRACING_VOLUME_EVIDENCE = ["fuel.remaining-volume", "fuel.fuel-per-lap"];
const IRACING_TIMED_EVIDENCE = [...ACC_EVIDENCE, "timing.lap-fraction"];
const IRACING_LAP_EVIDENCE = ["timing.total-laps", "timing.lap-number", "timing.lap-fraction", ...IRACING_VOLUME_EVIDENCE];
const IRACING_WHITE_EVIDENCE = ["session.session-flags", "timing.lap-fraction", ...IRACING_VOLUME_EVIDENCE];
const fuelLapsInput = (laps: number): Values => ({ "fuel.remaining-volume": Math.round(laps * 10) });
const SCENARIOS = {
  acc: { game: "acc" as GameId, base: accRace, evidence: ACC_EVIDENCE, basis: "timed", remaining: 7, excess: 1 },
  "evo-timed": { game: "ac-evo" as GameId, base: evoTimedRace, evidence: EVO_TIMED_EVIDENCE, basis: "timed", remaining: 7, excess: 1 },
  "evo-lap": { game: "ac-evo" as GameId, base: evoLapRace, evidence: EVO_LAP_EVIDENCE, basis: "laps", remaining: 3, excess: 0 },
  "iracing-timed": { game: "iracing" as GameId, base: iracingTimedRace, evidence: IRACING_TIMED_EVIDENCE, basis: "timed", remaining: 7.5, excess: 1 },
  "iracing-lap": { game: "iracing" as GameId, base: iracingLapRace, evidence: IRACING_LAP_EVIDENCE, basis: "laps", remaining: 2.5, excess: 0 },
} as const;

const withBase = (base: Values, ...changes: Values[]) => [base, ...changes].map((values) => ({ values: { ...base, ...values } }));
const finishSteps = (event: "fuel-to-finish" | "push-now", game: GameId, base: Values, ...changes: Values[]) =>
  drive(game, event, withBase(base, ...changes)).slice(1);

describe("fuel-to-finish handlers", () => {
  for (const [name, s] of Object.entries(SCENARIOS) as [keyof typeof SCENARIOS, (typeof SCENARIOS)[keyof typeof SCENARIOS]][]) {
    const payload = (fuelLaps: number) => ({ basis: s.basis, estimatedRaceLapsRemaining: s.remaining, fuelLapsRemaining: fuelLaps, reserveLaps: fuelLaps - s.remaining });
    const save = (fuelLaps: number): EmittedDraft => ({ variant: "fuel-save-required", payload: payload(fuelLaps), evidenceSemanticIds: s.evidence });
    const box = (fuelLaps: number): EmittedDraft => ({ variant: "fuel-box-required", payload: payload(fuelLaps), evidenceSemanticIds: s.evidence });
    const finish = (fuelLaps: number): EmittedDraft => ({ variant: "fuel-to-finish", payload: payload(fuelLaps), evidenceSemanticIds: s.evidence });
    const input = (laps: number) => fuelLapsInput(laps);
    const sure = s.remaining - s.excess;
    const run = (...laps: number[]) => finishSteps("fuel-to-finish", s.game, { ...s.base, ...input(10) }, ...laps.map(input));
    test(`${s.game} ${name} fuel-save-required fires once when fuel laps fall short of the finish, silent at exactly 0 reserve`, () => {
      expect(run(s.remaining - 0.5, s.remaining - 1)).toEqual([[save(s.remaining - 0.5)], []]);
      expect(run(s.remaining)).toEqual([[]]);
    });
    test(`${s.game} ${name} fuel-box-required fires at once more than a lap short, and when a shortfall grows past a lap`, () => {
      expect(run(sure - 2, sure - 2.1)).toEqual([[box(sure - 2)], []]);
      expect(run(s.remaining - 0.5, sure - 1.5)).toEqual([[save(s.remaining - 0.5)], [box(sure - 1.5)]]);
    });
    test.if(sure - 1.5 >= 2)(`${s.game} ${name} holds the box call until one full tank reaches the finish after this lap`, () => {
      const nextLine = Math.ceil(s.remaining) - 1;
      const tank = (laps: number): Values => ({ ...input(sure - 1.5), "fuel.fuel-capacity": Math.round(laps * 10) });
      const steps = withBase({ ...s.base, ...input(10) }, tank(nextLine - 0.5), tank(nextLine), tank(nextLine));
      expect(drive(s.game, "fuel-to-finish", steps).slice(1)).toEqual([[], [box(sure - 1.5)], []]);
    });
    test(`${s.game} ${name} does not flap between save and box around one lap short`, () => {
      expect(run(sure - 1.1, sure - 0.9, sure - 1.1, sure - 0.4, sure - 1.1))
        .toEqual([[box(sure - 1.1)], [], [], [save(sure - 0.4)], []]);
    });
    test(`${s.game} ${name} fuel-to-finish fires at 0.5 reserve laps after a shortfall, not at 0.4, once`, () => {
      expect(run(s.remaining - 1, s.remaining + 0.4, s.remaining, s.remaining + 0.5, s.remaining + 3))
        .toEqual([[save(s.remaining - 1)], [], [], [finish(s.remaining + 0.5)], []]);
    });
    test(`${s.game} ${name} re-arms after recovering, and a race that starts short of fuel is called at once`, () => {
      expect(run(s.remaining - 1, 10, s.remaining - 1)).toEqual([[save(s.remaining - 1)], [finish(10)], [save(s.remaining - 1)]]);
      expect(drive(s.game, "fuel-to-finish", withBase({ ...s.base, ...input(s.remaining - 1) }, input(s.remaining - 1), input(10)))).toEqual([[save(s.remaining - 1)], [], [finish(10)]]);
    });
  }
  test("ac-evo lap race takes off the part of the lap already driven, so the end of a lap never looks a lap short", () => {
    const at = (fraction: number, fuelLaps: number): Values => ({ "timing.lap-fraction": fraction, "fuel.remaining-volume": Math.round(fuelLaps * 100) / 10 });
    expect(finishSteps("fuel-to-finish", "ac-evo", { ...evoLapRace, ...at(0.1, 3.1) }, at(0.5, 2.7), at(0.97, 2.23), at(0.99, 2.2))).toEqual([[], [], []]);
  });
  const forza = (...steps: { lap: number; fuel?: number; percent?: number; total?: number; driving?: boolean; pitLane?: "near" | "clear" }[]) =>
    drive("fm-2023", "fuel-to-finish", steps.map(({ lap, fuel, percent, total, driving = true, pitLane }) => ({
      values: { "race.is-race-on": driving, "timing.lap-number": lap, "fuel.laps-remaining": fuel, "fuel.fuel-percent": percent },
      context: { screenTotalLaps: total, pitLane },
    })));
  const forzaDraft = (variant: string, remaining: number, fuelLaps: number): EmittedDraft => ({
    variant, payload: { basis: "laps", estimatedRaceLapsRemaining: remaining, fuelLapsRemaining: fuelLaps, reserveLaps: fuelLaps - remaining },
    evidenceSemanticIds: ["timing.lap-number", "fuel.laps-remaining"],
  });
  test("fm-2023 compares fuel with the race length from the screen at each line", () => {
    expect(forza({ lap: 4, total: 20 }, { lap: 5, fuel: 12, total: 20 }, { lap: 5, fuel: 11.2, total: 20 })).toEqual([[], [forzaDraft("fuel-box-required", 15, 12)], []]);
    expect(forza({ lap: 4, total: 20 }, { lap: 5, fuel: 14.2, total: 20 }, { lap: 5, fuel: 13.3, total: 20 }, { lap: 6, fuel: 25, total: 20 }))
      .toEqual([[], [forzaDraft("fuel-save-required", 15, 14.2)], [], [forzaDraft("fuel-to-finish", 14, 25)]]);
  });
  test("fm-2023 stays silent without a race length, mid-lap and out of the race", () => {
    expect(forza({ lap: 4 }, { lap: 5, fuel: 2 }, { lap: 5, fuel: 1.5 }).flat()).toEqual([]);
    expect(forza({ lap: 5, fuel: 2, total: 20 }, { lap: 5, fuel: 1.5, total: 20 }).flat()).toEqual([]);
    expect(forza({ lap: 4, total: 20 }, { lap: 5, fuel: 2, total: 20, driving: false }).flat()).toEqual([]);
  });
  const forzaBoxLaps = (tank: number, total: number): number[] => {
    const steps = Array.from({ length: total }, (_, lap) => {
      const fuel = tank - lap % Math.floor(tank);
      return { lap, total, fuel, percent: fuel / tank * 100 };
    });
    return forza(...steps).flatMap((drafts, lap) => drafts.some(({ variant }) => variant === "fuel-box-required") ? [lap] : []);
  };
  test("fm-2023 calls every stop on the last lap that still ends in the pits", () => {
    expect(forzaBoxLaps(10.2, 20)).toEqual([9]);
    expect(forzaBoxLaps(10, 30)).toEqual([9, 19]);
  });
  test("ac-evo calls the stop at the start of the lap when a full tank reaches the finish from its end", () => {
    const at = (lap: number, fraction: number, tank: number): Values => ({
      ...evoLapRace, "timing.lap-number": lap, "timing.lap-fraction": fraction, "fuel.fuel-capacity": tank * 10, "fuel.remaining-volume": (tank - lap + 1 - fraction) * 10,
    });
    for (const tank of [10.05, 10.3]) {
      const steps = [at(8, 0.5, tank), at(9, 0.5, tank), at(10, 0.05, tank), at(10, 0.5, tank)].map((values) => ({ values }));
      expect(drive("ac-evo", "fuel-to-finish", steps).findIndex((drafts) => drafts.length > 0)).toBe(2);
    }
  });
  test("fm-2023 stays silent when the car crosses the line in the pit lane before it refuels", () => {
    expect(forza({ lap: 16, total: 20 }, { lap: 17, fuel: 1.4, total: 20, pitLane: "near" }, { lap: 17, fuel: 1.3, total: 20, pitLane: "clear" }).flat()).toEqual([]);
  });
  test("ac-evo waits for the fuel use of a clean lap", () => {
    expect(finishSteps("fuel-to-finish", "ac-evo", { ...evoTimedRace, "fuel.fuel-per-lap": undefined }, { "fuel.remaining-volume": 20 }).flat()).toEqual([]);
  });
  test("ac-evo asks to save fuel while a slightly slower pace could still end the race a lap earlier", () => {
    const race = { ...evoTimedRace, "timing.lap-number": 3, "timing.lap-fraction": 0.3, "timing.session-time-left-ms": 3_444_000, "timing.last-lap": 118, "fuel.remaining-volume": 400 };
    expect(finishSteps("fuel-to-finish", "ac-evo", race, { "fuel.remaining-volume": 282 }).flat().map(({ variant }) => variant)).toEqual(["fuel-save-required"]);
    expect(finishSteps("fuel-to-finish", "ac-evo", race, { "fuel.remaining-volume": 200 }).flat().map(({ variant }) => variant)).toEqual(["fuel-box-required"]);
  });
  test("fm-2023 calls a known shortfall as soon as the race length is read", () => {
    expect(forza({ lap: 4 }, { lap: 5, fuel: 12 }, { lap: 5, fuel: 11.5, total: 20 })).toEqual([[], [], [forzaDraft("fuel-box-required", 15, 12)]]);
  });
  test("ac-evo counts whole laps to the flag at the typical pace and warns again below three laps of fuel", () => {
    const at = (lap: number, fraction: number, secondsLeft: number, fuelLaps: number, lastLap: number): Values =>
      ({ "timing.lap-number": lap, "timing.lap-fraction": fraction, "timing.session-time-left-ms": secondsLeft * 1000, "fuel.remaining-volume": Math.round(fuelLaps * 100) / 10, "timing.last-lap": lastLap });
    const out = drive("ac-evo", "fuel-to-finish", withBase({ ...evoTimedRace, ...at(2, 0.25, 1029, 7.1, 169) },
      at(3, 0.01, 931, 6.17, 139), at(3, 0.25, 897, 5.9, 139), at(4, 0.25, 755, 5, 142), at(6, 0.25, 473, 3.1, 141), at(6, 0.5, 438, 2.8, 141)));
    expect(out.map((drafts) => drafts.map(({ variant, payload }) => [variant, (payload as { reserveLaps: number }).reserveLaps.toFixed(2)])))
      .toEqual([[], [], [["fuel-save-required", "-0.85"]], [], [], [["fuel-save-required", "-0.70"]]]);
  });
  test("ac-evo timed projection adds one lap because the race ends at the next line crossing", () => {
    expect(finishSteps("fuel-to-finish", "ac-evo", evoTimedRace, { "timing.session-time-left-ms": 250_000, "timing.last-lap": 100, "fuel.remaining-volume": 30 })).toEqual([[
      { variant: "fuel-save-required", payload: { basis: "timed", estimatedRaceLapsRemaining: 3.5, fuelLapsRemaining: 3, reserveLaps: -0.5 }, evidenceSemanticIds: EVO_TIMED_EVIDENCE },
    ]]);
  });

  test("iracing follower under the white flag still has a lap to go when the leader is behind it on the lap", () => {
    expect(finishSteps("fuel-to-finish", "iracing", iracingFollower, { "timing.lap-number": 6, "session.session-flags": 0x2, "fuel.remaining-volume": 12 })).toEqual([[
      { variant: "fuel-save-required", payload: { basis: "timed", estimatedRaceLapsRemaining: 1.5, fuelLapsRemaining: 1.2, reserveLaps: 1.2 - 1.5 }, evidenceSemanticIds: IRACING_WHITE_EVIDENCE },
    ]]);
  });

  const shortAfterBaseline = (game: GameId, base: Values, changes: Values) =>
    drive(game, "fuel-to-finish", withBase(base, game === "acc" || game === "iracing" ? { ...changes, "fuel.remaining-volume": 60 } : { "fuel.remaining-volume": 10, ...changes }))[1];
  const gated: [string, GameId, Values, Values][] = [
    ["acc practice session", "acc", accRace, { "session.session-type": "practice" }],
    ["acc race-on false", "acc", accRace, { "race.is-race-on": false }],
    ["acc session-state 4", "acc", accRace, { "session.session-state": 4 }],
    ["acc in pit lane", "acc", accRace, { "race.pit-status": "pit" }],
    ["acc spectating", "acc", accRace, { "session.is-spectating": true }],
    ["ac-evo practice session", "ac-evo", evoTimedRace, { "session.session-type": "practice" }],
    ["ac-evo race-on false", "ac-evo", evoTimedRace, { "race.is-race-on": false }],
    ["ac-evo in pit lane", "ac-evo", evoTimedRace, { "race.pit-status": "pit" }],
    ["ac-evo formation phase", "ac-evo", evoTimedRace, { "session.session-state": 2 }],
    ["ac-evo caution flag", "ac-evo", evoTimedRace, { "race.flag-status": "yellow" }],
    ["ac-evo spectating", "ac-evo", evoTimedRace, { "session.is-spectating": true }],
    ["iracing practice session", "iracing", iracingTimedRace, { "session.session-type": "practice" }],
    ["iracing race-on false", "iracing", iracingTimedRace, { "race.is-race-on": false }],
    ["iracing pace laps", "iracing", iracingTimedRace, { "session.session-state": 3 }],
    ["iracing on pit road", "iracing", iracingTimedRace, { "race.on-pit-road": true }],
    ["iracing spectating", "iracing", iracingTimedRace, { "session.is-spectating": true }],
  ];
  for (const [name, game, base, changes] of gated) {
    test(`${name}: stays silent while the race is not running`, () => {
      expect(shortAfterBaseline(game, base, changes)).toEqual([]);
    });
  }
  test("acc without a session-state still counts as running", () => {
    expect(shortAfterBaseline("acc", { ...accRace, "session.session-state": undefined }, {})).toHaveLength(1);
  });
  test("acc leaving the running state re-baselines, so a shortfall on re-entry is called", () => {
    const out = finishSteps("fuel-to-finish", "acc", accRace, { "race.is-race-on": false }, { "fuel.remaining-volume": 60 }, { "fuel.remaining-volume": 100 });
    expect(out).toEqual([[], [
      { variant: "fuel-save-required", payload: { basis: "timed", estimatedRaceLapsRemaining: 7, fuelLapsRemaining: 6, reserveLaps: -1 }, evidenceSemanticIds: ACC_EVIDENCE },
    ], [
      { variant: "fuel-to-finish", payload: { basis: "timed", estimatedRaceLapsRemaining: 7, fuelLapsRemaining: 10, reserveLaps: 3 }, evidenceSemanticIds: ACC_EVIDENCE },
    ]]);
  });
  const unusable: [string, GameId, Values, Values][] = [
    ["acc session time of 0", "acc", accRace, { "timing.session-time-remain": 0 }],
    ["acc last lap of 0", "acc", accRace, { "timing.last-lap": 0 }],
    ["acc fuel-per-lap of 0", "acc", accRace, { "fuel.fuel-per-lap": 0 }],
    ["ac-evo with unknown timed-race flag", "ac-evo", evoTimedRace, { "race.is-timed-race": undefined }],
    ["ac-evo lap race with lap past total", "ac-evo", evoLapRace, { "timing.lap-number": 21 }],
    ["ac-evo lap race with fractional total", "ac-evo", evoLapRace, { "timing.total-laps": 20.5 }],
    ["ac-evo timed race with last lap of 0", "ac-evo", evoTimedRace, { "timing.last-lap": 0 }],
    ["ac-evo negative fuel laps", "ac-evo", evoTimedRace, { "fuel.remaining-volume": -10 }],
    ["iracing unlimited session time", "iracing", iracingTimedRace, { "timing.lap-number": 6, "timing.session-time-remain": 604_800 }],
    ["iracing fuel-per-lap of 0", "iracing", iracingTimedRace, { "fuel.fuel-per-lap": 0 }],
    ["iracing at the line, where lap number and fraction can disagree", "iracing", iracingTimedRace, { "timing.lap-fraction": 0.995 }],
    ["iracing lap race with lap past total", "iracing", iracingLapRace, { "timing.lap-number": 21 }],
  ];
  for (const [name, game, base, changes] of unusable) {
    test(`${name}: projection is unavailable so the handler stays silent`, () => {
      expect(shortAfterBaseline(game, base, changes)).toEqual([]);
    });
  }
});

describe("push-now handlers", () => {
  const timeInput = (name: "acc" | "evo-timed", seconds: number): Values => name === "acc" ? { "timing.session-time-remain": seconds } : { "timing.session-time-left-ms": seconds * 1000 };
  for (const name of ["acc", "evo-timed"] as const) {
    const s = SCENARIOS[name];
    const draftFor = (remaining: number, fuelLaps: number): EmittedDraft => ({
      variant: "push-now",       payload: { reason: "fuel-backed-finish", basis: "timed", estimatedRaceLapsRemaining: remaining, fuelLapsRemaining: fuelLaps, reserveLaps: fuelLaps - remaining },
      evidenceSemanticIds: s.evidence,
    });
    const run = (base: Values, ...changes: Values[]) => finishSteps("push-now", s.game, base, ...changes);
    test(`${s.game} ${name} push-now fires once when the final-push window opens with fuel to spare`, () => {
      expect(run({ ...s.base, ...timeInput(name, 201) }, timeInput(name, 201), timeInput(name, 200), timeInput(name, 199), timeInput(name, 150)))
        .toEqual([[], [draftFor(3, 10)], [], []]);
    });
    test(`${s.game} ${name} push-now is silent just outside the window and starting inside the window only baselines`, () => {
      expect(run(s.base, timeInput(name, 300), timeInput(name, 201))).toEqual([[], []]);
      expect(run({ ...s.base, ...timeInput(name, 150) }, {}, timeInput(name, 140))).toEqual([[], []]);
    });
    test(`${s.game} ${name} push-now needs 0.5 reserve laps, fires at 0.5 and not below`, () => {
      expect(run({ ...s.base, ...timeInput(name, 201) }, fuelLapsInput(3.4), { ...timeInput(name, 200), ...fuelLapsInput(3.4) })).toEqual([[], []]);
      expect(run({ ...s.base, ...timeInput(name, 201) }, fuelLapsInput(3.5), { ...timeInput(name, 200), ...fuelLapsInput(3.5) })).toEqual([[], [draftFor(3, 3.5)]]);
    });
    test(`${s.game} ${name} push-now re-arms after the window closes, and a shortfall inside the window does not re-announce`, () => {
      expect(run(s.base, timeInput(name, 201), timeInput(name, 200), timeInput(name, 250), timeInput(name, 200)))
        .toEqual([[], [draftFor(3, 10)], [], [draftFor(3, 10)]]);
      expect(run(s.base, timeInput(name, 201), timeInput(name, 200), { ...timeInput(name, 190), ...fuelLapsInput(2) }, { ...timeInput(name, 180), ...fuelLapsInput(10) }))
        .toEqual([[], [draftFor(3, 10)], [], []]);
    });
  }
  test("ac-evo lap race push-now fires when 2 race laps remain with fuel to spare, silent at 3 laps remaining", () => {
    const s = SCENARIOS["evo-lap"];
    const out = finishSteps("push-now", "ac-evo", { ...s.base, "fuel.remaining-volume": 30 }, { "timing.lap-number": 17 }, { "timing.lap-number": 18 }, { "timing.lap-number": 19 }, { "timing.lap-number": 19 }, { "timing.lap-number": 20 });
    expect(out).toEqual([[], [], [
      { variant: "push-now", payload: { reason: "fuel-backed-finish", basis: "laps", estimatedRaceLapsRemaining: 2, fuelLapsRemaining: 3, reserveLaps: 1 }, evidenceSemanticIds: EVO_LAP_EVIDENCE },
    ], [], []]);
  });
  const iracingPush = (basis: string, evidenceSemanticIds: string[]): EmittedDraft => ({
    variant: "push-now", payload: { reason: "fuel-backed-finish", basis, estimatedRaceLapsRemaining: 1.5, fuelLapsRemaining: 10, reserveLaps: 8.5 }, evidenceSemanticIds,
  });
  test("iracing lap race push-now fires once on the last lap but one, silent before and after", () => {
    const laps = [17, 18, 19, 19, 20].map((lap) => ({ "timing.lap-number": lap }));
    expect(finishSteps("push-now", "iracing", iracingLapRace, ...laps)).toEqual([[], [], [iracingPush("laps", IRACING_LAP_EVIDENCE)], [], []]);
  });
  test("iracing timed race push-now fires once when the clock leaves only the white-flag lap after this one", () => {
    const at = (lap: number, seconds: number) => ({ "timing.lap-number": lap, "timing.session-time-remain": seconds });
    expect(finishSteps("push-now", "iracing", { ...iracingTimedRace, ...at(5, 140) }, at(5, 139), at(6, 40), at(6, 39)))
      .toEqual([[], [iracingPush("timed", IRACING_TIMED_EVIDENCE)], []]);
  });
  test("iracing follower push-now fires under the white flag with a full lap still to run", () => {
    expect(finishSteps("push-now", "iracing", iracingFollower, { "timing.lap-number": 6, "session.session-flags": 0x2 }))
      .toEqual([[iracingPush("timed", IRACING_WHITE_EVIDENCE)]]);
  });
  test("iracing push-now stays silent on pit road", () => {
    expect(finishSteps("push-now", "iracing", iracingLapRace, { "timing.lap-number": 19, "race.on-pit-road": true })).toEqual([[]]);
  });
  for (const game of ["acc", "ac-evo"] as const) {
    test(`${game} push-now stays silent while the race is not running`, () => {
      const base = game === "acc" ? { ...accRace, "timing.session-time-remain": 201 } : { ...evoTimedRace, "timing.session-time-left-ms": 201_000 };
      const window = game === "acc" ? { "timing.session-time-remain": 200 } : { "timing.session-time-left-ms": 200_000 };
      expect(finishSteps("push-now", game, base, { ...window, "race.pit-status": "pit" })).toEqual([[]]);
    });
  }
});

describe("pit-lane handler", () => {
  for (const game of ["f1-2025", "acc", "ac-evo", "fm-2023", "iracing"] as const) {
    const pitId = game === "iracing" ? "race.on-pit-road" : "race.pit-status";
    const draft = (variant: "pit-entry" | "pit-exit", status: string): EmittedDraft => ({ variant, payload: { status }, evidenceSemanticIds: [pitId] });
    const status = (current: unknown) => ({ values: { [pitId]: current } as Values });
    test(`${game} pit-entry fires on out to pit, pit-exit on return, once each`, () => {
      expect(drive(game, "pit-lane", [status("out"), status("out"), status("pit"), status("pit"), status("out"), status("out")]))
        .toEqual([[], [], [draft("pit-entry", "in-pit")], [], [draft("pit-exit", "out-of-pit")], []]);
    });
    test(`${game} the first frame only baselines, even when already in the pit`, () => {
      expect(drive(game, "pit-lane", [status("pit"), status("pit"), status("out")])).toEqual([[], [], [draft("pit-exit", "out-of-pit")]]);
    });
    test(`${game} accepts true, 1, in-pit, pit_lane, in_pit and pit-stall as in-pit values`, () => {
      for (const entry of [true, 1, "in-pit", "pit_lane", "in_pit", "pit-stall"]) {
        expect(drive(game, "pit-lane", [status("out"), status(entry)])).toEqual([[], [draft("pit-entry", "in-pit")]]);
      }
    });
    test(`${game} is silent between two out-of-pit values and between two in-pit values`, () => {
      expect(drive(game, "pit-lane", [status("out"), status("track"), status(false), status("pit"), status("pit_lane"), status(true)]))
        .toEqual([[], [], [], [draft("pit-entry", "in-pit")], [], []]);
    });
    test(`${game} a missing pit-status frame is silent and rebaselines to nothing`, () => {
      expect(drive(game, "pit-lane", [status("out"), { values: {} }, status("pit"), status("out")])).toEqual([[], [], [], [draft("pit-exit", "out-of-pit")]]);
    });
  }
});

describe("cell status", () => {
  const expected: Record<GameId, Record<string, string>> = {
    "fm-2023": { "fuel-warning": "supported", "fuel-to-finish": "supported", "push-now": "not-built", "pit-lane": "no-data" },
    "f1-2025": { "fuel-warning": "not-built", "fuel-to-finish": "not-built", "push-now": "not-built", "pit-lane": "supported" },
    acc: { "fuel-warning": "supported", "fuel-to-finish": "supported", "push-now": "supported", "pit-lane": "supported" },
    "ac-evo": { "fuel-warning": "supported", "fuel-to-finish": "supported", "push-now": "supported", "pit-lane": "supported" },
    iracing: { "fuel-warning": "supported", "fuel-to-finish": "supported", "push-now": "supported", "pit-lane": "supported" },
    lmu: { "fuel-warning": "supported", "fuel-to-finish": "not-built", "push-now": "not-built", "pit-lane": "not-built" },
    ams2: { "fuel-warning": "supported", "fuel-to-finish": "not-built", "push-now": "not-built", "pit-lane": "not-built" },
    gt7: { "fuel-warning": "not-built", "fuel-to-finish": "not-built", "push-now": "not-built", "pit-lane": "not-built" },
    raceroom: { "fuel-warning": "not-built", "fuel-to-finish": "not-built", "push-now": "not-built", "pit-lane": "not-built" },
  };
  for (const [game, cells] of Object.entries(expected)) {
    test(`${game} strategy cells`, () => {
      expect(Object.fromEntries(Object.entries(AREAS[game as GameId]).map(([event, cell]) => [event, cell.status]))).toEqual(cells);
    });
  }
});

const ok = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as never, schemaVersion: "test", limitations: [],
}) as ResolvedValue<unknown>;

describe("declared ids", () => {
  const handlers = new Set<FrameHandler>();
  for (const game of Object.keys(AREAS) as GameId[]) {
    for (const cell of Object.values(AREAS[game])) if (cell.handler?.kind === "frame") handlers.add(cell.handler);
  }
  test("every handler reads every requires and optional id and no readiness id across its fixtures", () => {
    for (const handler of handlers) {
      const reads = readsByHandler.get(handler);
      expect(reads, `${handler.event} ${handler.method} was never driven`).toBeDefined();
      for (const id of [...handler.requires, ...handler.optional]) expect(reads!.has(id), `${handler.event} ${handler.method} never read ${id}`).toBe(true);
      for (const id of handler.readiness) expect(reads!.has(id), `${handler.event} ${handler.method} read readiness id ${id}`).toBe(false);
    }
  });
});

describe("scenario coverage per cell", () => {
  const cells = (Object.keys(AREAS) as GameId[]).flatMap((game) =>
    (Object.keys(AREAS[game]) as CalloutEventId[]).flatMap((event) => {
      const cell = AREAS[game][event]!;
      if ((cell.status !== "supported" && cell.status !== "no-data") || cell.handler?.kind !== "frame") return [];
      return cell.handler.emits.map((variant: string) => `${game}/${event}/${variant}`);
    }));
  test("every supported or no-data cell has a scenario that fires each variant its handler emits", () => {
    expect(cells.filter((cell) => !firedCells.has(cell))).toEqual([]);
  });
  test("every supported or no-data cell has a scenario where it stays silent past its first frame for each variant its handler emits", () => {
    expect(cells.filter((cell) => !silentCells.has(cell))).toEqual([]);
  });
});

describe("voice engine", () => {
  test("every emitted variant produces a callout message exactly when its spoken flag is set", () => {
    expect([...firstDraftByVariant.keys()].sort()).toEqual([
      "fuel-box-required", "fuel-critical", "fuel-low", "fuel-save-required", "fuel-to-finish", "pit-entry", "pit-exit", "pit-pit-pit", "pit-this-lap", "push-now",
    ]);
    for (const [variant, { event, draft }] of firstDraftByVariant) {
      const emitted: unknown[] = [];
      const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
      const family = CALLOUTS[event].family;
      const triggerEvent: RaceEventV1 = {
        eventKey: variant, family,         eventId: `stream/12/7/${family}/${variant}/0`, sessionId: "1", timelineEpoch: 12, sourceSequence: 7, sessionTimeMs: 7000,
        source: raceEventSource(family), payload: draft.payload as RaceEventV1["payload"], evidenceSemanticIds: [...draft.evidenceSemanticIds] as RaceEventV1["evidenceSemanticIds"],
      };
      const ids = ["timing.lap-number", "session.session-type"];
      const semanticFrame = {
        simulator: "acc" as const, sessionId: 1, streamId: "stream", sequence: 7,
        observedAt: { domain: "session" as const, milliseconds: 7000 }, ids,
        values: [ok("timing.lap-number", 3), ok("session.session-type", "race")],
      };
      engine.consume({
        streamId: "stream", sessionId: "1", timelineEpoch: 12, sourceSequence: 7, sessionTimeMs: 7000,
        context: { simulator: "acc", sessionActive: true, formation: false, caution: false, pit: false, spectating: false },
        semanticFrame, events: [triggerEvent],
      } as never);
      const callouts = emitted.filter((message) => typeof message === "object" && message !== null && "type" in message && message.type === "live-engineer-callout");
      expect(callouts.length > 0, variant).toBe(!SINGLE_BATCH_SILENT_VARIANTS.has(variant));
    }
  });
});
