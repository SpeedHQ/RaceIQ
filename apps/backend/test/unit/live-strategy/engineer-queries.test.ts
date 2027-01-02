import { expect, test } from "bun:test";
import { readSessionData } from "@raceiq/backend-core/live-strategy/engineer-session-data";
import type { AllTimeBestLap } from "@raceiq/backend-core/live-strategy/engineer-all-time-best";
import { answerEngineerQuery, readEngineerBrief, type EngineerQueryContext } from "@raceiq/backend-core/live-strategy/engineer-queries";
import { GapLapHistory } from "@raceiq/backend-core/live-strategy/gap-lap-history";
import type { MarkerReferenceLap } from "@raceiq/backend-core/live-strategy/input-markers";
import { RaceLapHistory } from "@raceiq/backend-core/live-strategy/race-lap-history";
import { RivalSectionHistory } from "@raceiq/backend-core/live-strategy/rival-section-history";
import { SegmentLapHistory } from "@raceiq/backend-core/live-strategy/segment-lap-history";
import type { LiveEngineerSession } from "@raceiq/backend-core/telemetry/live-pipeline";
import { NO_LAP_SNAPSHOTS } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { RaceEventV1 } from "@raceiq/live-engineer-core/race-events/contracts";
import { applyRaceFinish, raceLapsRemaining } from "@raceiq/shared/racing/live/race-finish";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { ScreenStandings } from "@raceiq/shared/telemetry/live/screen-standings";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

const CONTEXT: EngineerQueryContext = { lastDiscussedCarId: null, plan: null, allTimeBest: null };
const TRACK_LENGTH_M = 1_000;

/** Player third; two rivals share a surname; the car ahead is `gapS` away. */
function f1Packet(lap: number, gapS: number, sessionType = "race"): TelemetryPacket {
  const car = (carIndex: number, position: number, name: string, over: Record<string, unknown> = {}) => ({
    carIndex, position, classPosition: position, name, classId: "0", connected: true, isPlayer: false, currentLapNum: lap, completedLapNumber: lap - 1,
    lastLapValid: true, currentLapTime: 0, lastLapTime: 90, bestLapTime: 89, pitState: "out", tyreCompound: "Hard", tyreAge: 7, gapToCarAhead: 1, driverId: 4_242, ...over,
  });
  return {
    gameId: "f1-2025", IsRaceOn: 1, LapNumber: lap, CurrentLap: 0, TimestampMS: lap * 90_000, RacePosition: 3, BestLap: 88, Fuel: 0.5, DistanceTraveled: 0,
    f1: {
      sessionType, safetyCarStatus: 0, flagStatus: "none", totalLaps: 50, pitLaneTimerActive: 0, frontBrakeBias: 57,
      grid: [
        car(7, 1, "Ann Smith", { gapToCarAhead: 0 }), car(9, 2, "Bo Smith", { bestLapTime: 87.5 }),
        car(3, 3, "Me", { isPlayer: true, gapToCarAhead: gapS, bestLapTime: 88 }), car(5, 4, "Cy Young", { gapToCarAhead: 2.5, tyreCompound: "Soft", tyreAge: 3 }),
      ],
    },
  } as unknown as TelemetryPacket;
}

interface Scene {
  packet: TelemetryPacket;
  over?: Partial<LiveEngineerSession>;
  gaps?: GapLapHistory;
  race?: RaceLapHistory;
  sections?: SegmentLapHistory;
  rivals?: RivalSectionHistory;
}

function liveSession({ packet, over = {}, gaps = new GapLapHistory(), race = new RaceLapHistory(), sections = new SegmentLapHistory(), rivals = new RivalSectionHistory() }: Scene): LiveEngineerSession {
  return {
    session: { sessionId: 11, gameId: packet.gameId, carId: "car", trackId: "track", carPI: 0, bestLapTime: 0 } as LiveEngineerSession["session"],
    packetReceivedAtMs: Date.now(),
    history: { latest: { packet, nativeValues: undefined, gapTrend: null, readAllNativeValues: () => undefined }, gaps, race, sections, rivals, reference: { referenceTrace: () => null, getTrackLength: () => TRACK_LENGTH_M, getLapDistStart: () => 0 } },
    sectors: null, pit: null, laps: [], lapDistanceM: null, lapIsValid: true, recordsEvents: true, lapSnapshots: NO_LAP_SNAPSHOTS, markerLap: () => null,
    ...over,
  };
}

