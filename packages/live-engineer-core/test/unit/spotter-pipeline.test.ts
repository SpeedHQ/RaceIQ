import { expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { LiveEngineerVoiceEngine } from "@raceiq/live-engineer-core/live-engineer-voice-engine";
import { ProximityRadar, semanticFrameTimeMs } from "../../src/proximity-radar";
import { RaceEventDetector } from "../../src/race-events/detector";

const racePacket = (timestampMs: number, playerZ: number, opponentY = 0): TelemetryPacket => ({
  gameId: "ac-evo",
  TimestampMS: timestampMs,
  Speed: 30,
  IsRaceOn: 1,
  LapNumber: 1,
  acc: {
    pitStatus: "out",
    flagStatus: "none",
    isValidLap: true,
    acEvo: {
      acEvoVersion: "0.10.1",
      sessionType: "race",
      sessionPhase: "race",
      activeCars: 2,
      playerSlot: 0,
      carPositionX: [0, 0.5],
      carPositionY: [0, opponentY],
      carPositionZ: [playerZ, playerZ + 0.1],
      normalizedCarPosition: 0.2,
    },
  },
} as unknown as TelemetryPacket);

const driveAlongside = (opponentY: number) => {
  const projector = new LiveTelemetryProjector({ engineerEnabled: true });
  const radar = new ProximityRadar();
  const detector = new RaceEventDetector();
  const messages: Array<{ type?: string; family?: string; text?: string }> = [];
  const engine = new LiveEngineerVoiceEngine({
    emit: (message) => messages.push(message as { type?: string; family?: string; text?: string }),
    spotterTiming: { alongsideHoldMs: 0 },
  });

  for (let index = 0; index < 120; index += 1) {
    const receivedAtMs = index * 20;
    const playerZ = index * 0.5;
    const projection = projector.project({
      packet: racePacket(receivedAtMs, playerZ, opponentY),
      sessionId: 1,
      receivedAtMs,
    });
    const radarResult = radar.feed(projection.radarFrame!, semanticFrameTimeMs(projection.radarFrame!));
    const batch = detector.detect(projection.semanticFrame, { radar: radarResult.radar, spotter: radarResult.spotter });
    engine.consume(batch);
  }

  return { detector, messages };
};

test("AC Evo positional spotter emits a voice callout when optional radar source ids are absent", () => {
  const { detector, messages } = driveAlongside(0);

  expect(detector.capabilities("ac-evo").Spotter).toMatchObject({ state: "active" });
  expect(messages).toContainEqual(expect.objectContaining({
    type: "live-engineer-voice-line",
    family: "spotter",
    text: "Car left.",
  }));
});

test("AC Evo spotter stays silent for a car on another level", () => {
  const { messages } = driveAlongside(6);

  expect(messages).not.toContainEqual(expect.objectContaining({ family: "spotter" }));
});

