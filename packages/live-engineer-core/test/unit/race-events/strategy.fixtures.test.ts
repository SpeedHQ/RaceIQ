import { describe, expect, test } from "bun:test";
import { createPreviousValueState } from "@raceiq/live-engineer-core/race-events/common";
import type { RaceEventDraftV1, RaceEventDetectFunction } from "@raceiq/live-engineer-core/race-events/contracts";
import { RaceEventFrame } from "../../../src/race-events/frame";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import { familyTrigger } from "../../../src/race-events/dispatch";
import type { PreviousValueState } from "../../../src/race-events/common";
const noEvents: RaceEventDetectFunction<PreviousValueState> = () => null;
const triggerBattery = noEvents;
const triggerFuel = familyTrigger("Fuel");
const triggerPitStops = familyTrigger("PitStops");
const triggerPushNow = familyTrigger("PushNow");
const triggerStrategy = familyTrigger("Strategy");

type Game = LiveResolvedSemanticFrame["simulator"];
const GAMES: readonly Game[] = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2", "gt7"];
const LAPS_ONLY: readonly Game[] = ["f1-2025", "fm-2023"];
const VOLUME: readonly Game[] = GAMES.filter((game) => !LAPS_ONLY.includes(game));
const lapsOnly = (game: Game) => LAPS_ONLY.includes(game);
const REFUELLING: readonly Game[] = GAMES.filter((game) => game !== "f1-2025");

const value = (semanticId: string, current: unknown): ResolvedValue<unknown> => ({ semanticId, value: current, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh", confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 }, provenance: {} as ResolvedValue<unknown>["provenance"], schemaVersion: "test", limitations: [] });

const detector = (trigger: RaceEventDetectFunction<ReturnType<typeof createPreviousValueState>>, simulator: Game, defaults: Record<string, unknown>, stepMs = 1000) => {
  const state = createPreviousValueState();
  let sequence = 0;
  return {
    consume(changes: Record<string, unknown> = {}, distanceToPitEntryM?: number): RaceEventDraftV1[] {
      const entries = Object.entries({ ...defaults, ...changes }).filter(([, current]) => current !== undefined);
      const source: LiveResolvedSemanticFrame = { simulator, sessionId: 1, streamId: "strategy-fixtures", sequence: sequence++, observedAt: { domain: "wall-clock", milliseconds: 0 }, ids: entries.map(([id]) => id), values: entries.map(([id, current]) => value(id, current)) } as LiveResolvedSemanticFrame;
      const projected = new RaceEventFrame(source);
      const context = projected.context();
      if (distanceToPitEntryM !== undefined) context.distanceToPitEntryM = distanceToPitEntryM;
      const result = trigger({ frame: projected, context, sessionTimeMs: sequence * stepMs }, state);
      return result === null ? [] : "eventKey" in result ? [result] : [...result];
    },
  };
};

const fuelInputs = (game: Game, laps: number, lap?: number): Record<string, unknown> => ({
  ...(lapsOnly(game) ? { "fuel.laps-remaining": laps } : { "fuel.remaining-volume": Math.round(laps * 10), "fuel.fuel-per-lap": 10 }),
  ...(lap === undefined ? {} : { "timing.lap-number": lap }),
});
const fuelEvidence = (game: Game) => lapsOnly(game) ? ["fuel.laps-remaining"] : ["fuel.remaining-volume", "fuel.fuel-per-lap"];
const fuelPayload = (game: Game, laps: number) => lapsOnly(game)
  ? { remainingLaps: laps }
  : { remainingLaps: Math.round(laps * 10) / 10, remainingVolume: Math.round(laps * 10), fuelPerLap: 10 };
const fuelDraft = (game: Game, eventKey: "fuel-low" | "fuel-critical", laps: number): RaceEventDraftV1 =>
  ({ eventKey, payload: fuelPayload(game, laps), evidenceSemanticIds: fuelEvidence(game) } as RaceEventDraftV1);
const EVO_FUEL_STEP_MS = 4000;
const fuel = (game: Game) => {
  if (game !== "ac-evo") return detector(triggerFuel, game, {});
  const held = detector(triggerFuel, game, {}, EVO_FUEL_STEP_MS);
  return { consume: (changes: Record<string, unknown> = {}): RaceEventDraftV1[] => [...held.consume(changes), ...held.consume(changes)] };
};

const FUEL_NO_DATA: readonly Game[] = ["gt7"];
const fired = (game: Game, fire: RaceEventDraftV1): RaceEventDraftV1[] => (FUEL_NO_DATA.includes(game) ? [] : [fire]);

describe("fuel warning: fuel-low", () => {
  for (const game of REFUELLING) {
    test(`${game} fuel-low: fires once when fuel drops below 2 laps`, () => {
      const d = fuel(game);
      expect(d.consume(fuelInputs(game, 3))).toEqual([]);
      expect(d.consume(fuelInputs(game, 2))).toEqual([]);
      expect(d.consume(fuelInputs(game, 1.9))).toEqual(fired(game, fuelDraft(game, "fuel-low", 1.9)));
      expect(d.consume(fuelInputs(game, 1.8))).toEqual([]);
      expect(d.consume(fuelInputs(game, 1))).toEqual([]);
    });
    test(`${game} fuel-low: stays silent at exactly 2 laps and above`, () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3));
      expect(d.consume(fuelInputs(game, 2))).toEqual([]);
      expect(d.consume(fuelInputs(game, 2.5))).toEqual([]);
    });
    test(`${game} fuel-low: re-arms after refuel back to 2 laps or more`, () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3));
      expect(d.consume(fuelInputs(game, 1.5))).toEqual(fired(game, fuelDraft(game, "fuel-low", 1.5)));
      expect(d.consume(fuelInputs(game, 1.4))).toEqual([]);
      expect(d.consume(fuelInputs(game, 3))).toEqual([]);
      expect(d.consume(fuelInputs(game, 1.5))).toEqual(fired(game, fuelDraft(game, "fuel-low", 1.5)));
    });
    test(`${game} fuel-low: a refuel that stays below 2 laps does not re-arm`, () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3));
      d.consume(fuelInputs(game, 1.5));
      expect(d.consume(fuelInputs(game, 1.9))).toEqual([]);
      expect(d.consume(fuelInputs(game, 1.2))).toEqual([]);
    });
  }
});

