import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { F1_HEADER_SIZE, F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { readUdpDump } from "@raceiq/test-support/recordings/udp";
import { initServerGameAdapters } from "../../../src/games/init";
import { prepareCapture } from "../../support/session-capture/prepared-captures";
import type { RecordedCapture } from "../../support/session-capture/record-capture";

const FIXTURE = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz";
const SUSPENSION_ACCELERATION = F1_HEADER_SIZE + 32;
const WHEEL_SPEED = F1_HEADER_SIZE + 48;
const WHEEL_CAMBER = F1_HEADER_SIZE + 212;

let capture: RecordedCapture;

beforeAll(async () => {
  initGameAdapters({ gt7: true });
  initServerGameAdapters();
  capture = await prepareCapture("f1-2025-2026-04-22T11-42-43-029Z");
}, 90_000);
afterAll(() => capture.dispose());

const packetKey = (frame: Buffer) => frame.subarray(0, F1_HEADER_SIZE).toString("hex");

test("a live F1 recording leaves out only the motion-platform channels", () => {
  const driven = new Map(readUdpDump(FIXTURE).filter((frame) => frame[6] === F1_PACKET_IDS.MOTION_EX).map((frame) => [packetKey(frame), frame]));
  let checked = 0;
  for (const { path } of capture.laps) {
    for (const record of iterateSessionCaptureRecords(readFileSync(path), 0, { strict: true })) {
      if (record.kind !== "frame" || record.frame[6] !== F1_PACKET_IDS.MOTION_EX) continue;
      const original = driven.get(packetKey(record.frame))!;
      expect(record.frame.length).toBe(WHEEL_CAMBER);
      expect(record.frame.readFloatLE(SUSPENSION_ACCELERATION)).toBeNaN();
      expect(record.frame.subarray(0, SUSPENSION_ACCELERATION).equals(original.subarray(0, SUSPENSION_ACCELERATION))).toBe(true);
      expect(record.frame.subarray(WHEEL_SPEED).equals(original.subarray(WHEEL_SPEED, WHEEL_CAMBER))).toBe(true);
      checked++;
    }
  }
  expect(checked).toBeGreaterThan(1_000);
}, 60_000);

test("a saved F1 lap keeps its boundaries, position, slip and forces", async () => {
  const laps = await Promise.all(capture.laps.map(({ lapId }) => getLapById(lapId)));
  const lap = laps.find((candidate) => candidate?.lapNumber === 2)!;
  expect(lap.parseError).toBeUndefined();
  const { telemetry } = lap;
  expect(new Set(telemetry.map(({ LapNumber }) => LapNumber))).toEqual(new Set([2]));
  expect(telemetry[0]!.CurrentLap).toBeLessThan(0.1);
  expect(Math.abs(telemetry.at(-1)!.CurrentLap - lap.lapTime)).toBeLessThan(0.1);
  for (const read of [
    (packet: (typeof telemetry)[number]) => packet.PositionX,
    (packet: (typeof telemetry)[number]) => packet.f1!.motionEx!.wheelSlipAngleFL,
    (packet: (typeof telemetry)[number]) => packet.f1!.motionEx!.wheelLatForceFL,
    (packet: (typeof telemetry)[number]) => packet.f1!.motionEx!.frontWheelsAngle,
  ]) expect(new Set(telemetry.map(read)).size).toBeGreaterThan(1_000);
}, 60_000);
