import { describe, expect, test } from "bun:test";
import type { FourWheels } from "@raceiq/shared/racing/live/strategy";
import type { WetnessBucket } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import {
  fitPaceCells,
  fitPitTimeModel,
  paceModelLapSeconds,
  type PaceFitLap,
  type PitFitStop,
  type PitTimeSettings,
} from "@raceiq/race-strategy-core/server/pace-evidence";

const NOW = new Date("2026-06-01T00:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const DAY_MS = 24 * 60 * 60 * 1000;

function wheels<T>(value: T): FourWheels<T> {
  return [value, value, value, value];
}

function lap(overrides: Partial<PaceFitLap> = {}): PaceFitLap {
  return {
    sessionId: 1,
    lapSeconds: 90,
    valid: true,
    classification: "pace",
    compounds: wheels("Soft"),
    wetness: "dry",
    fuelStart: 0,
    wearStart: wheels(0.1),
    recordedAt: NOW_ISO,
    damaged: false,
    status: "ok",
    ...overrides,
  };
}

function pitSettings(overrides: Partial<PitTimeSettings> = {}): PitTimeSettings {
  return {
    pitLaneLossSeconds: 20,
    pitServiceBaseSeconds: 5,
    pitFuelSecondsPerUnit: 2,
    pitTyreChangeSeconds: 7,
    pitEnergySecondsPerFraction: 1,
    ...overrides,
  };
}

function stop(overrides: Partial<PitFitStop> = {}): PitFitStop {
  return {
    inLapLossSeconds: 8,
    outLapLossSeconds: 17,
    stationarySeconds: 5,
    stationaryIn: "out-lap",
    fuelAdded: 0,
    tyresChanged: wheels(true),
    energyAdded: 0,
    ...overrides,
  };
}

describe("fitPaceCells", () => {
  test("weights laps by 30-day recency half-life and reports low confidence under five valid laps", () => {
    const old = new Date(NOW.getTime() - 30 * DAY_MS).toISOString();
    const cells = fitPaceCells([
      lap({ lapSeconds: 100, recordedAt: old, wearStart: null }),
      lap({ lapSeconds: 90, recordedAt: NOW_ISO, wearStart: null }),
    ], { now: NOW });
    expect(cells).toHaveLength(1);
    const cell = cells[0]!;
    expect(cell.baseLapSeconds).toBeCloseTo((100 * 0.5 + 90) / 1.5, 6);
    expect(cell.validLaps).toBe(2);
    expect(cell.laps).toBe(2);
    expect(cell.wearSlope).toBeNull();
    expect(cell.fuelSlope).toBeNull();
    expect(cell.confidence).toBe("low");
  });

  test("invalid laps join at 0.3 only while a cell has fewer than five valid laps", () => {
    const fourValid = fitPaceCells([
      ...Array.from({ length: 4 }, () => lap({ lapSeconds: 90, wearStart: null })),
      lap({ lapSeconds: 120, valid: false, wearStart: null }),
    ], { now: NOW });
    expect(fourValid[0]!.validLaps).toBe(4);
    expect(fourValid[0]!.laps).toBe(5);
    expect(fourValid[0]!.baseLapSeconds).toBeCloseTo((4 * 90 + 120 * 0.3) / 4.3, 6);
    expect(fourValid[0]!.confidence).toBe("low");

    const fiveValid = fitPaceCells([
      ...Array.from({ length: 5 }, () => lap({ lapSeconds: 90, wearStart: null })),
      lap({ lapSeconds: 120, valid: false, wearStart: null }),
    ], { now: NOW });
    expect(fiveValid[0]!.validLaps).toBe(5);
    expect(fiveValid[0]!.laps).toBe(5);
    expect(fiveValid[0]!.baseLapSeconds).toBeCloseTo(90, 6);
    expect(fiveValid[0]!.confidence).toBe("measured");
  });

  test("excludes mixed-compound laps, damaged laps, unavailable rows, and non-pace classifications", () => {
    const cells = fitPaceCells([
      lap({ compounds: ["Soft", "Medium", "Soft", "Medium"] as FourWheels<string | null>, lapSeconds: 200 }),
      lap({ damaged: true, lapSeconds: 200 }),
      lap({ status: "unavailable", lapSeconds: 200 }),
      lap({ classification: "in_lap", lapSeconds: 200 }),
      lap({ compounds: wheels(null), lapSeconds: 91, wearStart: null }),
      lap({ compounds: wheels("Soft"), lapSeconds: 90, wearStart: null }),
    ], { now: NOW });
    expect(cells).toHaveLength(2);
    const soft = cells.find((cell) => cell.compound === "Soft");
    const unknown = cells.find((cell) => cell.compound === null);
    expect(soft?.laps).toBe(1);
    expect(soft?.baseLapSeconds).toBeCloseTo(90, 6);
    expect(unknown?.laps).toBe(1);
    expect(unknown?.baseLapSeconds).toBeCloseTo(91, 6);
  });

  test("fits base only below eight counted laps or under a 0.05 wear range", () => {
    const fewLaps = Array.from({ length: 7 }, (_, index) =>
      lap({ lapSeconds: 90 + index, wearStart: wheels(index * 0.02) }));
    const fewCell = fitPaceCells(fewLaps, { now: NOW })[0]!;
    expect(fewCell.wearSlope).toBeNull();
    expect(fewCell.fuelSlope).toBeNull();
    expect(fewCell.baseLapSeconds).toBeCloseTo(93, 6);

    const narrowWear = Array.from({ length: 8 }, (_, index) =>
      lap({ lapSeconds: 90 + index, wearStart: wheels(0.01 + index * 0.003) }));
    const narrowCell = fitPaceCells(narrowWear, { now: NOW })[0]!;
    expect(narrowCell.wearSlope).toBeNull();
    expect(narrowCell.fuelSlope).toBeNull();
  });

  test("fits wear slope for eight laps and suppresses fuel slope when fuel barely varies", () => {
    const laps = Array.from({ length: 8 }, (_, index) => {
      const wear = index * 0.01;
      return lap({ lapSeconds: 90 + 10 * wear, wearStart: wheels(wear), fuelStart: 50, valid: true });
    });
    const cell = fitPaceCells(laps, { now: NOW })[0]!;
    expect(cell.laps).toBe(8);
    expect(cell.validLaps).toBe(8);
    expect(cell.confidence).toBe("measured");
    expect(cell.baseLapSeconds).toBeCloseTo(90, 6);
    expect(cell.wearSlope).toBeCloseTo(10, 6);
    expect(cell.fuelSlope).toBeNull();
  });

  test("suppresses fuel slope when wear and fuel are nearly collinear", () => {
    const laps = Array.from({ length: 8 }, (_, index) => {
      const wear = index * 0.01;
      const fuelStart = 100 - index * 10;
      return lap({ lapSeconds: 90 + 10 * wear, wearStart: wheels(wear), fuelStart });
    });
    const cell = fitPaceCells(laps, { now: NOW })[0]!;
    expect(cell.wearSlope).toBeCloseTo(10, 6);
    expect(cell.fuelSlope).toBeNull();
  });

  test("fits both slopes when fuel varies independently enough", () => {
    const fuel = [100, 50, 50, 100, 100, 50, 50, 100];
    const laps = Array.from({ length: 8 }, (_, index) => {
      const wear = index * 0.01;
      const fuelStart = fuel[index]!;
      return lap({ lapSeconds: 85 + 10 * wear + 0.05 * fuelStart, wearStart: wheels(wear), fuelStart });
    });
    const cell = fitPaceCells(laps, { now: NOW })[0]!;
    expect(cell.baseLapSeconds).toBeCloseTo(85, 5);
    expect(cell.wearSlope).toBeCloseTo(10, 5);
    expect(cell.fuelSlope).toBeCloseTo(0.05, 5);
  });

  test("blends session clean laps over history up to five clean session laps", () => {
    const history = Array.from({ length: 5 }, () => lap({ sessionId: 1, lapSeconds: 100, wearStart: null }));
    const oneSession = [lap({ sessionId: 2, lapSeconds: 90, wearStart: null })];
    const blended = fitPaceCells([...history, ...oneSession], { sessionId: 2, now: NOW })[0]!;
    expect(blended.baseLapSeconds).toBeCloseTo(98, 6);
    expect(blended.validLaps).toBe(6);

    const fiveSession = Array.from({ length: 5 }, () => lap({ sessionId: 2, lapSeconds: 90, wearStart: null }));
    const sessionOnly = fitPaceCells([...history, ...fiveSession], { sessionId: 2, now: NOW })[0]!;
    expect(sessionOnly.baseLapSeconds).toBeCloseTo(90, 6);
    expect(sessionOnly.validLaps).toBe(5);
    expect(sessionOnly.laps).toBe(5);
  });
});

describe("fitPitTimeModel", () => {
  test("falls back to settings with a 25% pit-loss standard error and no F1 fuel term under two stops", () => {
    const model = fitPitTimeModel([stop()], "acc", pitSettings());
    expect(model.source).toBe("settings");
    expect(model.stops).toBe(1);
    expect(model.laneLossSeconds).toBeCloseTo(20, 6);
    expect(model.inLapLossSeconds).toBeCloseTo(10, 6);
    expect(model.outLapLossSeconds).toBeCloseTo(10, 6);
    expect(model.serviceBaseSeconds).toBeCloseTo(5, 6);
    expect(model.fuelSecondsPerUnit).toBeCloseTo(2, 3);
    expect(model.tyreChangeSeconds).toBeCloseTo(7, 3);
    expect(model.energySecondsPerFraction).toBeCloseTo(1, 3);
    expect(model.serviceComposition).toBe("sum");
    expect(model.standardError).toBeCloseTo(6.25, 6);

    const f1 = fitPitTimeModel([], "f1-2025", pitSettings({ pitFuelSecondsPerUnit: 2 }));
    expect(f1.source).toBe("settings");
    expect(f1.stops).toBe(0);
    expect(f1.fuelSecondsPerUnit).toBe(0);
    expect(f1.standardError).toBeCloseTo(6.25, 6);
  });

  test("fits lane loss medians and a sequential service model from measured stops", () => {
    const stops: PitFitStop[] = [
      stop({
        inLapLossSeconds: 8,
        outLapLossSeconds: 29,
        stationarySeconds: 17,
        stationaryIn: "out-lap",
        fuelAdded: 10,
        tyresChanged: wheels(true),
      }),
      stop({
        inLapLossSeconds: 9,
        outLapLossSeconds: 25,
        stationarySeconds: 14,
        stationaryIn: "out-lap",
        fuelAdded: 20,
        tyresChanged: wheels(false),
      }),
      stop({
        inLapLossSeconds: 7,
        outLapLossSeconds: 40,
        stationarySeconds: 27,
        stationaryIn: "out-lap",
        fuelAdded: 30,
        tyresChanged: wheels(true),
      }),
    ];
    const model = fitPitTimeModel(stops, "acc", pitSettings({ pitFuelSecondsPerUnit: 9, pitTyreChangeSeconds: 99 }));
    expect(model.inLapLossSeconds).toBeCloseTo(8, 6);
    expect(model.outLapLossSeconds).toBeCloseTo(12, 6);
    expect(model.laneLossSeconds).toBeCloseTo(20, 6);
    expect(model.serviceBaseSeconds).toBeCloseTo(4, 3);
    expect(model.fuelSecondsPerUnit).toBeCloseTo(0.5, 3);
    expect(model.tyreChangeSeconds).toBeCloseTo(8, 3);
    expect(model.serviceComposition).toBe("sum");
    expect(model.source).toBe("measured");
    expect(model.stops).toBe(3);
    expect(model.standardError).toBeCloseTo(0, 5);
  });

  test("keeps max composition when simultaneous service has the lower residual", () => {
    const stops: PitFitStop[] = [
      stop({ outLapLossSeconds: 24, stationarySeconds: 12, fuelAdded: 10, tyresChanged: wheels(true) }),
      stop({ outLapLossSeconds: 31, stationarySeconds: 19, fuelAdded: 30, tyresChanged: wheels(true) }),
      stop({ outLapLossSeconds: 26, stationarySeconds: 14, fuelAdded: 20, tyresChanged: wheels(false) }),
      stop({ outLapLossSeconds: 36, stationarySeconds: 24, fuelAdded: 40, tyresChanged: wheels(true) }),
    ];
    const model = fitPitTimeModel(stops, "acc", pitSettings());
    expect(model.serviceComposition).toBe("max");
    expect(model.serviceBaseSeconds).toBeCloseTo(4, 3);
    expect(model.fuelSecondsPerUnit).toBeCloseTo(0.5, 3);
    expect(model.tyreChangeSeconds).toBeCloseTo(8, 3);
    expect(model.laneLossSeconds).toBeCloseTo(20, 6);
    expect(model.source).toBe("measured");
  });

  test("uses settings values for unfitted fuel and energy terms and marks source settings", () => {
    const stops: PitFitStop[] = [
      stop({ stationarySeconds: 9, outLapLossSeconds: 21, fuelAdded: 0, tyresChanged: wheels(true), energyAdded: 0 }),
      stop({ stationarySeconds: 4, outLapLossSeconds: 16, fuelAdded: 0, tyresChanged: wheels(false), energyAdded: 0 }),
    ];
    const model = fitPitTimeModel(stops, "lmu", pitSettings({ pitFuelSecondsPerUnit: 2, pitTyreChangeSeconds: 0, pitEnergySecondsPerFraction: 3 }));
    expect(model.serviceBaseSeconds).toBeCloseTo(4, 3);
    expect(model.tyreChangeSeconds).toBeCloseTo(5, 3);
    expect(model.fuelSecondsPerUnit).toBe(2);
    expect(model.energySecondsPerFraction).toBe(3);
    expect(model.source).toBe("settings");
  });
});

describe("paceModelLapSeconds", () => {
  test("predicts from the matching compound and wetness cell", () => {
    const evidence = {
      cells: [{
        compound: "Medium",
        wetness: "dry" as WetnessBucket,
        baseLapSeconds: 90,
        wearSlope: 10,
        fuelSlope: null,
        laps: 10,
        validLaps: 10,
        standardError: 0.1,
        confidence: "measured" as const,
      }],
    };
    expect(paceModelLapSeconds(evidence, { compound: "medium", wetness: "dry", wear: 0.2 })).toBeCloseTo(92, 6);
    expect(paceModelLapSeconds(evidence, { compound: "Soft", wetness: "dry", wear: 0.2 })).toBeNull();
    expect(paceModelLapSeconds(evidence, { compound: "Medium", wetness: "wet", wear: 0.2 })).toBeNull();
  });
});