function raceUntilLap(lastLap: number, firstLap = 5) {
  const gaps = new GapLapHistory();
  const race = new RaceLapHistory();
  let packet = f1Packet(firstLap, 0);
  for (let lap = firstLap; lap <= lastLap; lap++) {
    packet = f1Packet(lap, 3 + (lastLap - lap) * 0.5);
    if (lap > firstLap) gaps.onLapReport({ lap: lap - 1, isValid: true, classification: null });
    race.observe(packet, gaps.observe(packet));
  }
  return { gaps, race, packet };
}

function dataOf<Data>(result: { status: string; data?: Data }): Data {
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result.data!;
}

test("race status reports positions, length and flags as the game gives them", () => {
  const pit = { raceLapsRemaining: 41, fuelPerLap: 0, fuelLapsRemaining: null } as LiveEngineerSession["pit"];
  const packet = f1Packet(10, 3);
  Object.assign(packet.f1!, { safetyCarStatus: 2, flagStatus: "yellow" });
  expect(answerEngineerQuery(liveSession({ packet, over: { pit } }), "get_race_status", {}, CONTEXT)).toEqual({
    status: "ok", asOfLap: 10, limitations: [],
    data: { sessionType: "race", position: 3, classPosition: 3, lap: 10, totalLaps: 50, lapsRemaining: 41, timeRemainingS: null, flags: ["yellow", "virtual safety car"], inPit: false },
  });
});

test("the next car's gap has a catch estimate, and only the session's own plan says whether a stop comes first", () => {
  const live = liveSession(raceUntilLap(10));
  const ask = (plan: EngineerQueryContext["plan"]) => dataOf(answerEngineerQuery(live, "get_gaps", { target: "next" }, { ...CONTEXT, plan }));
  const gap = ask({ sessionId: 11, nextStopLap: 12 });
  expect(gap).toMatchObject({ carId: "9", name: "Bo Smith", relation: "ahead", gapS: 3, bestLapS: 87.5, tyreCompound: "Hard", tyreAgeLaps: 7, inPit: false });
  expect(gap.catch).toMatchObject({ state: "estimate", gainSPerLap: 0.5, laps: 6, beforeFinish: true, stopDueFirst: true });
  expect(ask({ sessionId: 10, nextStopLap: 12 }).catch!.stopDueFirst).toBeNull();
  expect(ask(null).catch!.stopDueFirst).toBeNull();
});

test("a shared surname is ambiguous and the last discussed car is remembered", () => {
  const live = liveSession({ packet: f1Packet(10, 3) });
  const shared = answerEngineerQuery(live, "get_gaps", { target: "smith" }, CONTEXT);
  expect(shared).toEqual({ status: "ambiguous", options: ["Ann Smith (P1)", "Bo Smith (P2)"] });
  expect(dataOf(answerEngineerQuery(live, "get_gaps", { target: "last-discussed" }, { ...CONTEXT, lastDiscussedCarId: "5" })).name).toBe("Cy Young");
});

test("outside a race the best laps are compared instead of a gap", () => {
  const data = dataOf(answerEngineerQuery(liveSession({ packet: f1Packet(4, 3, "qualifying") }), "get_gaps", { target: "next" }, CONTEXT));
  expect(data).toMatchObject({ gapS: null, bestLapDeltaS: -0.5, catch: null });
});

test("a game without rival data still answers about the player", () => {
  const packet = { gameId: "fm-2023", IsRaceOn: 1, LapNumber: 3, CurrentLap: 4, TimestampMS: 1, RacePosition: 6, Fuel: 0.4 } as unknown as TelemetryPacket;
  const live = liveSession({ packet });
  expect(answerEngineerQuery(live, "get_gaps", { target: "next" }, CONTEXT)).toEqual({ status: "unavailable", reason: "The game does not report the other cars." });
  expect(readEngineerBrief(live, null)).toMatchObject({ status: { position: 6, lap: 4 }, ahead: null, behind: null });
});

