import { describe, expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { processTelemetryBatch, type TelemetryBatchFrame, type TelemetryBatchInput } from "../../src/batch";
import { ACEVO_PACKED_MAGIC, packTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { PHYSICS as EVO_PHYSICS, GRAPHICS_EVO, STATIC_EVO, ACEVO_CAR_LOCATION } from "@raceiq/capture-formats/ac-evo/structs";
import { readFileSync } from "node:fs";
import { decryptGT7Datagram } from "@raceiq/game-gt7/parser";
import { F1_HEADER_SIZE, F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";

function standingStartFrames(options: { startEvidence?: boolean; distanceScale?: number; duration?: number; flashback?: { from: number; to: number } } = {}): TelemetryBatchInput[] {
  let sequence = 0;
  const frames: TelemetryBatchInput[] = [{ type: "segment-context" }];
  const add = (id: number, time: number, body: Buffer) => {
    const data = Buffer.alloc(F1_HEADER_SIZE + body.length);
    data.writeUInt16LE(2025, 0);
    data[2] = 25; data[3] = 1; data[5] = 1; data[6] = id;
    data.writeBigUInt64LE(1n, 7);
    data.writeFloatLE(time, 15);
    data.writeUInt32LE(++sequence, 19);
    data.writeUInt32LE(sequence, 23);
    data[28] = 255;
    body.copy(data, F1_HEADER_SIZE);
    frames.push({ data, rawByteOffset: sequence * 100 });
  };
  const session = Buffer.alloc(125);
  session[6] = 15;
  session.writeUInt16LE(3000, 4);
  const lap = Buffer.alloc(57);
  lap[33] = 1;
  add(F1_PACKET_IDS.MOTION, 0, Buffer.alloc(60));
  add(F1_PACKET_IDS.SESSION, 0, session);
  add(F1_PACKET_IDS.LAP_DATA, 0, lap);
  add(F1_PACKET_IDS.CAR_TELEMETRY, 0, Buffer.alloc(60));
  if (options.startEvidence !== false) {
    add(F1_PACKET_IDS.EVENT, 0.01, Buffer.from("STLG\x05", "ascii"));
    add(F1_PACKET_IDS.EVENT, 0.02, Buffer.from("LGOT", "ascii"));
  }
  frames.push({ type: "segment-context-end" });
  const seconds = Array.from({ length: 61 }, (_, second) => second);
  if (options.flashback) {
    const { from, to } = options.flashback;
    seconds.splice(from + 1, 0, ...seconds.slice(to, from + 1));
  }
  for (const second of seconds) {
    const motion = Buffer.alloc(60);
    motion.writeFloatLE(-50 * (1 - second / 60), 0);
    const sample = Buffer.from(lap);
    sample.writeUInt32LE(second * 1000, 4);
    sample.writeFloatLE(second * (options.distanceScale ?? 50), 20);
    const packets: Array<[number, Buffer]> = [[F1_PACKET_IDS.MOTION, motion], [F1_PACKET_IDS.LAP_DATA, sample]];
    // The rewound time and distance must arrive in one emission to form a flashback.
    if (options.flashback) packets.reverse();
    for (const [id, body] of packets) add(id, second + 1, body);
  }
  const boundary = Buffer.from(lap);
  boundary[33] = 2;
  boundary.writeUInt32LE((options.duration ?? 60) * 1000, 0);
  boundary.writeFloatLE(3050, 24);
  add(F1_PACKET_IDS.LAP_DATA, 62, boundary);
  return frames;
}
function forzaFrame(lap: number, currentLap: number, lastLap: number, distance: number): Buffer {
  const data = Buffer.alloc(331);
  data.writeInt32LE(1, 0);
  data.writeUInt32LE((lap * 1000 + Math.trunc(currentLap * 10)) >>> 0, 4);
  data.writeFloatLE(currentLap, 292);
  data.writeFloatLE(lastLap, 288);
  data.writeFloatLE(0, 284);
  data.writeFloatLE(distance, 280);
  data.writeFloatLE(0, 232);
  data.writeFloatLE(0, 240);
  data.writeInt32LE(7, 212);
  data.writeInt32LE(3, 327);
  data.writeUInt16LE(lap, 300);
  return data;
}
function lapFrames(startOffset = 100): TelemetryBatchFrame[] {
  const frames = Array.from({ length: 35 }, (_, i) => ({ data: forzaFrame(1, i, 0, i * 100), rawByteOffset: startOffset + i * 335 }));
  frames.push({ data: forzaFrame(2, 0, 34, 3500), rawByteOffset: startOffset + 35 * 335 });
  return frames;
}

describe("processTelemetryBatch", () => {
  test("native standing starts relax only closure, not distance or timing quality", async () => {
    const clean = await processTelemetryBatch("f1-2025", standingStartFrames());
    expect(clean.laps[0]).toMatchObject({ classification: "grid_start", valid: true, invalidReason: null });
    const unknown = await processTelemetryBatch("f1-2025", standingStartFrames({ startEvidence: false }));
    expect(unknown.laps[0]).toMatchObject({ classification: null, valid: false, invalidReason: "start/end positions too far apart" });
    const short = await processTelemetryBatch("f1-2025", standingStartFrames({ distanceScale: 1 }));
    expect(short.laps[0]).toMatchObject({ classification: "grid_start", valid: false, invalidReason: "telemetry distance too short" });
    const mistimed = await processTelemetryBatch("f1-2025", standingStartFrames({ duration: 70 }));
    expect(mistimed.laps[0]).toMatchObject({ classification: "grid_start", valid: false, invalidReason: "telemetry lap time mismatch" });
  });
  test("keeps pre-flashback packets and invalidates an F1 lap after a long same-lap flashback", async () => {
    const result = await processTelemetryBatch("f1-2025", standingStartFrames({ flashback: { from: 40, to: 10 } }));
    expect(result.sessions).toHaveLength(1);
    expect(result.laps[0]).toMatchObject({ lapNumber: 1, valid: false, invalidReason: "rewind" });
    const distances = result.laps[0]!.packets.map((packet) => packet.DistanceTraveled);
    expect(distances).toContain(2000);
    expect(distances.lastIndexOf(500)).toBeGreaterThan(distances.indexOf(2000));
  });

  test("emits parsed lap at ordinal boundary with real offset and frame count", async () => {
    const result = await processTelemetryBatch("fm-2023", lapFrames());
    expect(result.sessions).toHaveLength(1);
    expect(result.laps).toHaveLength(1);
    expect(result.laps[0]).toMatchObject({ lapNumber: 1, lapTime: 34, byteOffset: 100, frameCount: 35, complete: true, sectors: null });
    expect(result.laps[0]!.packets).toHaveLength(35);
  });

  test.each([
    [true, "clean", true],
    [true, "cut", false],
    [true, "flicker", true],
    [false, "clean", true],
    [false, "cut", false],
    [false, "flicker", true],
    [false, "inherited", true],
  ] as const)("AC Evo native pitAtStart=%s validity=%s remains valid=%s", async (pitAtStart, validity, valid) => {
    const frames: TelemetryBatchFrame[] = [];
    const physics = Buffer.alloc(EVO_PHYSICS.SIZE);
    const stat = Buffer.alloc(STATIC_EVO.SIZE);
    for (let second = 0; second <= 91; second++) {
      const boundary = second === 91;
      const inPit = pitAtStart ? second < 20 : second >= 70;
      const nativeInvalid = !boundary && (
        validity === "inherited" ||
        validity === "cut" && second >= 45 ||
        validity === "flicker" && second === 45
      );
      const graphics = Buffer.alloc(GRAPHICS_EVO.SIZE);
      graphics.writeInt32LE(2, GRAPHICS_EVO.status.offset);
      graphics.writeInt32LE(boundary ? 1 : 0, GRAPHICS_EVO.total_lap_count.offset);
      graphics.writeInt32LE(boundary ? 0 : second * 1000, GRAPHICS_EVO.current_lap_time_ms.offset);
      graphics.writeInt32LE(boundary ? 90_000 : 0, GRAPHICS_EVO.last_laptime_ms.offset);
      graphics.writeFloatLE(second * 0.05, GRAPHICS_EVO.current_km.offset);
      graphics.writeUInt8(inPit ? 1 : 0, GRAPHICS_EVO.is_in_pit_lane.offset);
      graphics.writeInt32LE(
        inPit ? ACEVO_CAR_LOCATION.ACEVO_PITLANE : ACEVO_CAR_LOCATION.ACEVO_TRACK,
        GRAPHICS_EVO.car_location.offset,
      );
      graphics.writeUInt8(nativeInvalid ? 0 : 1, GRAPHICS_EVO.is_valid_lap.offset);
      frames.push({
        data: packTriplet(ACEVO_PACKED_MAGIC, 1, 1, physics, graphics, stat),
        timestampMs: second * 1000,
      });
    }
    const result = await processTelemetryBatch("ac-evo", frames);
    expect(result.laps).toHaveLength(1);
    const { complete, valid: actualValid, invalidReason, classification } = result.laps[0]!;
    expect({ complete, valid: actualValid, invalidReason, classification }).toEqual({
      complete: true,
      valid,
      invalidReason: valid ? null : "track limits",
      classification: pitAtStart ? "out_lap" : "in_lap",
    });
  });
  test("finalizes incomplete ordinal lap at EOF and preserves absent offsets", async () => {
    const withOffsets = await processTelemetryBatch("fm-2023", lapFrames().slice(0, 35));
    expect(withOffsets.laps).toHaveLength(1);
    expect(withOffsets.laps[0]).toMatchObject({ lapNumber: 1, byteOffset: 100, frameCount: 35, complete: false, valid: false });
    const withoutOffsets = await processTelemetryBatch("fm-2023", lapFrames().slice(0, 35).map(({ data }) => ({ data })));
    expect(withoutOffsets.laps[0]).toMatchObject({ byteOffset: null, frameCount: 0, complete: false });
  });

  test("trims running-start packets before ordinal EOF emission", async () => {
    const frames = [
      ...Array.from({ length: 5 }, (_, i) => ({ data: forzaFrame(1, 6 + i, 0, i * 10), rawByteOffset: 500 + i * 335 })),
      ...Array.from({ length: 35 }, (_, i) => ({ data: forzaFrame(1, i, 0, 500 + i * 100), rawByteOffset: 2175 + i * 335 })),
    ];
    const result = await processTelemetryBatch("fm-2023", frames);
    expect(result.laps).toHaveLength(1);
    expect(result.laps[0]).toMatchObject({ byteOffset: 500, frameCount: 40, complete: false });
    expect(result.laps[0]!.packets).toHaveLength(35);
    expect(result.laps[0]!.packets[0]!.CurrentLap).toBe(0);
  });

  test("trims running-start packets before completed ordinal emission", async () => {
    const frames = [
      ...Array.from({ length: 5 }, (_, i) => ({ data: forzaFrame(1, 6 + i, 0, i * 10), rawByteOffset: 500 + i * 335 })),
      ...Array.from({ length: 35 }, (_, i) => ({ data: forzaFrame(1, i, 0, 500 + i * 100), rawByteOffset: 2175 + i * 335 })),
      { data: forzaFrame(2, 0, 34, 4000), rawByteOffset: 2175 + 35 * 335 },
    ];
    const result = await processTelemetryBatch("fm-2023", frames);
    expect(result.laps[0]).toMatchObject({ complete: true, byteOffset: 500, frameCount: 40 });
    expect(result.laps[0]!.packets).toHaveLength(35);
    expect(result.laps[0]!.packets[0]!.CurrentLap).toBe(0);
  });
  test("uses packaged sector catalog when no host geometry override is supplied", async () => {
    const frames = Array.from({ length: 55 }, (_, i) => ({
      data: forzaFrame(1, i, 0, i * 100), rawByteOffset: 100 + i * 335,
    }));
    frames.push({ data: forzaFrame(2, 0, 54, 5500), rawByteOffset: 100 + 55 * 335 });
    const result = await processTelemetryBatch("fm-2023", frames);
    expect(result.laps[0]!.sectors).toEqual([19, 17, 18]);
  });
  test("classifies policy out-laps without marking them invalid", async () => {
    const policy = {
      resolveLapTime: (_packets: readonly TelemetryPacket[], next: TelemetryPacket) => next.LastLap,
      classifyPitCycle: () => "outlap" as const,
    };
    const result = await processTelemetryBatch("fm-2023", lapFrames(), { policies: { "fm-2023": policy } });
    expect(result.laps[0]).toMatchObject({ classification: "out_lap", valid: true, invalidReason: null });
  });
  test("context primes parser without emitting telemetry; segment boundary resets lifecycle", async () => {
    const frames = lapFrames();
    const withContext = await processTelemetryBatch("fm-2023", [
      { type: "segment-context" }, frames[0]!, { type: "segment-context-end" }, ...frames,
      { type: "segment-boundary" }, ...lapFrames(20_000),
    ]);
    expect(withContext.sessions).toHaveLength(2);
    expect(withContext.laps).toHaveLength(2);
    expect(withContext.laps.map(lap => lap.byteOffset)).toEqual([100, 20_000]);
    expect(withContext.laps.every(lap => lap.packets.length === 35)).toBe(true);
  });

  test("returns empty outcomes for empty complete payload", async () => {
    expect(await processTelemetryBatch("fm-2023", [])).toEqual({ sessions: [], laps: [] });
  });
});

test("GT7 batch replay starts the lap at the native timer even when the lap count does not change", async () => {
  const wire = readFileSync(new URL("../../../game-gt7/test/fixtures/gt7-format-c-packet.udp", import.meta.url));
  const raw = decryptGT7Datagram(wire)!;
  const frames: TelemetryBatchFrame[] = [];
  const add = (lap: number, ms: number, lastMs: number, x: number, z: number) => {
    const packet = Buffer.from(raw);
    packet.writeUInt16LE(lap, 0x74);
    packet.writeInt32LE(lastMs, 0x7c);
    packet.writeInt32LE(ms, 0x15c);
    packet.writeFloatLE(x, 0x04);
    packet.writeFloatLE(z, 0x0c);
    packet.writeFloatLE(50, 0x4c);
    const data = Buffer.from(wire);
    for (let index = 0; index < data.length; index++) data[index] = data[index]! ^ raw[index]! ^ packet[index]!;
    frames.push({ data, rawByteOffset: frames.length * 380, timestampMs: 1000 + frames.length * 200 });
  };
  add(1, 0, 0, 800, 0);
  add(1, 0, 0, 825, 0);
  for (let index = 0; index <= 60; index++) {
    const angle = index / 60 * 2 * Math.PI;
    add(1, index * 200 + 17, 0, 100 * Math.sin(angle), 100 * Math.cos(angle));
  }
  add(2, 0, 12_017, 0, 100);
  const result = await processTelemetryBatch("gt7", frames);
  expect(result.laps[0]).toMatchObject({ lapNumber: 1, lapTime: 12.017, valid: true, complete: true, byteOffset: 760, frameCount: 61 });
});