describe("fuel warning: fuel-critical", () => {
  for (const game of REFUELLING) {
    test(`${game} fuel-critical: fires once below 1 lap of fuel, re-arms after refuel to 2 laps`, () => {
      const d = fuel(game);
      expect(d.consume(fuelInputs(game, 3))).toEqual([]);
      expect(d.consume(fuelInputs(game, 0.9))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.9)));
      expect(d.consume(fuelInputs(game, 0.8))).toEqual([]);
      expect(d.consume(fuelInputs(game, 1.5))).toEqual([]);
      expect(d.consume(fuelInputs(game, 0.5))).toEqual([]);
      expect(d.consume(fuelInputs(game, 3))).toEqual([]);
      expect(d.consume(fuelInputs(game, 0.5))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.5)));
    });
    test(`${game} fuel-critical: exactly 1 lap is fuel-low, not critical`, () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3));
      expect(d.consume(fuelInputs(game, 1))).toEqual(fired(game, fuelDraft(game, "fuel-low", 1)));
    });
    test(`${game} fuel-critical: after fuel-low, dropping below 1 lap still fires critical`, () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3));
      expect(d.consume(fuelInputs(game, 1.5))).toEqual(fired(game, fuelDraft(game, "fuel-low", 1.5)));
      expect(d.consume(fuelInputs(game, 0.9))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.9)));
      expect(d.consume(fuelInputs(game, 0.8))).toEqual([]);
    });
    test(`${game} fuel-critical: critical jump from 3 laps suppresses the later fuel-low`, () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3));
      expect(d.consume(fuelInputs(game, 0.9))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.9)));
      expect(d.consume(fuelInputs(game, 1.5))).toEqual([]);
    });
  }
});

