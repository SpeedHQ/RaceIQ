import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { resolve } from "node:path";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { FM_2023_LAP_DETECTOR_POLICY } from "@raceiq/game-fm-2023/lap-policy";
import { processTelemetryBatch, type TelemetryBatchFrame, type TelemetryBatchInput } from "../../src/batch";
import { readKunosFrames, type KunosDumpGameId } from "@raceiq/capture-formats/kunos/dump";
import { ACEVO_PACKED_MAGIC, ACC_PACKED_MAGIC, packTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { readIRacingFrames } from "@raceiq/capture-formats/iracing/dump";

function udpFixtureFrames(path: string): TelemetryBatchFrame[] {
  const bytes = gunzipSync(readFileSync(path));
  const frames: TelemetryBatchFrame[] = [];
  for (let offset = 0; offset + 4 <= bytes.length;) {
    const length = bytes.readUInt32LE(offset);
    const frameOffset = offset + 4;
    if (length === 0 || frameOffset + length > bytes.length) break;
    frames.push({ data: bytes.subarray(frameOffset, frameOffset + length), rawByteOffset: frameOffset });
    offset = frameOffset + length;
  }
  return frames;
}

function kunosFixtureFrames(gameId: KunosDumpGameId, path: string, withOffsets: boolean): TelemetryBatchFrame[] {
  const magic = gameId === "acc" ? ACC_PACKED_MAGIC : ACEVO_PACKED_MAGIC;
  return readKunosFrames(gameId, path).map((frame, index) => ({
    data: packTriplet(magic, 1, 1, frame.physics, frame.graphics, frame.staticData),
    ...(withOffsets ? { rawByteOffset: index * 100 } : {}),
  }));
}

function sessionFixtureInputs(path: string): TelemetryBatchInput[] {
  const bytes = gunzipSync(readFileSync(path));
  return [...iterateSessionCaptureRecords(bytes)].map(record => {
    if (record.kind === "frame") return { data: record.frame, rawByteOffset: record.offset, ...(record.frameTimeMs === undefined ? {} : { frameTimeMs: record.frameTimeMs }) };
    if (record.kind === "segment-boundary") return { type: "segment-boundary" };
    if (record.kind === "segment-context") return { type: "segment-context" };
    return { type: "segment-context-end" };
  });
}

describe("processTelemetryBatch", () => {
  test("parses committed FM race capture through session and lap transitions", async () => {
    const frames = udpFixtureFrames(resolve(import.meta.dir, "../../../test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z.bin.gz"));
    expect(frames).toHaveLength(11_912);
    const result = await processTelemetryBatch("fm-2023", frames);
    expect(result.sessions.map(({ sessionKey, carId, trackId }) => ({ sessionKey, carId, trackId }))).toEqual([
      { sessionKey: 1, carId: "3631", trackId: "5" },
      { sessionKey: 2, carId: "3631", trackId: "5" },
    ]);
    expect(result.laps.map(({ sessionKey, lapNumber, lapTime, valid, invalidReason, frameCount, complete, byteOffset }) => ({
      sessionKey, lapNumber, lapTime, valid, invalidReason, frameCount, complete, byteOffset,
    }))).toEqual([
      { sessionKey: 1, lapNumber: 0, lapTime: 13_207.646484375, valid: false, invalidReason: "incomplete at end of input", frameCount: 2, complete: false, byteOffset: 78_729 },
      { sessionKey: 2, lapNumber: 0, lapTime: 53.954795837402344, valid: true, invalidReason: null, frameCount: 4_704, complete: true, byteOffset: 1_116_559 },
      { sessionKey: 2, lapNumber: 1, lapTime: 51.28666687011719, valid: true, invalidReason: null, frameCount: 3_077, complete: true, byteOffset: 2_692_399 },
      { sessionKey: 2, lapNumber: 2, lapTime: 10.968429565429688, valid: false, invalidReason: "incomplete at end of input", frameCount: 654, complete: false, byteOffset: 3_723_194 },
    ]);
    expect(result.laps.map(({ classification }) => classification)).toEqual([null, "pace", "pace", null]);
  });

  test("finalizes ACC capture silently at EOF and preserves only supplied offsets", async () => {
    const path = resolve(import.meta.dir, "../../../test-fixtures/artifacts/sessions/acc-2026-04-10T02-59-28-972Z.bin.gz");
    const withOffsets = await processTelemetryBatch("acc", kunosFixtureFrames("acc", path, true));
    const withoutOffsets = await processTelemetryBatch("acc", kunosFixtureFrames("acc", path, false));
    expect(withOffsets.sessions).toHaveLength(1);
    expect(withOffsets.laps.length).toBeGreaterThan(0);
    expect(withOffsets.laps.at(-1)).toMatchObject({ complete: false, valid: false, byteOffset: expect.any(Number) });
    expect(withoutOffsets.laps.at(-1)).toMatchObject({ complete: false, valid: false, byteOffset: null, frameCount: 0 });
  });

  test("processes complete AC Evo capture with its own packet magic and policy", async () => {
    const path = resolve(import.meta.dir, "../../../test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz");
    const result = await processTelemetryBatch("ac-evo", kunosFixtureFrames("ac-evo", path, true));
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]).toMatchObject({ gameId: "ac-evo", carId: "Porsche 992 GT3 R Rennsport" });
    expect(result.laps.map(({ lapNumber, lapTime, complete, valid, invalidReason, byteOffset, frameCount }) => ({
      lapNumber, lapTime, complete, valid, invalidReason, byteOffset, frameCount,
    }))).toEqual([
      { lapNumber: 1, lapTime: 92.421, complete: true, valid: false, invalidReason: "track limits", byteOffset: 17_100, frameCount: 6_864 },
      { lapNumber: 2, lapTime: 101.358, complete: true, valid: false, invalidReason: "track limits", byteOffset: 703_400, frameCount: 6_434 },
      { lapNumber: 3, lapTime: 109.441, complete: false, valid: false, invalidReason: "incomplete at end of input", byteOffset: 1_346_700, frameCount: 6_940 },
    ]);
    expect(result.laps[0]).toMatchObject({ classification: "out_lap", valid: false, invalidReason: "track limits" });
  });
  test("merges host pit transition with policy pit evidence", async () => {
    const frames = udpFixtureFrames(resolve(import.meta.dir, "../../../test-fixtures/artifacts/sessions/fm-2023-with-pitting.bin.gz"));
    const policy = {
      ...FM_2023_LAP_DETECTOR_POLICY,
      resolveLapTime: (_packets: readonly TelemetryPacket[], next: TelemetryPacket) => next.LastLap,
      classifyPitCycle: () => "outlap" as const,
    };
    const result = await processTelemetryBatch("fm-2023", frames, { policies: { "fm-2023": policy } });
    expect(result.laps.some(lap => lap.classification === "pit_lap")).toBe(true);
  });

  test("accepts authoritative iRacing complete-lap-start context on committed capture", async () => {
    const path = resolve(import.meta.dir, "../../../test-fixtures/artifacts/sessions/iracing-road-america-gt3.bin.gz");
    const frames = readIRacingFrames(path).map((data, index) => ({ data, rawByteOffset: index }));
    expect(frames.length).toBeGreaterThan(0);
    const result = await processTelemetryBatch("iracing", [
      { type: "segment-context", completeLapStart: true }, frames[0]!, { type: "segment-context-end" }, ...frames.slice(1),
    ]);
    expect(result.sessions).toHaveLength(1);
    expect(result.laps.slice(0, 1)).toMatchObject([{
      lapNumber: 1, lapTime: 31.917, byteOffset: 1, frameCount: 65, complete: true, valid: true, classification: "pace",
    }]);
  });
  test("preserves canonical F1 session, lap, offset, and timing results", async () => {
    const path = resolve(import.meta.dir, "../../../test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz");
    const result = await processTelemetryBatch("f1-2025", sessionFixtureInputs(path));
    expect(result.sessions.map(({ sessionKey, carId, trackId }) => ({ sessionKey, carId, trackId }))).toEqual([
      { sessionKey: 1, carId: "", trackId: "19" },
      { sessionKey: 2, carId: "41", trackId: "19" },
    ]);
    expect(result.laps.slice(0, 2).map(({ sessionKey, lapNumber, lapTime, valid, invalidReason, frameCount, complete, byteOffset, sectors }) => ({
      sessionKey, lapNumber, lapTime, valid, invalidReason, frameCount, complete, byteOffset, sectors,
    }))).toEqual([
      { sessionKey: 2, lapNumber: 1, lapTime: 81.535, valid: false, invalidReason: "start/end positions too far apart", frameCount: 27_312, complete: true, byteOffset: 1_833_094, sectors: [32.099, 29.003, 20.433] },
      { sessionKey: 2, lapNumber: 2, lapTime: 79.328, valid: true, invalidReason: null, frameCount: 26_508, complete: true, byteOffset: 32_468_053, sectors: [29.751, 29.382, 20.194999999999997] },
    ]);
  });
});