test("the brief ends with the frames and its key follows session, car and track", () => {
  const packet = f1Packet(10, 3);
  const base = liveSession({ packet });
  const keyWith = (changed: Partial<LiveEngineerSession["session"]>) => readEngineerBrief({ ...base, session: { ...base.session, ...changed } }, null)!.sessionKey;
  const { sessionKey, ahead, behind } = readEngineerBrief(base, null)!;
  expect([ahead?.name, behind?.name]).toEqual(["Bo Smith", "Cy Young"]);
  expect(keyWith({ bestLapTime: 80 })).toBe(sessionKey);
  expect(new Set([sessionKey, keyWith({ sessionId: 12 }), keyWith({ carId: "other" }), keyWith({ trackId: "other" })]).size).toBe(4);
  const stale = { ...base, packetReceivedAtMs: Date.now() - 6_000 };
  expect(readEngineerBrief(stale, null)).toBeNull();
  expect(answerEngineerQuery(stale, "get_race_status", {}, CONTEXT).status).toBe("unavailable");
  expect(readEngineerBrief(null, null)).toBeNull();
});

test("pace lists the recent laps and averages only the valid ones", () => {
  const laps = [90, 95, 90].map((lapTime, index) => ({ lapNumber: index + 1, lapTime, isValid: lapTime === 90, classification: null })) as unknown as LiveEngineerSession["laps"];
  const sectors = { sectorCount: 3, lastTimes: [30, 0, 31], bestTimes: [29, 28, 0] } as LiveEngineerSession["sectors"];
  const data = dataOf(answerEngineerQuery(liveSession({ packet: f1Packet(4, 3), over: { laps, sectors } }), "get_pace", {}, CONTEXT));
  expect(data).toEqual({
    recentLaps: [{ lap: 1, timeS: 90, valid: true }, { lap: 2, timeS: 95, valid: false }, { lap: 3, timeS: 90, valid: true }],
    bestLapS: 88, fastestLapS: 88, averageLapS: 90,
    sectors: [{ sector: 1, lastS: 30, bestS: 29 }, { sector: 2, lastS: null, bestS: 28 }, { sector: 3, lastS: 31, bestS: null }],
  });
});

function sectionScene(over: Partial<LiveEngineerSession> = {}): LiveEngineerSession {
  const sections = new SegmentLapHistory();
  sections.reset([{ type: "corner", name: "Alpha", number: 1, startFrac: 0.1, endFrac: 0.2 }, { type: "corner", name: "Bravo", number: 2, startFrac: 0.5, endFrac: 0.6 }]);
  for (const [lap, lapTimeS, alpha, bravo] of [[1, 90, 10, 20], [2, 91, 10.4, 20], [3, 92, 11, 20.5]] as const) {
    sections.onLapReport({ lap, lapTimeS, isValid: true, classification: null, sectors: null });
    sections.observe({ lap, confirmed: true, segmentTimes: [alpha, bravo] });
  }
  return liveSession({ packet: f1Packet(4, 3), sections, over });
}

const markers = (lapTimeS: number, brakeM: number, throttleM: number) => ({ lapTimeS, brakes: [{ lapDistanceM: brakeM }], throttles: [{ lapDistanceM: throttleM }] }) as unknown as MarkerReferenceLap;

test("a section's loss is measured against the session best, with its braking and throttle difference", () => {
  const live = sectionScene({ markerLap: (reference) => reference === "last" ? markers(92, 95, 170) : markers(90, 80, 160) });
  const [alpha] = dataOf(answerEngineerQuery(live, "get_section_time", { section: "turn 1", reference: "session-best" }, CONTEXT));
  expect(alpha).toMatchObject({ section: "Alpha", lapsMeasured: 3, lastS: 11, referenceS: 10, brakeLaterM: 15, throttleLaterM: 10 });
  expect(alpha!.lossS).toBeCloseTo((0 + 0.4 + 1) / 3, 9);
  expect(dataOf(answerEngineerQuery(live, "get_section_time", { reference: "session-best" }, CONTEXT)).map(({ section }) => section)).toEqual(["Alpha", "Bravo"]);
});