describe("fuel warning: baseline and invalid input", () => {
  test("f1-2025 has no refuelling: fuel warnings never fire, however low the fuel", () => {
    const d = fuel("f1-2025");
    for (const laps of [3, 1.9, 0.9, 0.5]) expect(d.consume(fuelInputs("f1-2025", laps))).toEqual([]);
  });

  test("ac-evo interrupted settling requires a fresh full settling period", () => {
    const d = detector(triggerFuel, "ac-evo", {}, 1000);
    expect(d.consume({ "fuel.remaining-volume": 15 })).toEqual([]);
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual([]);
    expect(d.consume({ "fuel.remaining-volume": 15 })).toEqual([]);
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual([]);
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual([]);
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual([]);
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual(fired("ac-evo", fuelDraft("ac-evo", "fuel-low", 1.5)));
  });
  test("ac-evo refuel clears latches and requires a fresh full settling period", () => {
    const d = detector(triggerFuel, "ac-evo", {}, 1000);
    d.consume(fuelInputs("ac-evo", 3));
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual([]);
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual([]);
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual([]);
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual(fired("ac-evo", fuelDraft("ac-evo", "fuel-low", 1.5)));
    expect(d.consume(fuelInputs("ac-evo", 3))).toEqual([]);
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual([]);
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual([]);
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual([]);
    expect(d.consume(fuelInputs("ac-evo", 1.5))).toEqual(fired("ac-evo", fuelDraft("ac-evo", "fuel-low", 1.5)));
  });
  for (const game of LAPS_ONLY.filter((game) => REFUELLING.includes(game))) {
    test(`${game} fuel baseline: first frame never fires, even at 0.5 laps; the second low frame fires critical`, () => {
      const d = fuel(game);
      expect(d.consume(fuelInputs(game, 0.5))).toEqual([]);
      expect(d.consume(fuelInputs(game, 0.5))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.5)));
    });
    test(`${game} fuel baseline: missing laps-remaining returns silence without disarming`, () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3));
      expect(d.consume({})).toEqual([]);
      expect(d.consume(fuelInputs(game, 1.5))).toEqual(fired(game, fuelDraft(game, "fuel-low", 1.5)));
    });
  }
  for (const game of VOLUME) {
    test(`${game} fuel baseline: starting at 1.5 laps latches low, so only dropping below 1 lap fires`, () => {
      const d = fuel(game);
      expect(d.consume(fuelInputs(game, 1.5))).toEqual([]);
      expect(d.consume(fuelInputs(game, 1.2))).toEqual([]);
      expect(d.consume(fuelInputs(game, 0.5))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.5)));
    });
    test(`${game} fuel baseline: starting below 1 lap latches critical and stays silent`, () => {
      const d = fuel(game);
      expect(d.consume(fuelInputs(game, 0.5))).toEqual([]);
      expect(d.consume(fuelInputs(game, 0.4))).toEqual([]);
    });
    test(`${game} fuel baseline: late-arriving estimate below 2 laps fires low once`, () => {
      const d = fuel(game);
      expect(d.consume({ "fuel.remaining-volume": 15 })).toEqual([]);
      expect(d.consume(fuelInputs(game, 1.5))).toEqual(fired(game, fuelDraft(game, "fuel-low", 1.5)));
      expect(d.consume(fuelInputs(game, 1.4))).toEqual([]);
    });
    test(`${game} fuel baseline: late-arriving estimate below 1 lap fires only critical`, () => {
      const d = fuel(game);
      expect(d.consume({ "fuel.remaining-volume": 5 })).toEqual([]);
      expect(d.consume(fuelInputs(game, 0.5))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.5)));
      expect(d.consume(fuelInputs(game, 0.4))).toEqual([]);
    });
    test(`${game} fuel baseline: temporary missing estimate preserves latches through recovery`, () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3));
      expect(d.consume(fuelInputs(game, 1.5))).toEqual(fired(game, fuelDraft(game, "fuel-low", 1.5)));
      expect(d.consume({ "fuel.remaining-volume": 15 })).toEqual([]);
      expect(d.consume(fuelInputs(game, 1.2))).toEqual([]);
      expect(d.consume(fuelInputs(game, 0.9))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.9)));
    });
    test(`${game} fuel baseline: fuel-per-lap of 0 preserves the baseline for the next reliable estimate`, () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3));
      expect(d.consume({ "fuel.remaining-volume": 15, "fuel.fuel-per-lap": 0 })).toEqual([]);
      expect(d.consume(fuelInputs(game, 1.5))).toEqual(fired(game, fuelDraft(game, "fuel-low", 1.5)));
      expect(d.consume(fuelInputs(game, 0.9))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.9)));
    });
    test(`${game} fuel baseline: missing estimate during refuel preserves latches until recovery`, () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3));
      expect(d.consume(fuelInputs(game, 0.9))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.9)));
      expect(d.consume({ "fuel.remaining-volume": 30 })).toEqual([]);
      expect(d.consume(fuelInputs(game, 0.9))).toEqual([]);
      expect(d.consume({ "fuel.remaining-volume": 30 })).toEqual([]);
      expect(d.consume(fuelInputs(game, 3))).toEqual([]);
      expect(d.consume(fuelInputs(game, 0.9))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.9)));
    });
    test(`${game} fuel baseline: negative volume disarms and the next valid frame re-baselines`, () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3));
      expect(d.consume({ "fuel.remaining-volume": 15 })).toEqual([]);
      expect(d.consume(fuelInputs(game, 1.5))).toEqual(fired(game, fuelDraft(game, "fuel-low", 1.5)));
      expect(d.consume({ "fuel.remaining-volume": -1, "fuel.fuel-per-lap": 10 })).toEqual([]);
      expect(d.consume(fuelInputs(game, 1.5))).toEqual([]);
      expect(d.consume(fuelInputs(game, 0.5))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.5)));
    });
    test(`${game} fuel baseline: zero volume on load silences and re-baselines on the next positive reading`, () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3));
      expect(d.consume({ "fuel.remaining-volume": 0, "fuel.fuel-per-lap": 10 })).toEqual([]);
      expect(d.consume({ "fuel.remaining-volume": 0, "fuel.fuel-per-lap": 10 })).toEqual([]);
      expect(d.consume(fuelInputs(game, 3))).toEqual([]);
      expect(d.consume(fuelInputs(game, 1.5))).toEqual(fired(game, fuelDraft(game, "fuel-low", 1.5)));
    });
  }
});

