import { hasSupportedRaceRoomLayout, RACEROOM_MEMORY_SIZE } from "./layout";

const MAGIC = "RQR3E001";
const HEADER_SIZE = 24;

export function encodeRaceRoomFrame(memory: Buffer, timestampMs: number, epoch: number): Buffer {
  if (!hasSupportedRaceRoomLayout(memory)) throw new RangeError("Unsupported RaceRoom snapshot");
  const frame = Buffer.allocUnsafe(HEADER_SIZE + RACEROOM_MEMORY_SIZE);
  frame.write(MAGIC, 0, "ascii");
  frame.writeDoubleLE(timestampMs, 8);
  frame.writeUInt32LE(epoch, 16);
  frame.writeUInt32LE(memory.length, 20);
  memory.copy(frame, HEADER_SIZE);
  return frame;
}

export function decodeRaceRoomFrame(frame: Buffer) {
  if (frame.length !== HEADER_SIZE + RACEROOM_MEMORY_SIZE ||
      frame.toString("ascii", 0, 8) !== MAGIC || frame.readUInt32LE(20) !== RACEROOM_MEMORY_SIZE) return null;
  const memory = frame.subarray(HEADER_SIZE);
  const timestampMs = frame.readDoubleLE(8);
  if (!hasSupportedRaceRoomLayout(memory) || !Number.isSafeInteger(timestampMs) || timestampMs < 0) return null;
  return { memory, timestampMs, epoch: frame.readUInt32LE(16) };
}
