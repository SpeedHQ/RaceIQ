import { describe, expect, test } from "bun:test";
import { omitF1MotionPlatformChannels } from "@raceiq/capture-formats/f1-2025/stored-frame";

const HEADER_BYTES = 29;
const FLOAT_COUNT = 61;
const SUSPENSION_ACCELERATION = [8, 9, 10, 11];
const FIRST_CAMBER_FLOAT = 53;

function motionEx(format: number, { packetId = 13, packetVersion = 1, extraBytes = 0 } = {}): Buffer {
  const frame = Buffer.alloc(HEADER_BYTES + FLOAT_COUNT * 4 + extraBytes);
  frame.writeUInt16LE(format, 0);
  frame.writeUInt8(packetVersion, 5);
  frame.writeUInt8(packetId, 6);
  frame.writeUInt32LE(4_321, 19);
  for (let index = 0; index < FLOAT_COUNT; index++) frame.writeFloatLE(index + 1, HEADER_BYTES + index * 4);
  return frame;
}

function floats(frame: Buffer): number[] {
  return Array.from({ length: (frame.length - HEADER_BYTES) / 4 }, (_, index) => frame.readFloatLE(HEADER_BYTES + index * 4));
}

describe("saved F1 MotionEx packets", () => {
  test.each([2025, 2026])("UDP %i keeps every other channel in place and makes the omitted ones unavailable, not zero", (format) => {
    const source = motionEx(format);
    const stored = omitF1MotionPlatformChannels(source);

    expect(stored.subarray(0, HEADER_BYTES)).toEqual(source.subarray(0, HEADER_BYTES));
    const values = floats(stored);
    const expected = Array.from({ length: FLOAT_COUNT }, (_, index) =>
      SUSPENSION_ACCELERATION.includes(index) || index >= FIRST_CAMBER_FLOAT ? Number.NaN : index + 1);
    expect(values).toEqual(expected.slice(0, format === 2025 ? FIRST_CAMBER_FLOAT : FLOAT_COUNT));
  });

  test("the live packet keeps its values", () => {
    const source = motionEx(2025);
    omitF1MotionPlatformChannels(source);
    expect(source).toEqual(motionEx(2025));
  });

  test("saving a saved packet again changes nothing", () => {
    for (const format of [2025, 2026]) {
      const stored = omitF1MotionPlatformChannels(motionEx(format));
      expect(omitF1MotionPlatformChannels(stored)).toEqual(stored);
    }
  });

  test.each([
    ["another packet type", motionEx(2025, { packetId: 0 })],
    ["another packet version", motionEx(2025, { packetVersion: 2 })],
    ["another size", motionEx(2025, { extraBytes: 4 })],
    ["another UDP format", motionEx(2024)],
    ["a truncated packet", motionEx(2025).subarray(0, 40)],
    ["an empty datagram", Buffer.alloc(0)],
  ])("%s is saved unchanged", (_name, frame) => {
    expect(omitF1MotionPlatformChannels(frame)).toBe(frame);
  });
});
