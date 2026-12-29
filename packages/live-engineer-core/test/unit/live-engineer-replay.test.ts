import { expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveEngineerReplaySourceProfileV1 } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import { runLiveEngineerSessionReplay } from "@raceiq/live-engineer-core/live-engineer-replay";

const profile = (gameId: "fm-2023" | "acc", captured = false): LiveEngineerReplaySourceProfileV1 => ({
  gameId, captureKind: "capture", limitations: [], sourceClockCaptured: captured,
  opponentSourceCapture: gameId === "acc" ? { source: "acc-broadcast", status: captured ? "captured" : "unavailable", recordCount: captured ? 3 : 0 } : null,
  segmentCount: 1, skippedMalformedFrames: 0, nativeSessionInfo: false, retainedPrefix: true,
});

test("replay availability retains loss and recovery at their original frames", () => {
  const packets = [1, 2, undefined, 3, 4].map((lap, index) => ({
    gameId: "fm-2023", TimestampMS: index * 10, LapNumber: lap, LastLap: 90, Speed: 20,
  } as TelemetryPacket));
  const replay = runLiveEngineerSessionReplay({ session: { id: 1, gameId: "fm-2023" }, laps: [], packets, sourceProfile: profile("fm-2023") });
  const lapTimes = replay.systems.find((system) => system.systemId === "race-engineer:LapTimes")!;
  expect(lapTimes.transitions.map(({ frameIndex, lifecycle }) => [frameIndex, lifecycle])).toEqual([
    [0, "baseline"], [1, "ready"], [2, "unavailable"], [3, "baseline"], [4, "ready"],
  ]);
  expect(replay.frames.map((frame) => frame.values["timing.lap-number"])).toEqual([1, 2, null, 3, 4]);
  expect(replay.frames.map((frame) => frame.states["timing.lap-number"])).toEqual(["ok", "ok", "missing", "ok", "ok"]);
  expect(replay.frames[0]!.freshness["timing.lap-number"]).toBe("fresh");
});

test("captured ACC replay preserves wall clock deltas and source loss evidence", () => {
  const times = [1_800_000_000_000, 1_800_000_000_017, 1_800_000_001_250];
  const sources = [
    { source: "acc-broadcast", state: "available", reasonCode: "ready" },
    { source: "acc-broadcast", state: "stale", reasonCode: "source-timeout" },
    { source: "acc-broadcast", state: "malformed", reasonCode: "sequence-gap" },
  ] as const;
  const packets = times.map((TimestampMS, index) => ({
    gameId: "acc", TimestampMS, LapNumber: 1, Speed: 20,
    acc: { broadcastSource: sources[index], broadcastPlayerCarIndex: index === 0 ? 7 : undefined },
  } as TelemetryPacket));
  const replay = runLiveEngineerSessionReplay({ session: { id: 1, gameId: "acc" }, laps: [], packets, sourceProfile: profile("acc", true) });
  expect(replay.clockQuality).toBe("captured");
  expect(replay.frames.map((frame) => frame.timelineMs)).toEqual([0, 17, 1250]);
  expect(replay.frames.map((frame) => frame.rawSourceTimestampMs)).toEqual(times);
  expect(replay.frames.map((frame) => frame.rawSourceTimestampDomain)).toEqual(["wall-clock", "wall-clock", "wall-clock"]);
  expect(replay.frames.map((frame) => frame.opponentSource)).toEqual([...sources]);
  expect(replay.frames[0]!.values["identity.player-car-index"]).toBe(7);
  expect(replay.frames[1]!.values["identity.player-car-index"]).toBeNull();
  expect(replay.frames[1]!.states["identity.player-car-index"]).toBe("missing");
});

test("LMU replay speaks multi-sector yellow and the sector that clears", () => {
  const sectorFlags = [[11, 11, 11], [1, 1, 11], [1, 1, 11], [11, 1, 11], [11, 1, 11]];
  const packets = sectorFlags.map((flags, index) => ({
    gameId: "lmu", TimestampMS: index * 1000, LapNumber: 1, Speed: 20,
    lmu: {
      carId: "car", trackId: "track", gameVersion: 1, sessionType: "race", sessionTypeOrdinal: 1,
      driverName: "Driver", carName: "Car", carModel: "Car", vehicleClass: 1, trackName: "Track", trackLengthM: 1000,
      primaryFlag: index === 0 ? 0 : 6, yellowFlagState: 0, sectorFlags: flags,
      telemetryElapsedTime: index, scoringElapsedTime: index,
    },
  } as unknown as TelemetryPacket));
  const replay = runLiveEngineerSessionReplay({
    session: { id: 1, gameId: "lmu" }, laps: [], packets,
    sourceProfile: {
      gameId: "lmu", captureKind: "capture", limitations: [], sourceClockCaptured: false,
      opponentSourceCapture: null, segmentCount: 1, skippedMalformedFrames: 0, nativeSessionInfo: false, retainedPrefix: true,
    },
  });
  const triggers = replay.annotations.filter((annotation) => annotation.stage === "trigger" && annotation.family === "FlagsMonitor");
  expect(triggers.map((annotation) => annotation.payload)).toMatchObject([
    { current: "yellow", sectors: [1, 2] },
    { current: "yellow", sector: 2, clearedSector: 1 },
  ]);
  const callouts = replay.annotations
    .filter((annotation) => annotation.stage === "callout" && annotation.family === "FlagsMonitor")
    .map((annotation) => annotation.renderedText);
  expect(callouts).toEqual(["Yellow flag in sectors one and two.", "Sector one clear, sector two still yellow."]);
});