describe("fuel warning: pit-this-lap (fm-2023 only)", () => {
  const critical = (game: Game, lap: number, pit = false) => ({ ...fuelInputs(game, 0.9, lap), ...(pit ? { "race.pit-status": "pit" } : {}) });
  for (const game of REFUELLING) {
    const draft = (lap: number): RaceEventDraftV1 => ({ eventKey: "pit-this-lap", payload: { lap, remainingLaps: fuelPayload(game, 0.9).remainingLaps }, evidenceSemanticIds: [...fuelEvidence(game), "timing.lap-number"] } as RaceEventDraftV1);
    if (game === "fm-2023") {
      test("fm-2023 pit-this-lap: fires on the next start-finish crossing after fuel-critical, once", () => {
        const d = fuel(game);
        d.consume(fuelInputs(game, 3, 5));
        expect(d.consume(critical(game, 5))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.9)));
        expect(d.consume(critical(game, 5))).toEqual([]);
        expect(d.consume(critical(game, 6))).toEqual([draft(6)]);
        expect(d.consume(critical(game, 6))).toEqual([]);
        expect(d.consume(critical(game, 7))).toEqual([]);
      });
      test("fm-2023 pit-this-lap: silent when the lap jumps by more than 1 after critical", () => {
        const d = fuel(game);
        d.consume(fuelInputs(game, 3, 5));
        d.consume(critical(game, 5));
        expect(d.consume(critical(game, 7))).toEqual([]);
        expect(d.consume(critical(game, 8))).toEqual([]);
      });
      test("fm-2023 pit-this-lap: silent when fuel recovers to 1 lap or more before the crossing", () => {
        const d = fuel(game);
        d.consume(fuelInputs(game, 3, 5));
        d.consume(critical(game, 5));
        expect(d.consume(fuelInputs(game, 1, 5))).toEqual([]);
        expect(d.consume(fuelInputs(game, 1, 6))).toEqual([]);
      });
      test("fm-2023 pit-this-lap: silent when critical fired while in the pit lane", () => {
        const d = fuel(game);
        d.consume(fuelInputs(game, 3, 5));
        expect(d.consume(critical(game, 5, true))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.9)));
        expect(d.consume(critical(game, 6, true))).toEqual([]);
        expect(d.consume(critical(game, 6))).toEqual([]);
      });
      test("fm-2023 pit-this-lap: silent when entering the pit lane before the crossing", () => {
        const d = fuel(game);
        d.consume(fuelInputs(game, 3, 5));
        d.consume(critical(game, 5));
        expect(d.consume(critical(game, 5, true))).toEqual([]);
        expect(d.consume(critical(game, 6))).toEqual([]);
      });
      test("fm-2023 pit-this-lap: silent when critical fired without a lap number", () => {
        const d = fuel(game);
        d.consume(fuelInputs(game, 3, 5));
        expect(d.consume(fuelInputs(game, 0.9))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.9)));
        expect(d.consume(critical(game, 6))).toEqual([]);
      });
      test("fm-2023 pit-this-lap: re-arms after refuel to 2 laps (critical, crossing, fires again)", () => {
        const d = fuel(game);
        d.consume(fuelInputs(game, 3, 5));
        d.consume(critical(game, 5));
        expect(d.consume(critical(game, 6))).toEqual([draft(6)]);
        d.consume(fuelInputs(game, 3, 7));
        expect(d.consume(critical(game, 8))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.9)));
        expect(d.consume(critical(game, 9))).toEqual([draft(9)]);
      });
    } else {
      test(`${game} pit-this-lap: never fires after fuel-critical and a lap crossing`, () => {
        const d = fuel(game);
        d.consume(fuelInputs(game, 3, 5));
        expect(d.consume(critical(game, 5))).toEqual(fired(game, fuelDraft(game, "fuel-critical", 0.9)));
        expect(d.consume(critical(game, 6))).toEqual([]);
        expect(d.consume(critical(game, 7))).toEqual([]);
      });
    }
  }
});

describe("fuel warning: pit-pit-pit (fm-2023 only, 200 m window to pit entry)", () => {
  const critical = (game: Game, lap: number) => fuelInputs(game, 0.9, lap);
  for (const game of GAMES) {
    const pitDraft = (distance: number): RaceEventDraftV1 => ({ eventKey: "pit-pit-pit", payload: { distanceToPitEntryM: distance, remainingLaps: fuelPayload(game, 0.9).remainingLaps }, evidenceSemanticIds: [...fuelEvidence(game), "timing.distance-traveled"] } as RaceEventDraftV1);
    const primed = () => {
      const d = fuel(game);
      d.consume(fuelInputs(game, 3, 5));
      d.consume(critical(game, 5));
      d.consume(critical(game, 6));
      return d;
    };
    if (game === "fm-2023") {
      test("fm-2023 pit-pit-pit: fires once at 200 m or less from pit entry on the advised lap", () => {
        const d = primed();
        expect(d.consume(critical(game, 6), 201)).toEqual([]);
        expect(d.consume(critical(game, 6), 200)).toEqual([pitDraft(200)]);
        expect(d.consume(critical(game, 6), 150)).toEqual([]);
      });
      test("fm-2023 pit-pit-pit: fires at 0.5 m but a distance of exactly 0 spends the advice silently", () => {
        const d = primed();
        expect(d.consume(critical(game, 6), 0.5)).toEqual([pitDraft(0.5)]);
        const e = primed();
        expect(e.consume(critical(game, 6), 0)).toEqual([]);
        expect(e.consume(critical(game, 6), 100)).toEqual([]);
      });
      test("fm-2023 pit-pit-pit: silent without a distance, and when the lap number changes", () => {
        const d = primed();
        expect(d.consume(critical(game, 6))).toEqual([]);
        expect(d.consume(critical(game, 7), 100)).toEqual([]);
        expect(d.consume(critical(game, 6), 100)).toEqual([]);
      });
      test("fm-2023 pit-pit-pit: silent when the car is in the pit lane", () => {
        const d = primed();
        expect(d.consume({ ...critical(game, 6), "race.pit-status": "pit" }, 100)).toEqual([]);
        expect(d.consume(critical(game, 6), 100)).toEqual([]);
      });
      test("fm-2023 pit-pit-pit: silent when fuel recovers to 1 lap or more before pit entry", () => {
        const d = primed();
        expect(d.consume(fuelInputs(game, 1.2, 6), 100)).toEqual([]);
        expect(d.consume(critical(game, 6), 100)).toEqual([]);
      });
    } else {
      test(`${game} pit-pit-pit: never fires within 200 m of pit entry after critical and a lap crossing`, () => {
        const d = primed();
        expect(d.consume(critical(game, 6), 100)).toEqual([]);
      });
    }
  }
});