test("markers of a lap that was not measured give no cause", () => {
  const live = sectionScene({ markerLap: (reference) => reference === "last" ? markers(99, 95, 170) : markers(90, 80, 160) });
  const result = answerEngineerQuery(live, "get_section_time", { section: "Alpha", reference: "session-best" }, CONTEXT);
  expect(result).toMatchObject({ status: "ok", data: [{ brakeLaterM: null, throttleLaterM: null }] });
  expect(result.status === "ok" && result.limitations).toHaveLength(1);
});

test("the last corner is the one just passed", () => {
  const [bravo] = dataOf(answerEngineerQuery(sectionScene({ lapDistanceM: 650 }), "get_section_time", { section: "last-corner", reference: "session-best" }, CONTEXT));
  expect(bravo!.section).toBe("Bravo");
  expect(bravo!.lossS).toBeCloseTo(0.5 / 3, 9);
});

test("the all-time best is compared only once it has loaded for this session", () => {
  const live = sectionScene();
  const lap: AllTimeBestLap = { ...markers(80, 80, 160), sectors: [], trace: { source: "session-best", lapTimeS: 80, distancesM: Float64Array.of(0, 1_000), timesS: Float64Array.of(0, 80) } };
  const ask = (allTimeBest: EngineerQueryContext["allTimeBest"]) => answerEngineerQuery(live, "get_section_time", { section: "Alpha", reference: "all-time-best" }, { ...CONTEXT, allTimeBest });
  const { sessionKey } = readEngineerBrief(live, null)!;
  expect(ask(null).status).toBe("unavailable");
  expect(ask({ sessionKey: "another", lap }).status).toBe("unavailable");
  expect(ask({ sessionKey, lap: null }).status).toBe("unavailable");
  const [alpha] = dataOf(ask({ sessionKey, lap }));
  expect(alpha!.referenceS).toBeCloseTo(8, 9);
  expect(alpha!.lossS).toBeCloseTo((10 + 10.4 + 11) / 3 - 8, 9);
});

test("fuel of a game that reports a share of the tank is given in percent", () => {
  const pit = { fuelPerLap: 0.02, fuelLapsRemaining: 24.5, raceLapsRemaining: 41 } as LiveEngineerSession["pit"];
  const ask = (context: EngineerQueryContext) => dataOf(answerEngineerQuery(liveSession({ packet: f1Packet(10, 3), over: { pit } }), "get_fuel_strategy", {}, context));
  expect(ask({ ...CONTEXT, plan: { sessionId: 11, nextStopLap: 18 } })).toMatchObject({ fuel: 50, fuelUnit: "%", fuelPerLap: 2, lapsOfFuelLeft: 24.5, nextStopLap: 18 });
  expect(ask(CONTEXT).nextStopLap).toBeNull();
});

test("a timed race says whether the fuel lasts to the finish without a race plan", () => {
  const packet = { gameId: "ac-evo", LapNumber: 5, CurrentLap: 47, LastLap: 141, BestLap: 140, Fuel: 20, TimestampMS: 1, acc: { acEvo: { sessionType: "race", sessionTimeLeftMs: 535_000 } } } as unknown as TelemetryPacket;
  const ask = (fuel: number) => {
    const pit = { fuelPerLap: 3, fuelLapsRemaining: fuel / 3, ...raceLapsRemaining(packet, 140) } as LivePitData;
    applyRaceFinish(pit, { ...packet, Fuel: fuel });
    return dataOf(answerEngineerQuery(liveSession({ packet: { ...packet, Fuel: fuel }, over: { pit } }), "get_fuel_strategy", {}, CONTEXT));
  };
  expect(ask(20)).toMatchObject({ timeLeftS: 535, lapsToFinish: 5, fuelToFinish: 14, spareFuel: 6, enoughFuelToFinish: true });
  expect(ask(10)).toMatchObject({ spareFuel: -4, enoughFuelToFinish: false });
});

const AC_EVO_PACKET = { gameId: "ac-evo", LapNumber: 4, CurrentLap: 4, TimestampMS: 1, RacePosition: 6, acc: { acEvo: { playerCarIndex: 1, sessionType: "qualifying" } } } as unknown as TelemetryPacket;
const followed = (carId: string, number: string, gapS: number | null, over: Record<string, unknown> = {}) => ({ carId, number, name: null, gapS, lastLapS: null, bestLapS: null, incidents: 0, trackCuts: 0, ...over });

