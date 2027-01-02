import { expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import {
  GapLapHistory, isLapped, readRaceField, resolveCar, signedGapS, type CarLookup, type RaceCar, type RaceField,
} from "@raceiq/backend-core/live-strategy/gap-lap-history";
import type { F1GridEntry } from "@raceiq/shared/telemetry/f1-2025";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { ScreenStandings } from "@raceiq/shared/telemetry/live/screen-standings";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

initGameAdapters();

const RIVAL = "1";
const RACE = { totalLaps: 50, plan: null };

interface F1Scene {
  lap: number;
  timeMs?: number;
  /** Positive when the rival is ahead of the player. */
  gapS: number;
  rival?: Partial<F1GridEntry>;
  safetyCarStatus?: number;
  playerInPit?: boolean;
  sessionType?: string;
}

function f1Packet({ lap, timeMs = lap * 90_000, gapS, rival, safetyCarStatus = 0, playerInPit = false, sessionType = "race" }: F1Scene): TelemetryPacket {
  const common = { classId: "0", connected: true, currentLapNum: lap, completedLapNumber: lap - 1, lastLapValid: true, currentLapTime: 0, lastLapTime: 90, pitState: "out", tyreCompound: "Hard", tyreAge: 3 };
  const rivalAhead = gapS > 0;
  const place = (isAhead: boolean) => ({ position: isAhead ? 1 : 2, classPosition: isAhead ? 1 : 2, gapToCarAhead: isAhead ? 0 : Math.abs(gapS) });
  return {
    gameId: "f1-2025", IsRaceOn: 1, LapNumber: lap, CurrentLap: 0, TimestampMS: timeMs, RacePosition: rivalAhead ? 2 : 1,
    f1: {
      sessionType, safetyCarStatus, flagStatus: "none", pitLaneTimerActive: playerInPit ? 1 : 0,
      grid: [
        { ...common, ...place(!rivalAhead), carIndex: 0, name: "Player", isPlayer: true, bestLapTime: 88 },
        { ...common, ...place(rivalAhead), carIndex: 1, name: "Rival", isPlayer: false, bestLapTime: 87.4, ...rival },
      ],
    },
  } as unknown as TelemetryPacket;
}

/** Drives one lap per gap, the gap being the one at the end of the lap. */
function drive(gaps: readonly number[], options: { invalidLaps?: readonly number[]; unreportedLaps?: readonly number[]; during?: (lap: number) => Partial<F1Scene> | null; atEnd?: (lap: number) => Partial<F1Scene> } = {}): GapLapHistory {
  const history = new GapLapHistory();
  history.observe(f1Packet({ lap: 1, gapS: gaps[0]! }));
  gaps.forEach((gapS, index) => {
    const lap = index + 1;
    const during = options.during?.(lap);
    if (during) history.observe(f1Packet({ lap, gapS, timeMs: lap * 90_000 + 45_000, ...during }));
    if (!options.unreportedLaps?.includes(lap)) history.onLapReport({ lap, isValid: !options.invalidLaps?.includes(lap), classification: "pace" });
    history.observe(f1Packet({ lap: lap + 1, gapS, ...options.atEnd?.(lap) }));
  });
  return history;
}

function expectChanges(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((change, index) => expect(actual[index]).toBeCloseTo(change, 9));
}

function found(lookup: CarLookup): RaceCar {
  if (lookup.status !== "ok") throw new Error(`expected a car, got ${JSON.stringify(lookup)}`);
  return lookup.car;
}

test("each lap records how much the gap shrank, for both directions", () => {
  const history = drive([3, 2.7, 2.5, 2.1]);
  expect(history.crossings.map(({ lap }) => lap)).toEqual([1, 2, 3, 4]);
  expectChanges(history.changes(RIVAL, "ahead"), [0.3, 0.2, 0.4]);
  expectChanges(drive([-3, -2.7, -2.5, -2.1]).changes(RIVAL, "behind"), [0.3, 0.2, 0.4]);
});

test("reports the gap and the catch estimate of the car ahead", () => {
  const history = drive([3, 2.7, 2.5, 2.1]);
  const field = readRaceField(f1Packet({ lap: 5, gapS: 2 }));
  const report = history.report(field, found(resolveCar(field, "next")), "ahead", RACE);
  expect(report.gapS).toBe(2);
  expect(report.catch).toMatchObject({ state: "estimate", laps: 7, atLap: 12, beforeFinish: true });
  expect(report.limitations).toEqual([]);
});

test("invalid laps of either car are left out", () => {
  expectChanges(drive([3, 2.7, 2.5, 2.1], { invalidLaps: [3] }).changes(RIVAL, "ahead"), [0.3, 0.4]);
  const rivalInvalid = drive([3, 2.7, 2.5, 2.1], { atEnd: (lap) => lap === 3 ? { rival: { lastLapValid: false } } : {} });
  expectChanges(rivalInvalid.changes(RIVAL, "ahead"), [0.3, 0.4]);
});

test("a lap counts once its validity arrives", () => {
  const history = drive([3, 2.7, 2.5, 2.1], { unreportedLaps: [4] });
  expectChanges(history.changes(RIVAL, "ahead"), [0.3, 0.2]);
  history.onLapReport({ lap: 4, isValid: true, classification: "pace" });
  expectChanges(history.changes(RIVAL, "ahead"), [0.3, 0.2, 0.4]);
});

test("laps with a pit visit or a caution are left out", () => {
  const only = (scene: Partial<F1Scene>) => ({ during: (lap: number) => lap === 3 ? scene : null });
  for (const scene of [{ rival: { pitState: "pit_lane" as const } }, { playerInPit: true }, { safetyCarStatus: 1 }]) {
    expectChanges(drive([3, 2.7, 2.5, 2.1], only(scene)).changes(RIVAL, "ahead"), [0.3, 0.4]);
  }
});

test("the history continues through an overtake", () => {
  const history = drive([1, 0.4, -0.5, -1.1]);
  expectChanges(history.changes(RIVAL, "ahead"), [0.6, 0.9, 0.6]);
  expectChanges(history.changes(RIVAL, "behind"), [-0.6, -0.9, -0.6]);
});

test("keeps ten crossings and forgets laps after a flashback or reset", () => {
  const history = drive(Array.from({ length: 13 }, (_, index) => 20 - index));
  expect(history.crossings.map(({ lap }) => lap)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  history.observe(f1Packet({ lap: 12, gapS: 9 }));
  expect(history.crossings.at(-1)?.lap).toBe(11);
  history.reset();
  expect(history.crossings).toEqual([]);
  expect(history.changes(RIVAL, "ahead")).toEqual([]);
});

test("a lap apart by counter is only lapped when a full lap behind", () => {
  const at = (rivalLapTimeS: number, playerLapTimeS: number): boolean => {
    const packet = f1Packet({ lap: 5, gapS: 3, rival: { currentLapNum: 6, currentLapTime: rivalLapTimeS } });
    packet.f1!.grid[0]!.currentLapTime = playerLapTimeS;
    const field = readRaceField(packet);
    return isLapped(field, field.cars[1]!);
  };
  expect(at(2, 85)).toBe(false);
  expect(at(85, 85)).toBe(true);
  const field = readRaceField(f1Packet({ lap: 5, gapS: 3, rival: { currentLapNum: 7 } }));
  expect(new GapLapHistory().report(field, field.cars[1]!, "ahead", RACE).catch?.state).toBe("lapped");
});

test("a target in the pits gets no estimate", () => {
  const field = readRaceField(f1Packet({ lap: 5, gapS: 2, rival: { pitState: "in_pit" } }));
  expect(drive([3, 2.7, 2.5, 2.1]).report(field, field.cars[1]!, "ahead", RACE).catch?.state).toBe("in-pit");
});

test("practice compares best laps and gives no gap", () => {
  const field = readRaceField(f1Packet({ lap: 5, gapS: 2, sessionType: "practice-1" }));
  const report = new GapLapHistory().report(field, field.cars[1]!, "ahead", RACE);
  expect(report).toMatchObject({ gapS: null, catch: null });
  expect(report.bestLapDeltaS).toBeCloseTo(-0.6, 9);
});

test("a gap across several F1 positions adds up the gaps in between", () => {
  const packet = f1Packet({ lap: 5, gapS: 2 });
  const [player, rival] = packet.f1!.grid;
  packet.f1!.grid = [{ ...player!, position: 3, classPosition: 3, gapToCarAhead: 0.8 }, rival!, { ...rival!, carIndex: 2, name: "Middle", position: 2, classPosition: 2, gapToCarAhead: 1.5 }];
  const field = readRaceField(packet);
  expect(signedGapS(field, field.cars[1]!)).toBeCloseTo(2.3, 9);
});

function iracingField(): RaceField {
  const entry = (carIndex: number, driverName: string, carClassIdString: string, position: number, classPosition: number) => ({
    carIndex, driverName, carClassIdString, position, classPosition, lapsComplete: 10, lastLapTime: 90, bestLapTime: 89, onPitRoad: false,
  });
  return readRaceField({
    gameId: "iracing", LapNumber: 11, IsRaceOn: 1,
    iracing: {
      sessionType: "race", driverCarIdx: 0, onPitRoad: false, sessionFlags: 0,
      competitors: [entry(0, "Me Myself", "gt3", 5, 2), entry(1, "Alex Smith", "gt3", 2, 1), entry(2, "Sam Smith", "lmp2", 4, 3), entry(3, "Jo Bloggs", "gt3", 6, 3), entry(4, "Pat Leader", "lmp2", 1, 1)],
    },
  } as unknown as TelemetryPacket, { CarIdxF2Time: [30, 12, 29, 33.5, 0], CarIdxLapDistPct: [0.5, 0.7, 0.52, 0.45, 0.9] });
}

test("iRacing targets stay in class and use the gap to the leader", () => {
  const field = iracingField();
  const next = found(resolveCar(field, "next"));
  expect(next.name).toBe("Alex Smith");
  expect(signedGapS(field, next)).toBe(18);
  const behind = found(resolveCar(field, "behind"));
  expect(behind.name).toBe("Jo Bloggs");
  expect(signedGapS(field, behind)).toBe(-3.5);
  expect(found(resolveCar(field, "leader")).name).toBe("Alex Smith");
  expect(found(resolveCar(field, "P3")).name).toBe("Jo Bloggs");
  expect(resolveCar(field, "2").status).toBe("unavailable");
  expect(found(resolveCar(field, "last-discussed")).id).toBe("1");
  expect(found(resolveCar(field, "last-discussed", "3")).name).toBe("Jo Bloggs");
});

test("a name that fits several cars asks which one, and the answer resolves", () => {
  const field = iracingField();
  const lookup = resolveCar(field, "smith");
  expect(lookup).toEqual({ status: "ambiguous", options: ["Alex Smith (P1)", "Sam Smith (P3)"] });
  expect(found(resolveCar(field, "Sam Smith (P3)")).id).toBe("2");
  expect(found(resolveCar(field, "bloggs")).id).toBe("3");
  expect(resolveCar(field, "Nobody").status).toBe("unavailable");
});

test("the class leader has nobody ahead", () => {
  const field = readRaceField(f1Packet({ lap: 5, gapS: -2 }));
  expect(resolveCar(field, "next")).toEqual({ status: "unavailable", reason: "The player is leading the class." });
  expect(found(resolveCar(field, "behind")).name).toBe("Rival");
});

test("LMU uses the time behind the leader and says what it cannot know", () => {
  const competitor = (vehicleId: number, isPlayer: boolean, position: number, behindLeaderS: number) => ({
    vehicleId, incarnation: 0, isPlayer,
    channels: Object.fromEntries(Object.entries({
      "identity.competitor.driver-name": `Driver ${vehicleId}`, "identity.competitor.vehicle-class": "LMGT3", "race.competitor.position": position, "race.competitor.class-position": position,
      "race.competitor.total-laps": 4, "race.competitor.lap-fraction": 0.5, "race.competitor.in-pits": false, "race.competitor.time-behind-leader": behindLeaderS,
    }).map(([id, value]) => [id, { state: "ok", value }])),
  });
  const field = readRaceField({
    gameId: "lmu", LapNumber: 5, lmu: { sessionType: "race", yellowFlagState: 0, inPits: false },
    lmuContext: { competitors: [competitor(7, true, 3, 20.25), competitor(8, false, 2, 18)] },
  } as unknown as TelemetryPacket);
  const next = found(resolveCar(field, "next"));
  const report = new GapLapHistory().report(field, next, "ahead", RACE);
  expect(report.gapS).toBe(2.25);
  expect(report.limitations).toEqual(["The game does not report whether this car's laps were valid."]);
});

test("LMU practice gives the gap on track, also across the line and before a lap is timed", () => {
  const competitor = (vehicleId: number, isPlayer: boolean, place: number, timeIntoLapS: number, inPit = false) => ({
    vehicleId, incarnation: 0, isPlayer,
    channels: Object.fromEntries(Object.entries({
      "identity.competitor.driver-name": `Driver ${vehicleId}`, "identity.competitor.vehicle-class": "LMGT3", "race.competitor.position": place, "race.competitor.class-position": place,
      "race.competitor.in-pits": inPit, "race.competitor.time-into-lap-estimate": timeIntoLapS, "race.competitor.estimated-lap-time": 110, "fuel.competitor.virtual-energy": 0.5,
    }).map(([id, value]) => [id, { state: "ok", value }])),
  });
  const field = readRaceField({
    gameId: "lmu", LapNumber: 1, lmu: { sessionType: "practice-1", yellowFlagState: 0, inPits: false },
    lmuContext: { competitors: [competitor(7, true, 1, 108), competitor(8, false, 4, 3), competitor(9, false, 2, 104), competitor(10, false, 3, 107, true)] },
  } as unknown as TelemetryPacket);
  const ahead = found(resolveCar(field, "next"));
  const behind = found(resolveCar(field, "behind"));
  expect(ahead.virtualEnergyFraction).toBe(0.5);
  expect([ahead.name, ahead.trackGapS]).toEqual(["Driver 8", 5]);
  expect([behind.name, behind.trackGapS]).toEqual(["Driver 9", -4]);
  const inPit = field.cars.find(({ id }) => id.startsWith("10"))!;
  expect(inPit.trackGapS).toBeNull();
  expect(new GapLapHistory().report(field, inPit, "behind", RACE).limitations).toHaveLength(1);
});

test("F1 practice turns the distance into the lap into a gap on track", () => {
  const packet = f1Packet({ lap: 5, gapS: -2, sessionType: "practice-1", rival: { lapDistance: 1500 } });
  packet.f1!.trackLength = 4400;
  packet.f1!.grid[0]!.lapDistance = 1000;
  const field = readRaceField(packet);
  expect(found(resolveCar(field, "next")).trackGapS).toBeCloseTo(10, 9);
});

test("ACC gives a neighbour's gap only when it is in the same class", () => {
  const field = (aheadClass: string) => readRaceField({
    gameId: "acc", LapNumber: 5,
    acc: {
      sessionType: "race", flagStatus: "none", pitStatus: "out", gapAheadMs: 1500, gapBehindMs: 700, broadcastPlayerCarIndex: 3,
      broadcastCarIndex: [1, 2, 3], broadcastPosition: [1, 2, 3], broadcastCarClassId: ["GT3", aheadClass, "GT3"], broadcastDriverName: ["A", "B", "C"],
      broadcastLapsComplete: [4, 4, 4], broadcastPitStatus: ["out", "out", "out"], broadcastConnected: [true, true, true],
    },
  } as unknown as TelemetryPacket);
  const sameClass = field("GT3");
  expect(signedGapS(sameClass, found(resolveCar(sameClass, "next")))).toBe(1.5);
  const mixed = field("GT4");
  const next = found(resolveCar(mixed, "next"));
  expect(next.name).toBe("A");
  expect(signedGapS(mixed, next)).toBeNull();
});

test("games without rival data are unavailable", () => {
  for (const gameId of ["ac-evo", "fm-2023", "ams2", "gt7"]) {
    const field = readRaceField({ gameId, LapNumber: 5, RacePosition: 4 } as unknown as TelemetryPacket);
    expect(resolveCar(field, "next").status).toBe("unavailable");
  }
});

test.each([3.1, 3.7, null])("a named AC Evo car next to the player is listed once when the board shows its gap as %p", (gapS) => {
  const packet = { gameId: "ac-evo", RacePosition: 4, acc: { acEvo: { playerCarIndex: 1 } } } as unknown as TelemetryPacket;
  const trend = { ahead: { carId: "7", gapS: 3 }, behind: null } as unknown as LiveGapTrendData;
  const board = { cars: [{ name: "L. Norris", side: "ahead", gapS, position: 3, penalty: null }] } as unknown as ScreenStandings;
  const field = readRaceField(packet, undefined, trend, board, [{ carId: "7", name: "L. Norris", lastLapS: null, bestLapS: null, number: null, gapS: null, incidents: 0, trackCuts: 0 }]);
  expect(field.cars.filter(({ isPlayer }) => !isPlayer).map(({ id, name, position }) => ({ id, name, position }))).toEqual([{ id: "7", name: "L. Norris", position: 3 }]);
});