describe("fuel warning: lap-number freshness", () => {
  test("fm-2023 pit-this-lap: stale lap number counts as missing and clears the pending advice", () => {
    const d = detector(triggerFuel, "fm-2023", {});
    d.consume(fuelInputs("fm-2023", 3, 5));
    d.consume(fuelInputs("fm-2023", 0.9, 5));
    expect(d.consume(fuelInputs("fm-2023", 0.9))).toEqual([]);
    expect(d.consume(fuelInputs("fm-2023", 0.9, 6))).toEqual([]);
  });
});

const PIT_LANE_NO_DATA: readonly Game[] = ["fm-2023", "lmu", "ams2", "gt7"];

describe("pit lane: pit-entry and pit-exit", () => {
  for (const game of GAMES) {
    const fired = (fire: RaceEventDraftV1): RaceEventDraftV1[] => (PIT_LANE_NO_DATA.includes(game) ? [] : [fire]);
    const pitId = game === "iracing" ? "race.on-pit-road" : "race.pit-status";
    const draft = (eventKey: "pit-entry" | "pit-exit", status: string): RaceEventDraftV1 => ({ eventKey, payload: { status }, evidenceSemanticIds: [pitId] } as RaceEventDraftV1);
    const status = (current: unknown) => ({ [pitId]: current });
    test(`${game} pit-entry: fires when pit-status changes from out to pit, then pit-exit on return, once each`, () => {
      const d = detector(triggerPitStops, game, {});
      expect(d.consume(status("out"))).toEqual([]);
      expect(d.consume(status("out"))).toEqual([]);
      expect(d.consume(status("pit"))).toEqual(fired(draft("pit-entry", "in-pit")));
      expect(d.consume(status("pit"))).toEqual([]);
      expect(d.consume(status("out"))).toEqual(fired(draft("pit-exit", "out-of-pit")));
      expect(d.consume(status("out"))).toEqual([]);
    });
    test(`${game} pit-entry: the first frame only baselines, even when already in the pit`, () => {
      const d = detector(triggerPitStops, game, {});
      expect(d.consume(status("pit"))).toEqual([]);
      expect(d.consume(status("pit"))).toEqual([]);
      expect(d.consume(status("out"))).toEqual(fired(draft("pit-exit", "out-of-pit")));
    });
    test(`${game} pit-entry: accepts true, 1, in-pit, pit_lane, in_pit and pit-stall as in-pit values`, () => {
      for (const entry of [true, 1, "in-pit", "pit_lane", "in_pit", "pit-stall"]) {
        const d = detector(triggerPitStops, game, {});
        d.consume(status("out"));
        expect(d.consume(status(entry))).toEqual(fired(draft("pit-entry", "in-pit")));
      }
    });
    test(`${game} pit-entry: silent for a change between two out-of-pit values and between two in-pit values`, () => {
      const d = detector(triggerPitStops, game, {});
      d.consume(status("out"));
      expect(d.consume(status("track"))).toEqual([]);
      expect(d.consume(status(false))).toEqual([]);
      expect(d.consume(status("pit"))).toEqual(fired(draft("pit-entry", "in-pit")));
      expect(d.consume(status("pit_lane"))).toEqual([]);
      expect(d.consume(status(true))).toEqual([]);
    });
    test(`${game} pit-entry: a missing pit-status frame is silent and rebaselines to nothing`, () => {
      const d = detector(triggerPitStops, game, {});
      d.consume(status("out"));
      expect(d.consume({})).toEqual([]);
      expect(d.consume(status("pit"))).toEqual([]);
      expect(d.consume(status("out"))).toEqual(fired(draft("pit-exit", "out-of-pit")));
    });
  }
});