function acEvoSession(tracked: ReturnType<typeof followed>[], over: Record<string, unknown> = {}): LiveEngineerSession {
  const live = liveSession({ packet: AC_EVO_PACKET });
  return { ...live, history: { ...live.history, latest: { ...live.history.latest!, trackedCars: () => tracked, ...over } } };
}

test("every car that RaceIQ follows is listed, also in qualifying and without names", () => {
  const live = acEvoSession([followed("8", "20", 31), followed("7", "13", 2.4, { incidents: 3, bestLapS: 141 }), followed("9", "55", -1.1)]);
  expect(dataOf(answerEngineerQuery(live, "get_rivals", {}, CONTEXT)).cars).toMatchObject([
    { number: "55", relation: "behind", gapS: 1.1 },
    { number: "13", relation: "ahead", gapS: 2.4, bestLapS: 141, incidents: 3 },
    { number: "20", relation: "ahead", gapS: 31, lastLapS: null },
  ]);
});

test.each([["next", "13", "ahead"], ["behind", "55", "behind"], ["car 20", "20", "ahead"], ["20", "20", "ahead"]] as const)("the AC Evo car %s is found without the standings", (target, number, relation) => {
  const live = acEvoSession([followed("8", "20", 31), followed("7", "13", 2.4), followed("9", "55", -1.1)]);
  const gap = dataOf(answerEngineerQuery(live, "get_gaps", { target }, CONTEXT));
  expect(gap).toMatchObject({ number, relation });
  expect(gap.onTrackGapS).not.toBeNull();
});

test("spoken words find the live value", () => {
  const live = liveSession({ packet: f1Packet(10, 3) });
  const first = (search: string, target?: string) => dataOf(answerEngineerQuery(live, "get_session_data", { search, ...(target ? { target } : {}) }, CONTEXT)).values[0];
  expect(first("what is my brake bias")).toEqual({ name: "brakes.brake-bias", unit: "%", state: "ok", value: 57 });
  expect(first("tyre compound", "behind")).toMatchObject({ name: "tires.competitor.compound", value: "Soft" });
  const acc = liveSession({ packet: { gameId: "acc", LapNumber: 2, TimestampMS: 1, acc: { waterTempC: 91 } } as unknown as TelemetryPacket });
  expect(dataOf(answerEngineerQuery(acc, "get_session_data", { search: "water temp" }, CONTEXT)).values[0]).toEqual({ name: "engine.coolant-temperature", unit: "°C", state: "ok", value: 91 });
});

test("a per-car value belongs to the chosen car, never to the player instead", () => {
  const live = liveSession({ packet: f1Packet(10, 3) });
  const position = (target?: string) => dataOf(answerEngineerQuery(live, "get_session_data", { channels: ["race.competitor.position"], ...(target ? { target } : {}) }, CONTEXT)).values[0]!.value;
  expect([position(), position("behind"), position("leader")]).toEqual([3, 4, 1]);
  expect(answerEngineerQuery(live, "get_session_data", { channels: ["brakes.brake-bias"], target: "behind" }, CONTEXT).status).toBe("unavailable");
  expect(answerEngineerQuery(live, "get_session_data", { search: "compound", target: "smith" }, CONTEXT).status).toBe("ambiguous");
});

test("topics stay within the caps and never show diagnostics or ID numbers", () => {
  const live = liveSession({ packet: f1Packet(10, 3) });
  const { values, otherNames } = dataOf(answerEngineerQuery(live, "get_session_data", { topics: ["race", "timing", "tyres"] }, CONTEXT));
  expect(values).toHaveLength(20);
  expect(otherNames).toHaveLength(40);
  expect([...values.map(({ name }) => name), ...otherNames].filter((name) => /^diagnostics|driver-id|-uid/.test(name))).toEqual([]);
  for (const channel of ["race.competitor.driver-id", "identity.player-driver-id", "session.session-uid"]) {
    expect(answerEngineerQuery(live, "get_session_data", { channels: [channel] }, CONTEXT).status).toBe("unavailable");
  }
  const found = answerEngineerQuery(live, "get_session_data", { search: "driver id" }, CONTEXT);
  expect(JSON.stringify(found)).not.toContain("4242");
});

