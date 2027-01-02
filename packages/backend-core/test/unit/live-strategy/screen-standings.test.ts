import { describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { withBoardDrivers } from "../../../live-strategy/screen-standings/board-drivers";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import { LiveScreenStandings } from "@raceiq/backend-core/live-strategy/screen-standings/live";
import { extractRaceSource } from "@raceiq/backend-core/race-results/source";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type { ScreenRow, ScreenStandingsGame, ScreenStandingsSettings } from "@raceiq/shared/telemetry/live/screen-standings";
import { raceLap } from "@raceiq/shared/racing/live/race-time-left";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";

initGameAdapters();

const REGION = { x: 0, y: 0, width: 0.2, height: 0.3 };
const ON: ScreenStandingsSettings = { "fm-2023": { enabled: true, region: REGION }, "ac-evo": { enabled: true, region: REGION } };
const cell = (text: string | null, confidence = 0.95) => text === null ? null : { text, confidence };

type RowText = Partial<Record<"position" | "name" | "gap" | "carNumber" | "penalty" | "pitStops", string | null>> & Pick<Partial<ScreenRow>, "gapColor" | "offLap" | "inPit" | "isPlayer"> & { confidence?: number };
const row = ({ position = null, name = null, gap = null, carNumber = null, penalty = null, pitStops = null, gapColor = null, offLap = null, inPit = null, isPlayer = null, confidence }: RowText): ScreenRow => ({
  position: cell(position), name: cell(name), gap: cell(gap, confidence), carNumber: cell(carNumber), penalty: cell(penalty), pitStops: cell(pitStops), gapColor, offLap, inPit, isPlayer,
});

const forza = (ahead: RowText = {}, behind: RowText = {}): ScreenRow[] => [
  row({ position: "1", name: "Leader", gap: "+31.4" }),
  row({ position: "8", name: "Fast Fox", gap: "+0.1", ...ahead }),
  row({ position: "9", name: "Me", gap: "--", isPlayer: true }),
  row({ position: "10", name: "Slow Snail", gap: "-0.2", ...behind }),
];
const acEvo = (changes: Record<number, RowText> = {}): ScreenRow[] => [
  { position: "12", name: "Pat Lapped", gap: "-16.6", gapColor: "green" as const, carNumber: "77", offLap: true, penalty: "+5.0s" },
  { position: "3", name: "Alex Example", gap: "-0.3", gapColor: "green" as const, carNumber: "11", offLap: false },
  { position: "4", name: "Me", gap: "+0.0", gapColor: "red" as const, carNumber: "5", isPlayer: true },
  { position: "5", name: "Sam Sample", gap: "+10.1", gapColor: "red" as const, carNumber: "21", offLap: false },
  { position: "6", name: "Kim Case", gap: "+14.0", gapColor: "red" as const, carNumber: "8", offLap: false },
].map((base, index) => row({ ...base, ...changes[index] }));

function board(gameId: ScreenStandingsGame, position: number, settings = ON) {
  let nowMs = 1_000_000;
  let sequence = 0;
  const clock = ManagedRuntime.make(TestClock.layer());
  const live = new LiveScreenStandings({ now: () => nowMs, settings: () => settings, runFork: (effect) => clock.runFork(effect) });
  const drive = (packet: Partial<TelemetryPacket> = {}) => live.observe({
    gameId, IsRaceOn: 1, RacePosition: position, LapNumber: 3, ...(gameId === "ac-evo" && { acc: { acEvo: { sessionType: "race" } } }), ...packet,
  } as TelemetryPacket);
  drive();
  const wait = (ms: number, packet?: Partial<TelemetryPacket>) => {
    for (let left = ms; left > 0; left -= 100) {
      nowMs += Math.min(left, 100);
      drive(packet);
    }
  };
  const read = (rows: ScreenRow[], { capturedAgoMs = 0, as = sequence++, laps = null as string | null, tire = null as string | null } = {}) => live.read({ version: 1, gameId, sequence: as, capturedAgoMs, rows, lapCount: cell(laps), tire: cell(tire) });
  /** One read every 5 seconds, as the shell posts them. */
  const feed = (...reads: ScreenRow[][]) => {
    for (const rows of reads) {
      wait(5_000);
      read(rows);
    }
    return live.standings;
  };
  const gap = (at: number) => live.standings?.cars.find((car) => car.position === at)?.gapS ?? null;
  return { live, clock, drive, wait, read, feed, gap, silence: (ms: number) => { nowMs += ms; } };
}

describe("Forza board", () => {
  test("gives both neighbours, and not the leader's gap", () => {
    expect(board("fm-2023", 9).feed(forza(), forza())).toEqual({
      gameId: "fm-2023", playerPosition: 9, playerPenalty: null, playerPitStops: null,
      cars: [
        { position: 8, name: "Fast Fox", carNumber: null, side: "ahead", gapS: 0.1, didNotFinish: false, penalty: null, pitStops: null, offLap: null, inPit: null },
        { position: 10, name: "Slow Snail", carNumber: null, side: "behind", gapS: 0.2, didNotFinish: false, penalty: null, pitStops: null, offLap: null, inPit: null },
      ],
    });
  });

  test("counts pit stops from one read, however unsure, and keeps the count through an unclear one", () => {
    const { feed } = board("fm-2023", 9);
    const shown = (ahead: string | null, me: string | null) => forza({ pitStops: ahead }).map((entry, index) => index === 2 ? { ...entry, pitStops: cell(me, 0.3) } : entry);
    const stops = (rows: ScreenRow[]) => {
      const { playerPitStops, cars } = feed(rows)!;
      return [playerPitStops, cars[0]!.pitStops, cars[1]!.pitStops];
    };
    expect(stops(shown("0", "1"))).toEqual([1, 0, null]);
    expect(stops(shown("1", "1"))).toEqual([1, 1, null]);
    expect(stops(shown(null, "117"))).toEqual([1, 1, null]);
  });

  test("a car is out once a read shows DNF, and back in the race when a gap returns", () => {
    const { feed } = board("fm-2023", 9);
    const behind = (...reads: ScreenRow[][]) => {
      const car = feed(...reads)?.cars.find(({ position }) => position === 10);
      return car && [car.didNotFinish, car.gapS];
    };
    const out = forza({}, { gap: "DNF" });
    expect(behind(forza(), forza())).toEqual([false, 0.2]);
    expect(behind(out)).toEqual([true, null]);
    expect(behind(forza({}, { gap: null }))).toEqual([true, null]);
    expect(behind(forza(), forza())).toEqual([false, 0.2]);
  });

  test("an uncertain DNF does not count, and a board where every rival is out stays readable", () => {
    const unclear = forza({}, { gap: "DNF", confidence: 0.5 });
    expect(board("fm-2023", 9).feed(unclear, unclear)!.cars.map(({ position }) => position)).toEqual([8]);
    const { feed, live } = board("fm-2023", 9);
    const allOut = forza({ gap: "DNF" }, { gap: "DNF" });
    expect(feed(allOut, allOut, allOut, allOut)!.cars.map(({ position, didNotFinish }) => [position, didNotFinish])).toEqual([[8, true], [10, true]]);
    expect(live.state.unreadable).toBe(false);
  });

  test("takes the race length from the lap counter once a read agrees with the lap in telemetry", () => {
    const { live, read, wait } = board("fm-2023", 9);
    const length = (laps: string | null) => {
      wait(250);
      read(forza(), { laps });
      return live.totalLaps;
    };
    // Telemetry reports lap 3, counted from 0, which the game shows as lap 4.
    expect(length("4/13")).toBe(13);
    expect([length(null), length("3/15"), length("3/15"), length("4/1"), length("413")]).toEqual([13, 13, 13, 13, 13]);
    expect(length("4/18")).toBe(18);
  });

  test("practice gives the time left, and it runs on between checks", () => {
    const { live, read, wait } = board("fm-2023", 9);
    const practice = (laps: string) => {
      wait(1_000);
      read([], { laps });
      return [live.state.isPractice, live.practiceTimeLeftS];
    };
    expect([practice("12:20 7"), practice("12:20 4"), practice("12:19 4")]).toEqual([[false, null], [true, 740], [true, 739]]);
    wait(5_000);
    expect(live.practiceTimeLeftS).toBe(734);
    expect([practice("2:13 4"), practice("4")]).toEqual([[true, 133], [true, 132]]);
    expect([practice("1:02:20 4"), practice("1:02:19 4")]).toEqual([[true, 3_740], [true, 3_739]]);
    expect(practice("4/13")).toEqual([false, null]);
    practice("10:00 4");
    practice("9:59 4");
    wait(12_000);
    expect([live.state.isPractice, live.practiceTimeLeftS]).toEqual([false, null]);
  });

  test("a frame keeps what was read before it, but nothing from another race", () => {
    const { live, read, wait, drive } = board("fm-2023", 9);
    const frame = { gameId: "fm-2023" as const, LapNumber: 3, RacePosition: 9, CurrentRaceTime: 100 };
    drive({ CurrentRaceTime: 100 });
    const own = forza().map((entry, index) => index === 2 ? row({ position: "9", name: "Me", gap: "--", isPlayer: true, penalty: "0.500 MI" }) : entry);
    expect(live.recordedReading(frame)).toEqual({ totalLaps: null, tireCompound: null, penalty: null });
    wait(250, { CurrentRaceTime: 100 });
    read(own, { laps: `${raceLap(frame)}/13`, tire: "S" });
    const penalty = { kind: "distance" as const, value: 0.5, unit: "mi" as const };
    expect(live.recordedReading(frame)).toEqual({ totalLaps: 13, tireCompound: "soft", penalty });
    expect(live.recordedReading({ ...frame, RacePosition: 8 })).toEqual({ totalLaps: 13, tireCompound: "soft", penalty: null });
    for (const other of [{ LapNumber: 2 }, { CurrentRaceTime: 1 }, { RacePosition: 0 }, { gameId: "ac-evo" as const }]) {
      expect(live.recordedReading({ ...frame, ...other })).toBeNull();
    }
    drive({ LapNumber: 0, CurrentRaceTime: 0 });
    expect(live.recordedReading({ ...frame, LapNumber: 0 })).toEqual({ totalLaps: null, tireCompound: null, penalty: null });
  });

  test("the tires change with one clear letter, and a pause forgets them", () => {
    const { live, read, wait, drive } = board("fm-2023", 9);
    const fitted = (tire: string | null) => {
      wait(250);
      read(forza(), { tire });
      return live.tireCompound;
    };
    expect([fitted("M"), fitted(null), fitted("X"), fitted("W")]).toEqual(["medium", "medium", "medium", "wet"]);
    drive({ IsRaceOn: 0 });
    drive();
    expect(live.tireCompound).toBeNull();
  });

  test("a race that starts over does not keep the old length, and a new position does", () => {
    const { live, read, wait, drive } = board("fm-2023", 9);
    wait(250);
    read(forza(), { laps: "4/13" });
    drive({ RacePosition: 8 });
    expect(live.totalLaps).toBe(13);
    drive({ LapNumber: 0 });
    expect(live.totalLaps).toBeNull();
  });

  test("E5: one read is enough, also for a gap far from the last one", () => {
    const { feed, gap } = board("fm-2023", 9);
    const gaps = ["+521.6", "+527.1", "+3.0"].map((value) => {
      feed(forza({ gap: value }));
      return gap(8);
    });
    expect(gaps).toEqual([521.6, 527.1, 3]);
  });

  test.each([["lost sign", "0.1"], ["lost decimal", "+01"], ["wrong side", "-0.1"], ["lapped car", "+1 LAP"], ["stray text", "+0.1s"]])("E3/E4: %s leaves only that side out", (_, gap) => {
    const { feed, gap: gapAt } = board("fm-2023", 9);
    feed(forza({ gap }), forza({ gap }));
    expect([gapAt(8), gapAt(10)]).toEqual([null, 0.2]);
  });

  test("an uncertain gap is not used", () => {
    const { feed, gap } = board("fm-2023", 9);
    feed(forza({ confidence: 0.79 }), forza({ confidence: 0.79 }));
    expect(gap(8)).toBeNull();
  });

  test.each<[string, ScreenRow[]]>([
    ["no player row", forza().filter((_, index) => index !== 2)],
    ["positions out of order", [forza()[3]!, forza()[2]!, forza()[1]!]],
    ["a position twice", forza({ position: "10" })],
    ["another row is the player's", forza({ isPlayer: true })],
    ["the player's row shows a gap", forza().map((entry, index) => index === 2 ? { ...entry, gap: cell("+0.4") } : entry)],
  ])("E13: rejects a board with %s", (_, rows) => {
    const { feed } = board("fm-2023", 9);
    expect(feed(rows, rows, rows)).toBeNull();
  });

  test("E17: the leader still gets the car behind", () => {
    const rows = [row({ position: "1", name: "Me", gap: "--", isPlayer: true }), row({ position: "2", name: "Hunter", gap: "-1.4" }), row({ position: "3", name: "Third", gap: "-4.0" })];
    expect(board("fm-2023", 1).feed(rows, rows)!.cars.map(({ position, gapS }) => [position, gapS])).toEqual([[2, 1.4]]);
  });

  test("E21: a changed name replaces the old one at once", () => {
    const { feed } = board("fm-2023", 9);
    feed(forza());
    expect(feed(forza({ name: null }))!.cars[0]!.name).toBe("Fast Fox");
    expect(feed(forza({ name: "New Newt" }))!.cars[0]!.name).toBe("New Newt");
  });

  const own = (penalty: string | null) => forza().map((entry, index) => index === 2 ? { ...entry, penalty: cell(penalty) } : entry);

  test.each<[string, (race: ReturnType<typeof board>) => void]>([
    ["a position change", ({ drive }) => { drive({ RacePosition: 8 }); drive(); }],
    ["a pause", ({ drive }) => { drive({ IsRaceOn: 0 }); drive(); }],
    ["12 seconds without a read", ({ wait }) => wait(13_000)],
  ])("one missed penalty text after %s is not the end of the penalty", (_, interrupt) => {
    const position = 9;
    const race = board("fm-2023", position);
    const { live, feed } = race;
    const frames: TelemetryPacket[] = [];
    const detector = new RaceEventDetector();
    const calls: unknown[] = [];
    const show = (penalty: string | null) => {
      feed(own(penalty));
      for (let second = 0; second < 5; second++) {
        const reading = live.recordedReading({ gameId: "fm-2023", LapNumber: 3, RacePosition: position, CurrentRaceTime: 100 })!;
        const screenPenalty = reading.penalty === "none" ? null : reading.penalty ?? undefined;
        frames.push({ gameId: "fm-2023", LapNumber: 3, RacePosition: position, CurrentRaceTime: 100, TimestampMS: frames.length * 1_000, screenPenalty } as TelemetryPacket);
      }
      const frame = {
        simulator: "fm-2023", sessionId: 1, streamId: "stream", sequence: calls.length, observedAt: { domain: "session", milliseconds: frames.length * 1_000 },
        ids: ["race.race-position"], values: [{ state: "ok", freshness: "fresh", value: position }],
      } as unknown as LiveResolvedSemanticFrame;
      calls.push(detector.detect(frame, undefined, null, null, null, live.penalties).events.filter(({ eventKey }) => eventKey === "standings-penalty").length);
    };
    for (const penalty of [null, null, "+2.00", "+2.00"]) show(penalty);
    interrupt(race);
    for (const penalty of [null, "+2.00", "+2.00"]) show(penalty);
    expect(calls).toEqual([0, 0, 1, 0, 0, 0, 0]);
    expect(extractRaceSource("fm-2023", frames).penalties?.map(({ source }) => source.penaltyTime)).toEqual([2]);
  });

  test.each<[string, (string | null)[], number[]]>([
    ["an empty cell, without a penalty", [null, null, null, "+20.00", null, null, null], []],
    ["an unreadable cell", ["+2.00", "+2.00", "+2.00", "+20.00", "#", "+2.00", "+2.00"], [2]],
    ["an empty cell, with a penalty", ["+2.00", "+2.00", "+2.00", "+20.00", null, "+2.00", "+2.00"], [2]],
    ["an unreadable cell, when it was too low", ["+10.00", "+10.00", "+10.00", "+1.00", "#", "+10.00", "+10.00"], [10]],
  ])("a misread penalty is not stored when it is followed by %s", (_, penalties, stored) => {
    const { live, feed } = board("fm-2023", 9);
    const frames = penalties.flatMap((text, read) => {
      feed(own(text));
      const { penalty } = live.recordedReading({ gameId: "fm-2023", LapNumber: 3, RacePosition: 9, CurrentRaceTime: 100 })!;
      const screenPenalty = penalty === "none" ? null : penalty ?? undefined;
      return Array.from({ length: 5 }, (_unused, second) => ({ gameId: "fm-2023", LapNumber: 3, RacePosition: 9, CurrentRaceTime: 100, TimestampMS: (read * 5 + second) * 1_000, screenPenalty } as TelemetryPacket));
    });
    expect(extractRaceSource("fm-2023", frames).penalties?.map(({ source }) => source.penaltyTime)).toEqual(stored);
  });

  test("another driver at a place does not inherit the penalty, pit stops or DNF, and a respelled name keeps them", () => {
    const { live, feed } = board("fm-2023", 9);
    const behind = () => {
      const car = live.standings?.cars.find(({ position }) => position === 10);
      return car && [car.name, car.penalty, car.pitStops, car.gapS, car.didNotFinish];
    };
    const five = { kind: "time", seconds: 5 } as const;
    feed(forza({}, { penalty: "+5.00", pitStops: "1" }));
    feed(forza({}, { name: "SIow Snai1" }));
    expect(behind()).toEqual(["SIow Snai1", five, 1, 0.2, false]);
    feed(forza({}, { name: "New Newt" }));
    expect(behind()).toEqual(["New Newt", null, null, 0.2, false]);
    expect(live.penalties.filter(({ role }) => role === "behind")).toEqual([]);
    feed(forza({}, { name: "Slow Snail", gap: "DNF" }));
    feed(forza({}, { name: "New Newt", gap: null, penalty: "+1.00" }));
    expect(behind()).toEqual(["New Newt", { kind: "time", seconds: 1 }, null, null, false]);
  });

  test("a called penalty is not called again when the name at its place changes", () => {
    const { live, feed } = board("fm-2023", 9);
    const detector = new RaceEventDetector();
    let sequence = 0;
    const calls = (name: string, penalty: string | null) => {
      feed(forza({}, { name, penalty }));
      const frame = {
        simulator: "fm-2023", sessionId: 1, streamId: "stream", sequence, observedAt: { domain: "session", milliseconds: sequence++ * 5_000 },
        ids: ["race.race-position"], values: [{ state: "ok", freshness: "fresh", value: 9 }],
      } as unknown as LiveResolvedSemanticFrame;
      return detector.detect(frame, undefined, null, null, null, live.penalties).events.filter(({ eventKey }) => eventKey === "standings-penalty").length;
    };
    expect([calls("Slow Snail", null), calls("Slow Snail", "+5.00"), calls("Xqzv", "+5.00"), calls("Slow Snail", null), calls("Slow Snail", "+5.00")]).toEqual([0, 1, 0, 0, 0]);
  });

  test("a distance penalty keeps its latest value and unit", () => {
    const standings = board("fm-2023", 9).feed(forza({ penalty: "0.500 MI" }), forza({ penalty: "0.480 MI" }));
    expect(standings!.cars[0]!.penalty).toEqual({ kind: "distance", value: 0.48, unit: "mi" });
  });
});

describe("AC Evo board", () => {
  test("says which cars are in the pits, and not for a new car in that place", () => {
    const { feed } = board("ac-evo", 4);
    const read = acEvo({ 1: { inPit: true }, 3: { inPit: false } });
    const pits = (standings: ReturnType<typeof feed>) => standings!.cars.map(({ position, inPit }) => [position, inPit]);
    expect(pits(feed(read, read))).toEqual([[3, true], [5, false], [6, null], [12, null]]);
    expect(pits(feed(acEvo(), acEvo()))[0]).toEqual([3, true]);
    const replaced = acEvo({ 1: { carNumber: "99" } });
    expect(pits(feed(replaced, replaced))[0]).toEqual([3, null]);
  });

  test("gives race neighbours and traffic with its penalty", () => {
    const { cars } = board("ac-evo", 4).feed(acEvo(), acEvo(), acEvo())!;
    expect(cars.map(({ position, side, gapS, offLap }) => [position, side, gapS, offLap])).toEqual([[3, "ahead", 0.3, false], [5, "behind", 10.1, false], [6, "behind", 14, false], [12, "ahead", 16.6, true]]);
    expect(cars.at(-1)!.penalty).toEqual({ kind: "time", seconds: 5 });
  });

  test("a lost sign is fine when the color says the side, but not when they disagree", () => {
    const rows = acEvo({ 1: { gap: "0.3" }, 3: { gap: "-10.1" } });
    const { feed, gap } = board("ac-evo", 4);
    feed(rows, rows);
    expect([gap(3), gap(5)]).toEqual([0.3, null]);
  });

  test("a gap that breaks the order is dropped", () => {
    const rows = acEvo({ 4: { gap: "+1.4" } });
    const { feed, gap } = board("ac-evo", 4);
    feed(rows, rows);
    expect([gap(3), gap(5), gap(6)]).toEqual([0.3, null, null]);
  });

  test("a side that contradicts telemetry is dropped", () => {
    const { live, feed, gap } = board("ac-evo", 4);
    live.observeGaps({ ahead: { gapS: 4 }, behind: { gapS: 10.4 } } as Parameters<typeof live.observeGaps>[0]);
    feed(acEvo(), acEvo());
    expect([gap(3), gap(5)]).toEqual([null, 10.1]);
  });

  test("E15: a penalty is cleared by two empty reads, not by one", () => {
    const cleared = acEvo({ 0: { penalty: null } });
    const { feed } = board("ac-evo", 4);
    const penalty = (rows: ScreenRow[]) => feed(rows)!.cars.at(-1)!.penalty;
    feed(acEvo(), acEvo(), acEvo());
    expect(penalty(cleared)).toEqual({ kind: "time", seconds: 5 });
    expect(penalty(cleared)).toBeNull();
  });

  test("E16: a penalty counts without a gap", () => {
    const rows = acEvo({ 1: { gap: null, penalty: "DT" } });
    expect(board("ac-evo", 4).feed(rows, rows, rows)!.cars[0]).toMatchObject({ position: 3, gapS: null, penalty: { kind: "drive-through" } });
  });

  test("the first pair of reads already gives names and penalties", () => {
    const cars = board("ac-evo", 4).feed(acEvo(), acEvo())!.cars;
    expect(cars.map(({ name }) => name)).toEqual(["Alex Example", "Sam Sample", "Kim Case", "Pat Lapped"]);
    expect(cars.at(-1)!.penalty).toEqual({ kind: "time", seconds: 5 });
  });

  test("a car number used by two rows gives neither a name", () => {
    const rows = acEvo({ 3: { carNumber: "11" } });
    const { cars } = board("ac-evo", 4).feed(rows, rows, rows)!;
    expect(cars.slice(0, 2).map(({ name }) => name)).toEqual([null, null]);
  });

  test("E21: a new car never keeps the old name and penalty, even when its number cannot be read", () => {
    const { live, feed } = board("ac-evo", 4);
    feed(...Array.from({ length: 4 }, () => acEvo({ 3: { penalty: "+5.0s" } })));
    const other = acEvo({ 3: { name: "New Newt", carNumber: null } });
    expect(feed(other)!.cars[1]!.name).toBe("Sam Sample");
    expect(feed(other)!.cars[1]).toMatchObject({ position: 5, name: null, gapS: 10.1, penalty: null });
    expect(live.penalties.some(({ role }) => role === "behind")).toBe(false);
  });

  test("the player's penalty does not return after the board was hidden", () => {
    const { feed, wait } = board("ac-evo", 4);
    const penalized = acEvo({ 2: { penalty: "+5.0s" } });
    expect(feed(penalized, penalized)!.playerPenalty).toEqual({ kind: "time", seconds: 5 });
    wait(13_000);
    expect(feed(acEvo(), acEvo())!.playerPenalty).toBeNull();
    const again = board("ac-evo", 4);
    again.feed(penalized, penalized);
    again.wait(13_000);
    expect(again.feed(acEvo())?.playerPenalty ?? null).toBeNull();
  });

  test("E23: lap times in the gap cells let the gaps expire without calling the board unreadable", () => {
    const { live, feed, gap } = board("ac-evo", 4);
    feed(acEvo(), acEvo());
    const times = acEvo({ 0: { gap: null }, 1: { gap: "1:42.123", gapColor: null }, 2: { gap: "1:43.001" }, 3: { gap: "1:44.500", gapColor: null }, 4: { gap: null } });
    feed(...Array.from({ length: 7 }, () => times));
    expect([gap(3), live.state.unreadable]).toEqual([null, false]);
  });
});

describe("reading gate", () => {
  test("closes for a pause, stale telemetry, no position, another session type and a missing setting", () => {
    const { live, wait, silence } = board("ac-evo", 4);
    const open = () => live.state.capture;
    expect(open()).toBe(true);
    for (const packet of [{ IsRaceOn: 0 }, { RacePosition: 0 }, { acc: { acEvo: { sessionType: "practice" } } }] as unknown as Partial<TelemetryPacket>[]) {
      wait(20, packet);
      expect(open()).toBe(false);
      wait(20);
      expect(open()).toBe(true);
    }
    silence(1_000);
    expect(open()).toBe(false);
    expect(board("ac-evo", 4, { ...ON, "ac-evo": { enabled: true, region: null } }).live.state.capture).toBe(false);
    expect(board("ac-evo", 4, { ...ON, "ac-evo": { enabled: false, region: REGION } }).live.state.capture).toBe(false);
  });

  test("E27/E28: a pause clears everything, and a read taken before it is ignored", () => {
    const { live, feed, read, wait } = board("fm-2023", 9);
    expect(feed(forza(), forza())).not.toBeNull();
    live.raceOff("fm-2023");
    expect([live.standings, read(forza())]).toEqual([null, { capture: false }]);
    wait(100);
    read(forza(), { capturedAgoMs: 200 });
    read(forza(), { capturedAgoMs: 150 });
    expect(live.standings).toBeNull();
  });

  test("E10: late and repeated reads are ignored", () => {
    const { read, gap } = board("fm-2023", 9);
    read(forza({ gap: "+1.0" }), { as: 7 });
    read(forza({ gap: "+2.0" }), { as: 7 });
    read(forza({ gap: "+3.0" }), { as: 6 });
    expect(gap(8)).toBe(1);
    read(forza({ gap: "+4.0" }), { as: 8 });
    expect(gap(8)).toBe(4);
  });

  test("a gap in telemetry clears the cars even when nothing looked meanwhile", () => {
    const { live, feed, drive, silence } = board("fm-2023", 9);
    feed(forza(), forza());
    silence(2_000);
    drive();
    expect(live.standings).toBeNull();
  });

  test("a position change hides the cars at once until the board is read again", () => {
    const { live, feed, read, wait } = board("fm-2023", 9);
    feed(forza(), forza());
    wait(20, { RacePosition: 8 });
    expect([live.standings, live.penalties.length, live.state.latest]).toEqual([null, 0, null]);
    const rows = [row({ position: "7", name: "Fast Fox", gap: "+0.6" }), row({ position: "8", name: "Me", gap: "--", isPlayer: true }), row({ position: "9", name: "Slow Snail", gap: "-0.4" })];
    for (let index = 0; index < 2; index++) {
      wait(100, { RacePosition: 8 });
      read(rows);
    }
    expect(live.standings!.cars.map(({ position }) => position)).toEqual([7, 9]);
  });

  test("values survive one missed check and expire after 12 s, and an open gate without a usable read is unreadable", () => {
    const { live, feed, wait } = board("fm-2023", 9);
    feed(forza(), forza());
    wait(11_900);
    expect([live.standings === null, live.state.unreadable]).toEqual([false, false]);
    wait(200);
    expect([live.standings, live.state.unreadable]).toEqual([null, true]);
  });
});

describe("a check at once", () => {
  const requests = (live: LiveScreenStandings) => live.state.readRequest;

  test.each<[string, (wait: ReturnType<typeof board>["wait"], live: LiveScreenStandings) => void]>([
    ["a position change", (wait) => wait(100, { RacePosition: 8 })],
    ["a new lap", (wait) => wait(100, { LapNumber: 4 })],
    ["a question", (_, live) => live.questionAsked()],
  ])("%s asks for a read and reports it", (_, trigger) => {
    const { live, wait, feed } = board("fm-2023", 9);
    feed(forza(), forza());
    const before = requests(live);
    let changes = 0;
    live.onChange = () => { changes++; };
    wait(1_000);
    expect([requests(live), changes]).toEqual([before, 0]);
    trigger(wait, live);
    expect([requests(live), changes]).toEqual([before + 1, 1]);
  });

  test("nothing is asked for while the gate is closed or the setting is off", () => {
    const paused = board("fm-2023", 9);
    paused.live.raceOff("fm-2023");
    const before = requests(paused.live);
    paused.live.questionAsked();
    paused.wait(100, { IsRaceOn: 0, RacePosition: 8 });
    const off = board("fm-2023", 9, { ...ON, "fm-2023": { enabled: false, region: REGION } });
    off.live.questionAsked();
    off.wait(100, { RacePosition: 8, LapNumber: 4 });
    expect([requests(paused.live), requests(off.live)]).toEqual([before, 0]);
  });

  test("opening and closing the gate changes the request too", () => {
    const { live, wait } = board("fm-2023", 9);
    const before = requests(live);
    live.raceOff("fm-2023");
    expect([live.state.capture, requests(live)]).toEqual([false, before + 1]);
    wait(100);
    expect([live.state.capture, requests(live)]).toEqual([true, before + 2]);
  });

  test("while one request is unanswered, one more is kept for after it", () => {
    const { live, wait, read } = board("fm-2023", 9);
    const before = requests(live);
    for (let index = 0; index < 4; index++) {
      live.questionAsked();
      wait(100);
    }
    expect(requests(live)).toBe(before + 1);
    read(forza(), { capturedAgoMs: 200 });
    expect(requests(live)).toBe(before + 2);
    read(forza());
    live.questionAsked();
    expect(requests(live)).toBe(before + 3);
    read(forza());
    expect(requests(live)).toBe(before + 3);
  });

  test("a request the shell never answers does not block the next one", () => {
    const { live, wait } = board("fm-2023", 9);
    const before = requests(live);
    live.questionAsked();
    wait(2_000);
    live.questionAsked();
    expect(requests(live)).toBe(before + 2);
  });

  const isDone = async (waiting: Promise<void>) => {
    let done = false;
    void waiting.then(() => { done = true; });
    await Bun.sleep(1);
    return done;
  };

  test("a question waits for a read captured after it", async () => {
    const { live, feed, read, wait, gap } = board("fm-2023", 9);
    feed(...["+3.0", "+3.0", "+3.0", "+3.0"].map((value) => forza({ gap: value })));
    live.questionAsked();
    const steady = live.questionRead();
    wait(100);
    read(forza({ gap: "+3.0" }), { capturedAgoMs: 200 });
    expect(await isDone(steady)).toBe(false);
    read(forza({ gap: "+3.1" }));
    expect([await isDone(steady), gap(8)]).toEqual([true, 3.1]);
  });

  test("a question waits one second at most, then uses what is still known", async () => {
    const { live, feed, clock, wait, gap } = board("fm-2023", 9);
    feed(forza(), forza());
    live.questionAsked();
    wait(300);
    const waiting = live.questionRead();
    await clock.runPromise(TestClock.adjust("699 millis"));
    expect(await isDone(waiting)).toBe(false);
    await clock.runPromise(TestClock.adjust("1 millis"));
    expect([await isDone(waiting), gap(8)]).toEqual([true, 0.1]);
    wait(700);
    expect(await isDone(live.questionRead())).toBe(true);
  });

  test("nothing is waited for without a question, with the gate closed, or with the setting off", async () => {
    const { live } = board("fm-2023", 9);
    expect(await isDone(live.questionRead())).toBe(true);
    live.questionAsked();
    const waiting = live.questionRead();
    live.raceOff("fm-2023");
    expect([await isDone(waiting), await isDone(live.questionRead())]).toEqual([true, true]);
    const off = board("fm-2023", 9, { ...ON, "fm-2023": { enabled: false, region: REGION } }).live;
    off.questionAsked();
    expect(await isDone(off.questionRead())).toBe(true);
  });
});

describe("names for the Race Engineer", () => {
  const trend = (ahead: number | null, behind: number | null) => ({
    ahead: ahead === null ? null : { gapS: ahead }, behind: behind === null ? null : { gapS: behind },
  }) as unknown as LiveGapTrendData;
  const spoken = (rows: ScreenRow[], gaps: [number | null, number | null], settings = ON) => {
    const { live, feed } = board("ac-evo", 4, settings);
    feed(rows, rows);
    return live.spokenBoard && withBoardDrivers(trend(...gaps), live.spokenBoard).boardDrivers;
  };
  const byNumber: ScreenStandingsSettings = { ...ON, "ac-evo": { enabled: true, region: REGION, sayDriversBy: "number" } };

  test("gives the name or the number of the car at the same gap", () => {
    expect(spoken(acEvo(), [0.4, 9.9])).toEqual({ ahead: { name: "Alex Example" }, behind: { name: "Sam Sample" } });
    expect(spoken(acEvo(), [0.4, 9.9], byNumber)).toEqual({ ahead: { number: "11" }, behind: { number: "21" } });
  });

  test("names nobody when no gap matches, two cars are as close, or cars share a number", () => {
    expect(spoken(acEvo(), [3, null])).toEqual({ ahead: null, behind: null });
    expect(spoken(acEvo({ 4: { gap: "+10.4" } }), [0.4, 10.2])).toEqual({ ahead: { name: "Alex Example" }, behind: null });
    expect(spoken(acEvo({ 4: { carNumber: "21" } }), [0.4, 10.1], byNumber)).toEqual({ ahead: { number: "11" }, behind: null });
  });

  test("stays out of the way while the board is not read", () => {
    expect(spoken(acEvo(), [0.4, 9.9], { ...ON, "ac-evo": { enabled: false, region: REGION } })).toBeNull();
  });
});
