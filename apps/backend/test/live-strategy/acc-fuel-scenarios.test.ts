import { expect, test } from "bun:test";
import { join } from "node:path";
import { parseDump } from "@raceiq/test-support/recordings/parse-dump";
import { accRecordingSupport } from "@raceiq/game-acc/test-support/recordings";
import { fmRecordingSupport } from "@raceiq/game-fm-2023/test-support/recordings";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { runLiveEngineerSessionReplay, type LiveEngineerReplayScenario } from "@raceiq/live-engineer-core/live-engineer-replay";
import type { LiveEngineerSessionReplayV1 } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";


const RECORDING = join("packages", "test-fixtures", "artifacts", "sessions", "acc-2026-04-12T21-16-07-841Z.bin.gz");
const FM_RECORDING = join("packages", "test-fixtures", "artifacts", "sessions", "fm-2023-2026-09-21T02-02-34-009Z.bin.gz");

test("ACC fixture lap can drive artificial fuel and pit strategy scenarios", async () => {
  const { rawPackets } = await parseDump(accRecordingSupport, RECORDING, { capturePackets: true });
  const source = rawPackets.find((packet) => packet.acc?.fuelPerLap && packet.acc.fuelPerLap > 0);
  expect(source?.acc?.fuelPerLap).toBeGreaterThan(0);
  if (!source?.acc?.fuelPerLap) return;

  const projector = new LiveTelemetryProjector({
    engineerSemanticIds: ["fuel.remaining-volume", "fuel.fuel-per-lap"],
    allowUnsupportedGame: true,
    engineerEnabled: true,
  });
  const catalog = new RaceEventDetector({ allowUnsupportedGame: true });
  const scenarioPacket = (fuelLaps: number): TelemetryPacket => ({
    ...source,
    Fuel: source.acc!.fuelPerLap * fuelLaps,
  });
  const consume = (fuelLaps: number) => catalog.detect(projector.project({
    packet: scenarioPacket(fuelLaps),
    sessionId: 1,
    receivedAtMs: fuelLaps * 1_000,
  }).semanticFrame).events.filter((event) => event.family === "Fuel").map((event) => event.eventKey);

  expect(consume(3)).toEqual([]);
  expect(consume(1.8)).toEqual(["fuel-low"]);
  expect(consume(0.8)).toEqual(["fuel-critical"]);
  expect(consume(0.7)).toEqual([]);
  expect(consume(3)).toEqual([]);
  expect(consume(1.5)).toEqual(["fuel-low"]);
});

const runScenario = (source: TelemetryPacket, scenario: LiveEngineerReplayScenario) => runLiveEngineerSessionReplay({
  session: { id: 1, gameId: "acc" },
  laps: [],
  packets: Array.from({ length: 20 }, (_, index) => ({
    ...source,
    LapNumber: Math.floor(index / 5) + 1,
    TimestampMS: index * 10_000,
    CurrentLap: (index % 5) * 10_000,
    LastLap: 40_000,
  })),
  sourceProfile: {
    gameId: "acc",
    captureKind: "test",
    limitations: [],
    sourceClockCaptured: true,
    opponentSourceCapture: null,
    segmentCount: 1,
    skippedMalformedFrames: 0,
    nativeSessionInfo: false,
    retainedPrefix: false,
  },
  scenario,
});

const relevantTriggers = (scenario: LiveEngineerSessionReplayV1) => scenario.annotations
  .filter((annotation) => annotation.stage === "trigger")
  .sort((left, right) => left.frameIndex - right.frameIndex)
  .map((annotation) => annotation.action)
  .filter((action) => ["fuel-low", "fuel-critical", "pit-this-lap", "pit-pit-pit", "pit-entry"].includes(action));