test("position history keeps the newest 30 laps and says what is missing", () => {
  const { gaps, race, packet } = raceUntilLap(40, 5);
  const live = liveSession({ gaps, race, packet });
  const own = answerEngineerQuery(live, "get_session_history", { kind: "positions" }, CONTEXT);
  if (own.status !== "ok") throw new Error(JSON.stringify(own));
  expect(own.data.rows.map(({ lap }) => lap)).toEqual(Array.from({ length: 30 }, (_, index) => index + 10));
  expect(own.data.rows[0]).toMatchObject({ car: "Me", position: 3 });
  expect(own.limitations).toHaveLength(2);
  const rival = dataOf(answerEngineerQuery(live, "get_session_history", { kind: "positions", target: "young", fromLap: 7, toLap: 8 }, CONTEXT));
  expect(rival.rows.map(({ lap, position }) => [lap, position])).toEqual([[7, 4], [8, 4]]);
});

test("events name the car, hide ID numbers and are unavailable when none are recorded", () => {
  const { gaps, race, packet } = raceUntilLap(8);
  const event = { family: "Opponents", eventKey: "pitted", subjectId: "5", sessionTimeMs: 12_500, payload: { driverId: 4_242, stops: 2 } } as unknown as RaceEventV1;
  race.onEvents({ events: [event] });
  const live = liveSession({ gaps, race, packet });
  expect(dataOf(answerEngineerQuery(live, "get_session_history", { kind: "events" }, CONTEXT)).rows).toEqual([{ stops: 2, lap: 8, sessionTimeS: 12.5, family: "Opponents", event: "pitted", car: "Cy Young" }]);
  expect(dataOf(answerEngineerQuery(live, "get_session_history", { kind: "events", target: "leader" }, CONTEXT)).rows).toEqual([]);
  expect(answerEngineerQuery({ ...live, recordsEvents: false }, "get_session_history", { kind: "events" }, CONTEXT).status).toBe("unavailable");
});

test("iRacing brake bias and setup text answer without a numeric mapping", () => {
  const packet = { gameId: "iracing", TimestampMS: 1_000, LapNumber: 2, iracing: { driverCarIdx: 2 } } as unknown as TelemetryPacket;
  const nativeValues = {
    dcBrakeBias: 54.5,
    "SessionInfo.CarSetup.Chassis.BrakesInCar.BrakePressureBias": "54.5%",
    "SessionInfo.CarSetup.TiresAero.LeftFront.LastHotPressure": "165 kPa",
    "SessionInfo.CarSetup.TiresAero.RightFront.LastHotPressure": "168 kPa",
  };
  const read = (args: Parameters<typeof readSessionData>[1]) => {
    const result = readSessionData({ packet, nativeValues }, args, null);
    return result.status === "ok" ? result.data.values : [];
  };
  expect(read({ search: "brake bias" })).toContainEqual(expect.objectContaining({ name: "brakes.brake-bias", value: 54.5, unit: "%" }));
  expect(read({ channels: ["setup.brakes.bias"] })).toEqual([{ name: "setup.brakes.bias", value: "54.5%", unit: null, state: "ok" }]);
  expect(read({ channels: ["setup.tires.last-hot-pressure"] })).toEqual([{
    name: "setup.tires.last-hot-pressure", unit: null, state: "ok",
    value: { "TiresAero.LeftFront.LastHotPressure": "165 kPa", "TiresAero.RightFront.LastHotPressure": "168 kPa" },
  }]);
});

const LAP_S = 40;
const CORNERS = [
  { type: "corner", name: "Alpha", number: 1, startFrac: 0.1, endFrac: 0.2 },
  { type: "straight", name: "Main straight", startFrac: 0.2, endFrac: 0.6 },
  { type: "corner", name: "Omega", number: 2, startFrac: 0.9, endFrac: 0.05 },
] as NamedSegment[];

interface RivalScript { lapS?: number; pitAt?: number; invalidLap?: number; holeAt?: number }

