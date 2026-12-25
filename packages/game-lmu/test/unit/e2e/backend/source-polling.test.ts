import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { LMUSharedMemoryReader } from "@raceiq/game-lmu/test-support/memory-reader";
import { LMUTelemetrySource } from "@raceiq/game-lmu/source";
import { decodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { LMU_SCORING_INFO, LMU_SCORING_INFO_OFFSET, LMU_SCORING_VEHICLE, LMU_SCORING_VEHICLES_OFFSET, LMU_SHARED_MEMORY_SIZE, LMU_TELEMETRY, LMU_TELEMETRY_HEADER_OFFSET, LMU_TELEMETRY_INFO_OFFSET } from "@raceiq/capture-formats/lmu/layout";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import { playerMemory } from "../../../support/player-memory";

const ELAPSED = LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime;
const IN_REALTIME = LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.inRealtime;

function harness() {
  const memory = playerMemory();
  const copies = { full: 0, bytes: 0 };
  let afterFullCopy: (() => void) | null = null;
  const reader = new LMUSharedMemoryReader();
  Object.assign(reader as object, {
    mapped: { dataHandle: 1, dataView: 0 },
    ffiPointer: (view: Buffer, offset = 0) => view.subarray(offset),
    kernel32: { symbols: {
      RtlCopyMemory(destination: Buffer, source: number, size: number) {
        memory.copy(destination, 0, source, source + size);
        copies.bytes += size;
        if (size !== LMU_SHARED_MEMORY_SIZE) return;
        copies.full++;
        afterFullCopy?.();
      },
      UnmapViewOfFile: () => true,
      CloseHandle: () => true,
    } },
  });
  const frames: Buffer[] = [];
  const unavailable: LmuLiveContext[] = [];
  const contexts: LmuLiveContext[] = [];
  const source = new LMUTelemetrySource({
    rest: false, reader,
    dispatchRawFrame: async (frame) => { frames.push(frame); },
    publishUnavailable: (context) => { unavailable.push(context); },
    publishScoringContext: (context) => { contexts.push(context); },
  });
  return { memory, copies, source, frames, unavailable, contexts, onFullCopy(hook: (() => void) | null) { afterFullCopy = hook; } };
}

describe("LMU polling", () => {
  let nowMs = 0;
  let clock: { mockRestore(): void };
  beforeEach(() => { nowMs = 5_000; clock = spyOn(performance, "now").mockImplementation(() => nowMs); });
  afterEach(() => { clock.mockRestore(); });

  test("unchanged polls copy only the peeked fields and a clock change yields one frame", async () => {
    const { memory, copies, source, frames } = harness();
    try {
      expect(await source.pollOnce()).toBe(true);
      expect(copies.full).toBe(2);
      copies.bytes = 0;
      for (let poll = 0; poll < 5; poll++) { nowMs += 2; expect(await source.pollOnce()).toBe(false); }
      expect(copies.full).toBe(2);
      expect(copies.bytes).toBeLessThan(5 * 1024);

      memory.writeDoubleLE(10.01, ELAPSED);
      for (let poll = 0; poll < 3; poll++) { nowMs += 2; await source.pollOnce(); }
      expect(frames.map((frame) => decodeLMUSourceFrame(frame)!.telemetry.readDoubleLE(LMU_TELEMETRY.elapsedTime))).toEqual([10, 10.01]);
      expect(copies.full).toBe(4);
    } finally { await source.stop(); }
  });

  test("a frozen clock still goes stale while its polls are skipped", async () => {
    const { source, copies, unavailable } = harness();
    try {
      await source.pollOnce();
      nowMs += 1_000;
      await source.pollOnce();
      expect(unavailable).toHaveLength(0);
      expect(copies.full).toBe(2);
      nowMs += 1;
      expect(await source.pollOnce()).toBe(false);
      expect(unavailable.map((context) => context.status)).toEqual(["unavailable"]);
    } finally { await source.stop(); }
  });

  test("pause and garage changes invalidate at a frozen clock, and leaving pause resumes capture", async () => {
    const { memory, source, copies, frames, unavailable } = harness();
    try {
      await source.pollOnce();
      memory.writeUInt8(0, IN_REALTIME);
      await source.pollOnce();
      expect(unavailable).toHaveLength(1);
      const paused = copies.full;
      for (let poll = 0; poll < 3; poll++) await source.pollOnce();
      expect(copies.full).toBe(paused);

      memory.writeUInt8(1, IN_REALTIME);
      expect(await source.pollOnce()).toBe(true);
      expect(frames).toHaveLength(2);
      memory.writeUInt8(1, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.inGarageStall);
      expect(await source.pollOnce()).toBe(false);
      expect(unavailable).toHaveLength(2);
      const garaged = copies.full;
      await source.pollOnce();
      expect(copies.full).toBe(garaged);
      memory.writeUInt8(0, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.inGarageStall);
      expect(await source.pollOnce()).toBe(true);
    } finally { await source.stop(); }
  });

  test("new REST data publishes at an unchanged clock", async () => {
    const { source, copies, frames } = harness();
    const rest = { revision: 1, activate() {}, stop() {}, snapshot: () => [] };
    Object.assign(source as object, { rest });
    try {
      expect(await source.pollOnce()).toBe(true);
      expect(await source.pollOnce()).toBe(false);
      expect(copies.full).toBe(2);
      rest.revision++;
      expect(await source.pollOnce()).toBe(true);
      expect(await source.pollOnce()).toBe(false);
      expect(frames).toHaveLength(2);
      expect(copies.full).toBe(4);
    } finally { await source.stop(); }
  });

  test("a snapshot torn after its peek is retried, never accepted", async () => {
    const { memory, source, frames, onFullCopy } = harness();
    try {
      await source.pollOnce();
      memory.writeDoubleLE(10.01, ELAPSED);
      onFullCopy(() => { onFullCopy(null); memory.writeDoubleLE(10.02, ELAPSED); });
      expect(await source.pollOnce()).toBe(false);
      expect(frames).toHaveLength(1);
      expect(await source.pollOnce()).toBe(true);
      expect(decodeLMUSourceFrame(frames[1]!)!.telemetry.readDoubleLE(LMU_TELEMETRY.elapsedTime)).toBe(10.02);
    } finally { await source.stop(); }
  });

  test("scoring-only polls skip repeats and publish the next scoring update", async () => {
    const { memory, source, copies, contexts } = harness();
    memory.writeUInt8(0, LMU_TELEMETRY_HEADER_OFFSET + 2);
    try {
      expect(await source.pollOnce()).toBe(true);
      expect(await source.pollOnce()).toBe(false);
      expect(copies.full).toBe(2);
      memory.writeDoubleLE(10.2, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.currentElapsedTime);
      expect(await source.pollOnce()).toBe(true);
      expect(contexts).toHaveLength(2);
    } finally { await source.stop(); }
  });
});
