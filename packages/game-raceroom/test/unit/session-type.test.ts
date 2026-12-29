import { expect, test } from "bun:test";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { raceRoomServerAdapter } from "../../src/index";
import { encodeRaceRoomFrame } from "../../src/frame";
import { normalizeRaceRoomFrame, R3E } from "../../src/normalizer";
import { snapshot } from "../snapshot";

const TIMESTAMP = 1_760_000_000_000;

function frameWithSessionType(sessionType: number): Buffer {
  const memory = snapshot();
  memory.writeInt32LE(sessionType, R3E.session_type);
  return encodeRaceRoomFrame(memory, TIMESTAMP, 1);
}

async function storedSessionType(sessionType: number): Promise<string | undefined> {
  const db = new CapturingDbAdapter();
  const detector = raceRoomServerAdapter.createLapDetector({ db });
  const packet = raceRoomServerAdapter.tryParse(
    frameWithSessionType(sessionType),
    raceRoomServerAdapter.createParserState(),
  );
  expect(packet).not.toBeNull();
  await detector.feed(packet!);
  return db.sessions[0]?.sessionType;
}

test.each([
  ["practice", 0],
  ["qualifying", 1],
  ["race", 2],
] as const)("propagates RaceRoom %s session type into the stored session", async (expected, native) => {
  expect(await storedSessionType(native)).toBe(expected);
});

test("RaceRoom unavailable session type is rejected by the parser and never stored as a literal", async () => {
  const unavailableFrame = frameWithSessionType(-1);
  expect(normalizeRaceRoomFrame(unavailableFrame)).toBeNull();

  const validPacket = normalizeRaceRoomFrame(frameWithSessionType(0))!;
  const unavailablePacket: TelemetryPacket = { ...validPacket, raceroom: undefined };
  const db = new CapturingDbAdapter();
  const detector = raceRoomServerAdapter.createLapDetector({ db });
  await detector.feed(unavailablePacket);

  expect(db.sessions).toHaveLength(1);
  expect(db.sessions[0]?.sessionType).toBeUndefined();
});
