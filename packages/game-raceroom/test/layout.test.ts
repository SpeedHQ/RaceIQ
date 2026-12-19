import { expect, test } from "bun:test";
import { hasSupportedRaceRoomLayout, RACEROOM_MEMORY_SIZE } from "../src/layout";

test("accepts only the supported RaceRoom shared-memory layout", () => {
  const snapshot = Buffer.alloc(RACEROOM_MEMORY_SIZE);
  snapshot.writeInt32LE(3, 0);
  snapshot.writeInt32LE(6, 4);
  snapshot.writeInt32LE(2008, 8);
  snapshot.writeInt32LE(328, 12);
  expect(hasSupportedRaceRoomLayout(snapshot)).toBe(true);
  expect(hasSupportedRaceRoomLayout(snapshot.subarray(0, 16))).toBe(false);
  for (const offset of [0, 4, 8, 12]) {
    const incompatible = Buffer.from(snapshot);
    incompatible.writeInt32LE(0, offset);
    expect(hasSupportedRaceRoomLayout(incompatible)).toBe(false);
  }
});

test("polls safely when RaceRoom is closed and releases its resources", async () => {
  const { RaceRoomSharedMemoryReader } = await import("../src/memory-reader");
  const reader = new RaceRoomSharedMemoryReader();
  try {
    const snapshot = reader.readLatest();
    if (snapshot) expect(hasSupportedRaceRoomLayout(snapshot)).toBe(true);
    else expect(snapshot).toBeNull();
  } finally {
    reader.stop();
  }
});