/** The rival ahead laps in `lapS`, from half a lap up the road; the player needs 40 s. Both corner at 30 m/s. */
function driven(laps: number, { lapS = 39, pitAt, invalidLap, holeAt }: RivalScript = {}) {
  const rivals = new RivalSectionHistory();
  const sections = new SegmentLapHistory();
  rivals.reset(CORNERS);
  sections.reset(CORNERS);
  let packet = f1Packet(1, 3);
  for (let elapsed = 0; elapsed < laps * LAP_S; elapsed += 0.05) {
    const own = elapsed / LAP_S;
    const other = 0.5 + elapsed / lapS;
    const lap = Math.floor(other) + 1;
    packet = f1Packet(Math.floor(own) + 1, 3);
    packet.TimestampMS = 1_000 + elapsed * 1000;
    packet.Speed = 30;
    const [, rival] = packet.f1!.grid;
    Object.assign(rival!, {
      lapDistance: (other % 1) * TRACK_LENGTH_M, speed: other % 1 > 0.1 && other % 1 < 0.2 ? 25 : 60, currentLapNum: lap, completedLapNumber: lap - 1,
      lastLapValid: lap - 1 !== invalidLap, pitState: pitAt !== undefined && Math.abs(other - pitAt) < 0.05 ? "pit-lane" : "out",
    });
    if (holeAt !== undefined && Math.abs(other - holeAt) < 0.05) continue;
    rivals.observe(packet, undefined, null, own % 1, TRACK_LENGTH_M);
  }
  for (let lap = 1; lap < laps; lap++) {
    const times = CORNERS.map(({ startFrac, endFrac }) => LAP_S * ((endFrac - startFrac + 1) % 1));
    sections.observe({ lap, confirmed: true, segmentTimes: times });
    sections.onLapReport({ lap, lapTimeS: LAP_S, isValid: true, classification: null, sectors: null });
  }
  return liveSession({ packet, rivals, sections });
}

const compare = (live: LiveEngineerSession, over: { section?: string; target?: string; lap?: "last" | "best" } = {}) => answerEngineerQuery(live, "compare_section", { target: "next", lap: "last", ...over }, CONTEXT);

test("a rival is compared corner by corner, also across the line", () => {
  const live = driven(4.5);
  const { sections: [alpha, ...others], ...laps } = dataOf(compare(live, { section: "turn 1" }));
  expect(others).toEqual([]);
  expect(laps).toMatchObject({ carId: "9", name: "Bo Smith", playerLap: 4, rivalLap: 5, playerLapS: 40, rivalLapS: expect.closeTo(39, 2) });
  expect(alpha).toMatchObject({ section: "Alpha", playerS: expect.closeTo(4, 2), rivalS: expect.closeTo(3.9, 2), lossS: expect.closeTo(0.1, 2), playerMinSpeedKmh: 108, rivalMinSpeedKmh: 90 });
  expect(dataOf(compare(live)).sections.map(({ section, lossS }) => [section, Math.round(lossS * 100)])).toEqual([["Main straight", 40], ["Omega", 15], ["Alpha", 10]]);
  expect(compare(live, { section: "sector 1" }).status).toBe("unavailable");
});

test("a rival's pit laps, invalid laps and laps with missing data are never compared", () => {
  const lapOf = (script: RivalScript) => dataOf(compare(driven(4.5, script))).rivalLap;
  expect(lapOf({})).toBe(5);
  expect(lapOf({ pitAt: 4.5 })).toBe(4);
  expect(lapOf({ invalidLap: 5 })).toBe(4);
  expect(lapOf({ holeAt: 4.5 })).toBe(4);
  expect(compare(driven(1.2))).toEqual({ status: "unavailable", reason: "No complete lap of that car has been timed yet." });
});

test("a car that left, or a game without rivals, has nothing to compare", () => {
  const live = driven(4.5);
  expect(compare(live, { target: "Nobody" }).status).toBe("unavailable");
  const gone = structuredClone(live.history.latest!.packet);
  gone.f1!.grid[1]!.connected = false;
  const after = { ...live, history: { ...live.history, latest: { ...live.history.latest!, packet: gone } } };
  expect(answerEngineerQuery(after, "compare_section", { target: "last-discussed", lap: "last" }, { ...CONTEXT, lastDiscussedCarId: "9" })).toMatchObject({ status: "unavailable" });
  const forza = { gameId: "fm-2023", IsRaceOn: 1, LapNumber: 3, TimestampMS: 1, RacePosition: 6, Fuel: 1 } as unknown as TelemetryPacket;
  expect(compare(liveSession({ packet: forza, sections: live.history.sections as SegmentLapHistory }))).toEqual({ status: "unavailable", reason: "The game does not report the other cars." });
});