describe("battery", () => {
  for (const game of GAMES) {
    test(`${game} battery: never fires, no packet exposes traction state of charge`, () => {
      const d = detector(triggerBattery, game, {});
      expect(d.consume({ "race.pit-status": "out" })).toEqual([]);
      expect(d.consume({ "race.pit-status": "pit", "fuel.remaining-volume": 0 })).toEqual([]);
    });
  }
});

const STRATEGY_GAMES: readonly Game[] = ["acc", "ac-evo"];
const accRace = { "session.session-type": "race", "session.session-state": 5, "race.is-race-on": true, "timing.session-time-remain": 600, "timing.last-lap": 100, "fuel.remaining-volume": 100, "fuel.fuel-per-lap": 10 };
const evoTimedRace = { "session.session-type": "race", "race.is-race-on": true, "race.is-timed-race": true, "timing.session-time-left-ms": 600_000, "timing.last-lap": 100, "fuel.remaining-volume": 100, "fuel.fuel-per-lap": 10 };
const evoLapRace = { "session.session-type": "race", "race.is-race-on": true, "race.is-timed-race": false, "timing.total-laps": 20, "timing.lap-number": 18, "fuel.remaining-volume": 100, "fuel.fuel-per-lap": 10 };
const ACC_EVIDENCE = ["timing.session-time-remain", "timing.last-lap", "fuel.remaining-volume", "fuel.fuel-per-lap"];
const EVO_TIMED_EVIDENCE = ["race.is-timed-race", "timing.session-time-left-ms", "timing.last-lap", "fuel.remaining-volume", "fuel.fuel-per-lap"];
const EVO_LAP_EVIDENCE = ["race.is-timed-race", "timing.total-laps", "timing.lap-number", "fuel.remaining-volume", "fuel.fuel-per-lap"];
const fuelLapsInput = (laps: number): Record<string, unknown> => ({ "fuel.remaining-volume": Math.round(laps * 10) });
const strategyDraft = (eventKey: string, payload: Record<string, unknown>, evidenceSemanticIds: readonly string[]) => ({ eventKey, payload, evidenceSemanticIds }) as RaceEventDraftV1;
const SCENARIOS = {
  acc: { game: "acc" as Game, base: accRace, evidence: ACC_EVIDENCE, basis: "timed", remaining: 7 },
  "evo-timed": { game: "ac-evo" as Game, base: evoTimedRace, evidence: EVO_TIMED_EVIDENCE, basis: "timed", remaining: 7 },
  "evo-lap": { game: "ac-evo" as Game, base: evoLapRace, evidence: EVO_LAP_EVIDENCE, basis: "laps", remaining: 3 },
} as const;

describe("fuel to finish: fuel-save-required and fuel-to-finish", () => {
  for (const [name, s] of Object.entries(SCENARIOS) as [keyof typeof SCENARIOS, (typeof SCENARIOS)[keyof typeof SCENARIOS]][]) {
    const payload = (fuelLaps: number) => ({ basis: s.basis, estimatedRaceLapsRemaining: s.remaining, fuelLapsRemaining: fuelLaps, reserveLaps: fuelLaps - s.remaining });
    const save = (fuelLaps: number) => strategyDraft("fuel-save-required", payload(fuelLaps), s.evidence);
    const finish = (fuelLaps: number) => strategyDraft("fuel-to-finish", payload(fuelLaps), s.evidence);
    const input = (laps: number) => fuelLapsInput(laps);
    test(`${s.game} ${name} fuel-save-required: fires once when fuel laps fall more than 0 laps short of the finish`, () => {
      const d = detector(triggerStrategy, s.game, s.base);
      expect(d.consume(input(10))).toEqual([]);
      expect(d.consume(input(s.remaining - 0.5))).toEqual([save(s.remaining - 0.5)]);
      expect(d.consume(input(s.remaining - 1))).toEqual([]);
    });
    test(`${s.game} ${name} fuel-save-required: silent with exactly 0 reserve laps`, () => {
      const d = detector(triggerStrategy, s.game, s.base);
      d.consume(input(10));
      expect(d.consume(input(s.remaining))).toEqual([]);
    });
    test(`${s.game} ${name} fuel-to-finish: fires at 0.5 reserve laps after a shortfall, not at 0.4, once`, () => {
      const d = detector(triggerStrategy, s.game, s.base);
      d.consume(input(10));
      d.consume(input(s.remaining - 1));
      expect(d.consume(input(s.remaining + 0.4))).toEqual([]);
      expect(d.consume(input(s.remaining + 0))).toEqual([]);
      expect(d.consume(input(s.remaining + 0.5))).toEqual([finish(s.remaining + 0.5)]);
      expect(d.consume(input(s.remaining + 3))).toEqual([]);
    });
    test(`${s.game} ${name} fuel-save-required: re-arms after recovering, and fires again on the next shortfall`, () => {
      const d = detector(triggerStrategy, s.game, s.base);
      d.consume(input(10));
      expect(d.consume(input(s.remaining - 1))).toEqual([save(s.remaining - 1)]);
      expect(d.consume(input(10))).toEqual([finish(10)]);
      expect(d.consume(input(s.remaining - 1))).toEqual([save(s.remaining - 1)]);
    });
    test(`${s.game} ${name} fuel-save-required: starting short warns once, fuel-to-finish then fires on recovery`, () => {
      const d = detector(triggerStrategy, s.game, s.base);
      expect(d.consume(input(s.remaining - 1))).toEqual([save(s.remaining - 1)]);
      expect(d.consume(input(s.remaining - 1))).toEqual([]);
      expect(d.consume(input(10))).toEqual([finish(10)]);
    });
    for (const other of GAMES.filter((g) => g !== s.game && !(s.game === "acc" && g === "ac-evo") && !(s.game === "ac-evo" && g === "acc"))) {
      test(`${other} fuel-save-required: same ${name} inputs stay silent, only acc and ac-evo run the finish projection`, () => {
        const d = detector(triggerStrategy, other, s.base);
        expect(d.consume(input(10))).toEqual([]);
        expect(d.consume(input(s.remaining - 1))).toEqual([]);
        expect(d.consume(input(10))).toEqual([]);
      });
    }
  }
  test("ac-evo timed fuel-save-required: projection adds one lap because the race ends at the next line crossing", () => {
    const d = detector(triggerStrategy, "ac-evo", evoTimedRace);
    d.consume({ "fuel.remaining-volume": 100 });
    expect(d.consume({ "timing.session-time-left-ms": 250_000, "timing.last-lap": 100, "fuel.remaining-volume": 30 })).toEqual([
      strategyDraft("fuel-save-required", { basis: "timed", estimatedRaceLapsRemaining: 3.5, fuelLapsRemaining: 3, reserveLaps: -0.5 }, EVO_TIMED_EVIDENCE),
    ]);
  });
});

