import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { RaceRoomSharedMemoryReader } from "../../src/memory-reader";
import { RACEROOM_MEMORY_SIZE } from "../../src/layout";
import { snapshot } from "../snapshot";

test.skipIf(process.platform !== "win32")("attaches to an independent Windows mapping and copies stable snapshots", () => {
  const { dlopen, FFIType: t, ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const kernel = dlopen("kernel32.dll", {
    CreateFileMappingW: { args: [t.i64, t.ptr, t.u32, t.u32, t.u32, t.ptr], returns: t.ptr },
    MapViewOfFile: { args: [t.ptr, t.u32, t.u32, t.u32, t.u64], returns: t.ptr },
    RtlCopyMemory: { args: [t.ptr, t.ptr, t.u64], returns: t.void },
    UnmapViewOfFile: { args: [t.ptr], returns: t.bool },
    CloseHandle: { args: [t.ptr], returns: t.bool },
  });
  const name = `RaceIQ-RaceRoom-Test-${randomUUID()}`;
  const mapping = kernel.symbols.CreateFileMappingW(-1n, null, 4, 0, RACEROOM_MEMORY_SIZE, ptr(Buffer.from(name + "\0", "utf16le")));
  const reader = new RaceRoomSharedMemoryReader(name);
  let view: ReturnType<typeof kernel.symbols.MapViewOfFile> = null;
  try {
    if (!mapping) throw new Error("Test mapping creation failed");
    view = kernel.symbols.MapViewOfFile(mapping, 2, 0, 0, RACEROOM_MEMORY_SIZE);
    if (!view) throw new Error("Test mapping view failed");
    const first = snapshot();
    kernel.symbols.RtlCopyMemory(view, ptr(first), first.length);
    const read = reader.readLatest();
    expect(read?.equals(first)).toBe(true);
    const second = snapshot(0, 0.5);
    kernel.symbols.RtlCopyMemory(view, ptr(second), second.length);
    expect(reader.readLatest()?.equals(second)).toBe(true);
    expect(read?.equals(first)).toBe(true);
  } finally {
    reader.stop();
    if (view) kernel.symbols.UnmapViewOfFile(view);
    if (mapping) kernel.symbols.CloseHandle(mapping);
    kernel.close();
  }
});
