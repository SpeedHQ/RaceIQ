import { dlopen, FFIType as t, ptr } from "bun:ffi";
import { expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { RaceRoomSharedMemoryReader } from "../../src/memory-reader";
import { RACEROOM_MEMORY_SIZE } from "../../src/layout";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { RaceRoomTelemetrySource } from "../../src/source";
import { R3E, snapshot } from "../snapshot";

/** Publishes telemetry the way the game does. `quit` lets the mapping go, as Windows does when the game closes. */
function openGame(name: string) {
  const kernel = dlopen("kernel32.dll", {
    CreateFileMappingW: { args: [t.i64, t.ptr, t.u32, t.u32, t.u32, t.ptr], returns: t.ptr },
    MapViewOfFile: { args: [t.ptr, t.u32, t.u32, t.u32, t.u64], returns: t.ptr },
    RtlCopyMemory: { args: [t.ptr, t.ptr, t.u64], returns: t.void },
    UnmapViewOfFile: { args: [t.ptr], returns: t.bool },
    CloseHandle: { args: [t.ptr], returns: t.bool },
  });
  const mapping = kernel.symbols.CreateFileMappingW(-1n, null, 4, 0, RACEROOM_MEMORY_SIZE, ptr(Buffer.from(name + "\0", "utf16le")));
  if (!mapping) throw new Error("Test mapping creation failed");
  const view = kernel.symbols.MapViewOfFile(mapping, 2, 0, 0, RACEROOM_MEMORY_SIZE);
  if (!view) throw new Error("Test mapping view failed");
  let open = true;
  return {
    publish(memory: Buffer): void {
      kernel.symbols.RtlCopyMemory(view, ptr(memory), memory.length);
    },
    quit(): void {
      if (!open) return;
      open = false;
      kernel.symbols.UnmapViewOfFile(view);
      kernel.symbols.CloseHandle(mapping);
      kernel.close();
    },
  };
}

function lapWithWear(lap: number, fraction: number, remaining: number, paused = false): Buffer {
  const memory = snapshot(lap, fraction);
  for (let wheel = 0; wheel < 4; wheel++) memory.writeFloatLE(remaining, R3E.tire_wear + 4 * wheel);
  memory.writeInt32LE(paused ? 1 : 0, R3E.game_paused);
  return memory;
}

test.skipIf(process.platform !== "win32")("attaches to an independent Windows mapping and copies stable snapshots", () => {
  const name = `RaceIQ-RaceRoom-Test-${randomUUID()}`;
  const game = openGame(name);
  const reader = new RaceRoomSharedMemoryReader(name);
  try {
    const first = snapshot();
    game.publish(first);
    const read = reader.readLatest();
    expect(read?.equals(first)).toBe(true);
    const second = snapshot(0, 0.5);
    game.publish(second);
    expect(reader.readLatest()?.equals(second)).toBe(true);
    expect(read?.equals(first)).toBe(true);
  } finally {
    reader.stop();
    game.quit();
  }
});

test.skipIf(process.platform !== "win32")("follows tyre wear through a pause, a tyre change, a quit while paused and a restart", async () => {
  const name = `RaceIQ-RaceRoom-Test-${randomUUID()}`;
  let now = 5_000_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const packets: TelemetryPacket[] = [];
  let finishes = 0;
  const source = new RaceRoomTelemetrySource({
    reader: new RaceRoomSharedMemoryReader(name),
    dispatch: async (packet) => { packets.push(packet); },
    finish: async () => { finishes++; },
    registerTrack: async () => {},
  });
  const run = async (ms: number) => {
    for (const end = now + ms; now < end;) {
      now += 500;
      await source.pollOnce();
    }
  };
  let game = openGame(name);
  try {
    game.publish(lapWithWear(1, 0.2, 1));
    await run(500);
    game.publish(lapWithWear(1, 0.5, 0.75));
    await run(500);
    game.publish(lapWithWear(1, 0.5, 0.75, true));
    await run(60_000);
    game.publish(lapWithWear(1, 0.6, 0.5));
    await run(500);
    game.publish(lapWithWear(2, 0.1, 1));
    await run(500);
    expect(packets.map((packet) => packet.TireWearFL)).toEqual([0, 0.25, 0.5, 0]);
    expect(new Set(packets.map((packet) => packet.sessionUID)).size).toBe(1);
    expect(finishes).toBe(0);

    game.publish(lapWithWear(2, 0.1, 1, true));
    await run(20_000);
    expect(finishes).toBe(0);
    game.quit();
    await run(20_000);
    expect(finishes).toBe(1);

    game = openGame(name);
    game.publish(lapWithWear(0, 0.1, 1));
    await run(2_000);
    expect(packets).toHaveLength(5);
    expect(packets[4]!.sessionUID).not.toBe(packets[3]!.sessionUID);
  } finally {
    await source.stop();
    game.quit();
    clock.mockRestore();
  }
});