describe("fuel to finish: strategy gates", () => {
  const shortAfterBaseline = (game: Game, base: Record<string, unknown>, changes: Record<string, unknown>) => {
    const d = detector(triggerStrategy, game, base);
    d.consume();
    return d.consume({ ...(game === "acc" ? { "fuel.remaining-volume": 60 } : { "fuel.remaining-volume": 10 }), ...changes });
  };
  const gated: [string, Game, Record<string, unknown>, Record<string, unknown>][] = [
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
  ];
  for (const [name, game, base, changes] of gated) {
    test(`${name}: strategy stays silent while the race is not running`, () => {
      expect(shortAfterBaseline(game, base, changes)).toEqual([]);
    });
  }
  test("acc without a session-state still counts as running", () => {
    const d = detector(triggerStrategy, "acc", { ...accRace, "session.session-state": undefined });
    d.consume();
    expect(d.consume({ "fuel.remaining-volume": 60 })).toHaveLength(1);
  });
  test("acc strategy: a shortfall found on return to the running state is called", () => {
    const d = detector(triggerStrategy, "acc", accRace);
    d.consume();
    d.consume({ "race.is-race-on": false });
    expect(d.consume({ "fuel.remaining-volume": 60 })).toMatchObject([{ eventKey: "fuel-save-required" }]);
    expect(d.consume({ "fuel.remaining-volume": 100 })).toEqual([
      strategyDraft("fuel-to-finish", { basis: "timed", estimatedRaceLapsRemaining: 7, fuelLapsRemaining: 10, reserveLaps: 3 }, ACC_EVIDENCE),
    ]);
  });
  const unusable: [string, Game, Record<string, unknown>, Record<string, unknown>][] = [
    ["acc session time of 0", "acc", accRace, { "timing.session-time-remain": 0 }],
    ["acc last lap of 0", "acc", accRace, { "timing.last-lap": 0 }],
    ["acc fuel-per-lap of 0", "acc", accRace, { "fuel.fuel-per-lap": 0 }],
    ["ac-evo with unknown timed-race flag", "ac-evo", evoTimedRace, { "race.is-timed-race": undefined }],
    ["ac-evo lap race with lap past total", "ac-evo", evoLapRace, { "timing.lap-number": 21 }],
    ["ac-evo lap race with fractional total", "ac-evo", evoLapRace, { "timing.total-laps": 20.5 }],
    ["ac-evo timed race with last lap of 0", "ac-evo", evoTimedRace, { "timing.last-lap": 0 }],
    ["ac-evo negative fuel laps", "ac-evo", evoTimedRace, { "fuel.remaining-volume": -10 }],
  ];
  for (const [name, game, base, changes] of unusable) {
    test(`${name}: projection is unavailable so strategy stays silent`, () => {
      expect(shortAfterBaseline(game, base, changes)).toEqual([]);
    });
  }
});

