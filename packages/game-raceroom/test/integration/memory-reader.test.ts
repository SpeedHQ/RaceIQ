import { expect, test } from "bun:test";
import { hasSupportedRaceRoomLayout } from "../../src/layout";

test("polls safely when RaceRoom is closed and releases its resources", async () => {
  const { RaceRoomSharedMemoryReader } = await import("../../src/memory-reader");
  const reader = new RaceRoomSharedMemoryReader();
  try {
    const snapshot = reader.readLatest();
    if (snapshot) expect(hasSupportedRaceRoomLayout(snapshot)).toBe(true);
    else expect(snapshot).toBeNull();
  } finally {
    reader.stop();
  }
});