const lapPackets = (gameId: "fm-2023" | "acc", laps: readonly number[], perLap: number, extra: (index: number) => Record<string, unknown> = () => ({})): TelemetryPacket[] =>
  laps.flatMap((lap) => Array.from({ length: perLap }, () => lap)).map((LapNumber, index) => ({
    gameId, TimestampMS: index * 10, LapNumber, LastLap: 90, Speed: 20, ...extra(index),
  } as unknown as TelemetryPacket));

test("a scheduled pit scenario calls the stop early in the last lap and again just before its end", () => {
  const replay = runLiveEngineerSessionReplay({
    session: { id: 1, gameId: "acc" }, laps: [], scenario: "scheduled-pit-sequence", sourceProfile: profile("acc", true),
    packets: lapPackets("acc", [1, 2, 3], 5, () => ({ acc: { fuelPerLap: 2 } })),
  });
  const pitCalls = replay.annotations.filter((annotation) => annotation.audioLineId && annotation.decisionId === null);
  expect(pitCalls.map(({ stage, action, frameIndex, priority, renderedText, audioLineId, payload }) => ({ stage, action, frameIndex, priority, renderedText, audioLineId, payload }))).toEqual(
    ([["pit-this-lap", 12, "warning", "Box this lap."], ["pit-pit-pit", 13, "critical", "Box box box."]] as const).flatMap(([action, frameIndex, priority, renderedText]) =>
      (["trigger", "voice-line"] as const).map((stage) => ({ stage, action, frameIndex, priority, renderedText, audioLineId: action, payload: { scenario: "scheduled-pit-sequence", sequenceStep: action } }))),
  );
});

test("replay rejects empty sessions and pit scenarios without three laps", () => {
  const session = { id: 1, gameId: "acc" } as const;
  const scenario = "scheduled-pit-sequence" as const;
  expect(() => runLiveEngineerSessionReplay({ session, laps: [], packets: [], scenario, sourceProfile: profile("acc") })).toThrow("Session has no replayable packets");
  expect(() => runLiveEngineerSessionReplay({ session, laps: [], packets: lapPackets("acc", [1, 2], 5), scenario, sourceProfile: profile("acc") })).toThrow("Synthetic scenarios require at least three replayable laps");
});

test("simulated fuel burns with recorded distance and is named in the warnings", () => {
  const replay = (scenario: "critical-fuel-pit-sequence" | "sufficient-fuel-control") => runLiveEngineerSessionReplay({
    session: { id: 1, gameId: "fm-2023" }, laps: [], scenario, sourceProfile: profile("fm-2023"),
    packets: lapPackets("fm-2023", [1], 3, (index) => ({ DistanceTraveled: index * 2_000 })),
  });
  const volumes = (result: ReturnType<typeof replay>) => result.frames.map((frame) => frame.values["fuel.remaining-volume"]);
  const critical = replay("critical-fuel-pit-sequence");
  expect(volumes(critical)).toEqual([5.5, 4.5, 3.5]);
  expect(critical.warnings).toEqual(["Synthetic fuel: 2 L per 4 km, starting at 5.5 L. Simulated pit entry at 11000 m of recorded driving distance; not a measured track landmark."]);
  expect(volumes(replay("sufficient-fuel-control"))).toEqual([12, 11, 10]);
});

test("a compact timeline restarts system readiness when the recorded session changes", () => {
  const sessions = ["first", "first", "second", "second"];
  const replay = (compactTimeline: boolean) => runLiveEngineerSessionReplay({
    session: { id: 1, gameId: "fm-2023" }, laps: [], compactTimeline, sourceProfile: profile("fm-2023"),
    packets: lapPackets("fm-2023", [1], 4, (index) => ({ sessionUID: sessions[index] })),
  }).systems.find((system) => system.systemId === "race-engineer:LapTimes")!.transitions.map(({ frameIndex, lifecycle }) => [frameIndex, lifecycle]);
  expect(replay(true)).toEqual([[0, "baseline"], [1, "ready"], [2, "baseline"], [3, "ready"]]);
  expect(replay(false)).toEqual([[0, "baseline"], [1, "ready"]]);
});