test.each([1_003, 997])("a game lap of %i m on a 1000 m map keeps the times on both sides of the line", (gameLengthM) => {
  const rivals = new RivalSectionHistory();
  rivals.reset([{ type: "straight", name: "First", startFrac: 0, endFrac: 0.5 }, { type: "straight", name: "Final", startFrac: 0.5, endFrac: 1 }] as NamedSegment[]);
  const speedMps = gameLengthM / 40;
  for (let step = 0; step < 2_000; step++) {
    const elapsed = step / 20;
    const packet = f1Packet(Math.floor(elapsed / 40) + 1, 3);
    packet.TimestampMS = 1_000 + elapsed * 1000;
    packet.Speed = speedMps;
    Object.assign(packet.f1!.grid[1]!, { lapDistance: (elapsed * speedMps) % gameLengthM, speed: speedMps, pitState: "out" });
    rivals.observe(packet, undefined, null, ((step % 800) * gameLengthM) / 800 / TRACK_LENGTH_M, TRACK_LENGTH_M);
  }
  const { lapTimeS, segmentTimes } = rivals.lap("9", "last")!;
  expect(lapTimeS).toBeCloseTo(40, 3);
  expect([0, 1].map((section) => rivals.playerMinSpeed(2, section))).toEqual([speedMps, speedMps]);
  expect(segmentTimes).toEqual([expect.closeTo(500 / speedMps, 3), expect.closeTo((gameLengthM - 500) / speedMps, 3)]);
});

test("after a restart laps carry the numbers the driver sees, and track limits laps count for the pace", () => {
  const laps = [[1, 200, "incomplete"], [2, 90, null], [3, 91, "track limits"], [4, 89, "track limits"]].map(([lapNumber, lapTime, invalidReason]) => (
    { lapNumber, lapTime, isValid: invalidReason === null, invalidReason, classification: null })) as unknown as LiveEngineerSession["laps"];
  const packet = { gameId: "ac-evo", LapNumber: 4, CurrentLap: 4, TimestampMS: 1, RacePosition: 6, BestLap: 0 } as unknown as TelemetryPacket;
  const live = liveSession({ packet, over: { laps, lapNumberOffset: 1 } });
  const result = answerEngineerQuery(live, "get_pace", {}, CONTEXT);
  expect(dataOf(result)).toMatchObject({
    recentLaps: [{ lap: 1, timeS: 90, valid: true }, { lap: 2, timeS: 91, valid: false }, { lap: 3, timeS: 89, valid: false }],
    bestLapS: 90, fastestLapS: 89, averageLapS: 90,
  });
  expect(result).toMatchObject({ limitations: ["Some of these laps were invalid for track limits."] });
  expect(readEngineerBrief(live, null)?.pace).toEqual({ lastLapS: 89, lastLapValid: false, bestValidLapS: 90, fastestLapS: 89 });
});

test("a named AC Evo car keeps its timed laps after it is no longer next to the player", () => {
  const packet = { gameId: "ac-evo", LapNumber: 4, CurrentLap: 4, TimestampMS: 1, RacePosition: 6, acc: { acEvo: { playerCarIndex: 1 } } } as unknown as TelemetryPacket;
  const live = liveSession({ packet });
  const standings = { gameId: "ac-evo", cars: [], playerPenalty: null, playerPitStops: null } as unknown as ScreenStandings;
  const latest = { ...live.history.latest!, standings, trackedCars: () => [followed("7", "10", null, { name: "P. Gasly", lastLapS: 143.7, bestLapS: 142.4 })] };
  const result = answerEngineerQuery({ ...live, history: { ...live.history, latest } }, "get_gaps", { target: "Gasly" }, CONTEXT);
  expect(dataOf(result)).toMatchObject({ carId: "7", lastLapS: 143.7, bestLapS: 142.4, gapS: null });
  expect(JSON.stringify(result)).toContain("whether it is ahead are not known");
});