test("ACC synthetic fuel shortage spans multiple laps through pit entry", async () => {
  const { rawPackets } = await parseDump(accRecordingSupport, RECORDING, { capturePackets: true });
  const source = rawPackets.find((packet) => packet.acc?.fuelPerLap && packet.acc.fuelPerLap > 0);
  expect(source).toBeDefined();
  if (!source) return;

  const replay = runScenario(source, "critical-fuel-pit-sequence");
  expect(relevantTriggers(replay)).toEqual(["fuel-low", "fuel-critical", "pit-this-lap", "pit-pit-pit", "pit-entry"]);

  const spoken = replay.annotations
    .filter((annotation) => annotation.stage === "callout" || (annotation.stage === "voice-line" && annotation.audioLineId))
    .sort((left, right) => left.frameIndex - right.frameIndex)
    .map((annotation) => annotation.renderedText ?? annotation.audioLineId)
    .map((text) => text === undefined ? undefined : /^Fuel (is )?low/.test(text) || /^Fuel is getting low/.test(text) ? "fuel-low" : /^Fuel (is )?critical/.test(text) ? "fuel-critical" : /^(Pit|Box) this lap/.test(text) ? "pit-this-lap" : /^Box box box/.test(text) ? "pit-pit-pit" : undefined)
    .filter((key) => key !== undefined);
  expect(spoken).toEqual(["fuel-low", "fuel-critical", "pit-this-lap", "pit-pit-pit"]);
});

test("ACC multi-lap scenarios isolate fuel escalation and scheduled pit sequences", async () => {
  const { rawPackets } = await parseDump(accRecordingSupport, RECORDING, { capturePackets: true });
  const source = rawPackets.find((packet) => packet.acc?.fuelPerLap && packet.acc.fuelPerLap > 0);
  expect(source).toBeDefined();
  if (!source) return;

  expect(relevantTriggers(runScenario(source, "fuel-warning-escalation"))).toEqual(["fuel-low", "fuel-critical"]);
  expect(relevantTriggers(runScenario(source, "scheduled-pit-sequence"))).toEqual(["pit-this-lap", "pit-pit-pit", "pit-entry"]);
});

test("FM recording preserves player fuel and withholds fuel advice until a completed lap measures consumption", async () => {
  const { rawPackets } = await parseDump(fmRecordingSupport, FM_RECORDING, { capturePackets: true });
  const replay = runLiveEngineerSessionReplay({
    session: { id: 1, gameId: "fm-2023" },
    laps: [],
    packets: rawPackets,
    sourceProfile: {
      gameId: "fm-2023",
      captureKind: "test",
      limitations: [],
      sourceClockCaptured: true,
      opponentSourceCapture: null,
      segmentCount: 1,
      skippedMalformedFrames: 0,
      nativeSessionInfo: false,
      retainedPrefix: false,
    },
  });

  const activeIndex = rawPackets.findIndex((packet) => packet.IsRaceOn === 1 && packet.LapNumber === 1);
  expect(activeIndex).toBeGreaterThanOrEqual(0);
  const activePacket = rawPackets[activeIndex]!;
  const activeFrame = replay.frames[activeIndex]!;
  expect(activeFrame.values["timing.lap-number"]).toBe(activePacket.LapNumber);
  expect(activeFrame.values["fuel.fuel-percent"]).toBeCloseTo(activePacket.Fuel * 100);
  expect(activeFrame.states["fuel.fuel-percent"]).toBe("ok");
  expect(activeFrame.freshness["fuel.fuel-percent"]).toBe("fresh");

  const fuelSystem = replay.systems.find((system) => system.systemId === "race-engineer:Fuel");
  const initial = fuelSystem?.transitions[0];
  expect(initial?.lifecycle).toBe("unavailable");
  expect(initial?.dependencies.find((item) => item.semanticId === "fuel.laps-remaining")?.state).not.toBe("ok");
  const firstLapCrossing = rawPackets.findIndex((packet, index) => index > 0 && packet.LapNumber !== rawPackets[index - 1]!.LapNumber);
  expect(firstLapCrossing).toBeGreaterThan(0);
  const firstAvailable = fuelSystem?.transitions.find((transition) => transition.lifecycle !== "unavailable");
  expect(firstAvailable?.frameIndex).toBeGreaterThanOrEqual(firstLapCrossing);
  expect(replay.annotations.filter((annotation) => annotation.family === "Fuel" && annotation.frameIndex < firstLapCrossing)).toEqual([]);
  expect(replay.annotations.filter((annotation) =>
    ["pit-this-lap", "pit-pit-pit"].includes(annotation.action)
    || annotation.segmentIds.some((segment) => ["pit-this-lap", "pit-pit-pit"].includes(segment)),
  )).toEqual([]);
});