describe("push now", () => {
  const timeInput = (name: "acc" | "evo-timed", seconds: number) => name === "acc" ? { "timing.session-time-remain": seconds } : { "timing.session-time-left-ms": seconds * 1000 };
  for (const name of ["acc", "evo-timed"] as const) {
    const s = SCENARIOS[name];
    const draftFor = (remaining: number, fuelLaps: number) => strategyDraft("push-now", { reason: "fuel-backed-finish", basis: "timed", estimatedRaceLapsRemaining: remaining, fuelLapsRemaining: fuelLaps, reserveLaps: fuelLaps - remaining }, s.evidence);
    test(`${s.game} ${name} push-now: fires once when the final-push window opens at 2 last-laps of time left with fuel to spare`, () => {
      const d = detector(triggerPushNow, s.game, s.base);
      expect(d.consume(timeInput(name, 201))).toEqual([]);
      expect(d.consume(timeInput(name, 201))).toEqual([]);
      expect(d.consume(timeInput(name, 200))).toEqual([draftFor(3, 10)]);
      expect(d.consume(timeInput(name, 199))).toEqual([]);
      expect(d.consume(timeInput(name, 150))).toEqual([]);
    });
    test(`${s.game} ${name} push-now: silent just outside the window (201 s with a 100 s last lap)`, () => {
      const d = detector(triggerPushNow, s.game, s.base);
      d.consume(timeInput(name, 300));
      expect(d.consume(timeInput(name, 201))).toEqual([]);
    });
    test(`${s.game} ${name} push-now: needs 0.5 reserve laps, fires at 0.5 and not below`, () => {
      const short = detector(triggerPushNow, s.game, { ...s.base, ...timeInput(name, 201) });
      short.consume(fuelLapsInput(3.4));
      expect(short.consume({ ...timeInput(name, 200), ...fuelLapsInput(3.4) })).toEqual([]);
      const enough = detector(triggerPushNow, s.game, { ...s.base, ...timeInput(name, 201) });
      enough.consume(fuelLapsInput(3.5));
      expect(enough.consume({ ...timeInput(name, 200), ...fuelLapsInput(3.5) })).toEqual([draftFor(3, 3.5)]);
    });
    test(`${s.game} ${name} push-now: starting inside the window only baselines and never fires`, () => {
      const d = detector(triggerPushNow, s.game, { ...s.base, ...timeInput(name, 150) });
      expect(d.consume()).toEqual([]);
      expect(d.consume(timeInput(name, 140))).toEqual([]);
    });
    test(`${s.game} ${name} push-now: re-arms after the window closes and opens again`, () => {
      const d = detector(triggerPushNow, s.game, s.base);
      d.consume(timeInput(name, 201));
      expect(d.consume(timeInput(name, 200))).toEqual([draftFor(3, 10)]);
      expect(d.consume(timeInput(name, 250))).toEqual([]);
      expect(d.consume(timeInput(name, 200))).toEqual([draftFor(3, 10)]);
    });
    test(`${s.game} ${name} push-now: a fuel shortfall inside the window does not re-announce`, () => {
      const d = detector(triggerPushNow, s.game, s.base);
      d.consume(timeInput(name, 201));
      d.consume(timeInput(name, 200));
      expect(d.consume({ ...timeInput(name, 190), ...fuelLapsInput(2) })).toEqual([]);
      expect(d.consume({ ...timeInput(name, 180), ...fuelLapsInput(10) })).toEqual([]);
    });
    for (const other of GAMES.filter((g) => g !== s.game && g !== "acc" && g !== "ac-evo")) {
      test(`${other} push-now: same ${name} inputs stay silent, only acc and ac-evo run the finish projection`, () => {
        const d = detector(triggerPushNow, other, s.base);
        expect(d.consume(timeInput(name, 201))).toEqual([]);
        expect(d.consume(timeInput(name, 200))).toEqual([]);
      });
    }
  }
  test("ac-evo lap race push-now: fires when 2 race laps remain with fuel to spare, silent at 3 laps remaining", () => {
    const s = SCENARIOS["evo-lap"];
    const d = detector(triggerPushNow, "ac-evo", { ...s.base, "fuel.remaining-volume": 30 });
    expect(d.consume({ "timing.lap-number": 17 })).toEqual([]);
    expect(d.consume({ "timing.lap-number": 18 })).toEqual([]);
    expect(d.consume({ "timing.lap-number": 19 })).toEqual([
      strategyDraft("push-now", { reason: "fuel-backed-finish", basis: "laps", estimatedRaceLapsRemaining: 2, fuelLapsRemaining: 3, reserveLaps: 1 }, EVO_LAP_EVIDENCE),
    ]);
    expect(d.consume({ "timing.lap-number": 19 })).toEqual([]);
    expect(d.consume({ "timing.lap-number": 20 })).toEqual([]);
  });
  for (const game of STRATEGY_GAMES) {
    test(`${game} push-now: stays silent while the race is not running`, () => {
      const base = game === "acc" ? { ...accRace, "timing.session-time-remain": 201 } : { ...evoTimedRace, "timing.session-time-left-ms": 201_000 };
      const d = detector(triggerPushNow, game, base);
      d.consume();
      const window = game === "acc" ? { "timing.session-time-remain": 200 } : { "timing.session-time-left-ms": 200_000 };
      expect(d.consume({ ...window, "race.pit-status": "pit" })).toEqual([]);
    });
  }
});
