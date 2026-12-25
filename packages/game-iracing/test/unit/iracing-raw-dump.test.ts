import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { registerGame } from "@raceiq/shared/games/registry";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { getRecordingFrequencyHz, setRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";
import {
  IRACING_DUMP_VERSION,
  IRACING_RAW_RECORD_ROW,
  IRACING_RAW_RECORD_SESSION_INFO,
  IRACING_RAW_RECORD_VARIABLE_HEADERS,
  readIRacingFrames,
  readIRacingRawRecords,
} from "@raceiq/capture-formats/iracing/dump";
import { IRacingVariableTable, IRSDK_VAR_HEADER_SIZE, IRSDKVariableType } from "@raceiq/capture-formats/iracing/variable-table";
import { iracingServerAdapter } from "../../src/index";
import { IRacingRawDumpReader, type IRacingRawMemoryTap } from "../../src/raw-dump-reader";
import { IRacingRecorder } from "../../src/recorder";
import type { IRacingSdkSnapshot } from "../../src/sdk-reader";
import { IRacingTelemetrySource } from "../../src/source";

registerGame(iracingServerAdapter);
registerServerGame(iracingServerAdapter);

const LEGACY_FIXTURE = "packages/test-fixtures/artifacts/sessions/iracing-road-america-gt3.bin.gz";
const HEADER = 112;
const ROW_LENGTH = 32;
const YAML_CAPACITY = 4096;
// Channels: SessionTick@0, Speed@8, FutureChannel(unknown to RaceIQ)@24
const VARS = [
  { name: "SessionTick", type: IRSDKVariableType.Int, offset: 0 },
  { name: "Speed", type: IRSDKVariableType.Float, offset: 8 },
  { name: "FutureChannel", type: IRSDKVariableType.Double, offset: 24 },
];

const yaml = (car: string) => `
WeekendInfo:
  TrackID: 99
  TrackLength: 6.515 km
  TrackDisplayName: Road America
  SessionID: 123
  SubSessionID: 456
DriverInfo:
  DriverCarIdx: 7
  Drivers:
  - CarIdx: 7
    CarID: 42
    CarScreenName: ${car}
`;

/** Fake irsdk shared memory behind the tap interface. */
class FakeTap implements IRacingRawMemoryTap {
  connected = false;
  closed = false;
  private readonly bytes: Buffer;
  private readonly yamlOffset = HEADER + VARS.length * IRSDK_VAR_HEADER_SIZE;
  private readonly rowsOffset = this.yamlOffset + YAML_CAPACITY;
  private update = 0;
  constructor() {
    this.bytes = Buffer.alloc(this.rowsOffset + 2 * ROW_LENGTH);
    const h = this.bytes;
    h.writeInt32LE(2, 0);
    h.writeInt32LE(1, 4);
    h.writeInt32LE(YAML_CAPACITY, 16);
    h.writeInt32LE(this.yamlOffset, 20);
    h.writeInt32LE(VARS.length, 24);
    h.writeInt32LE(HEADER, 28);
    h.writeInt32LE(2, 32);
    h.writeInt32LE(ROW_LENGTH, 36);
    for (let slot = 0; slot < 2; slot++) h.writeInt32LE(this.rowsOffset + slot * ROW_LENGTH, 52 + slot * 16);
    VARS.forEach((v, i) => {
      const at = HEADER + i * IRSDK_VAR_HEADER_SIZE;
      h.writeInt32LE(v.type, at);
      h.writeInt32LE(v.offset, at + 4);
      h.writeInt32LE(1, at + 8);
      h.write(v.name, at + 16, 31, "utf8");
    });
  }
  get size() { return this.bytes.length; }
  connect() { this.connected = true; return true; }
  copy(offset = 0, length = this.bytes.length - offset) { return Buffer.from(this.bytes.subarray(offset, offset + length)); }
  close() { this.closed = true; }
  setYaml(text: string) {
    this.bytes.fill(0, this.yamlOffset, this.yamlOffset + YAML_CAPACITY);
    this.bytes.write(text, this.yamlOffset, "utf8");
    this.bytes.writeInt32LE(++this.update, 12);
  }
  push(tick: number, speed: number) {
    const slot = tick % 2;
    const at = this.rowsOffset + slot * ROW_LENGTH;
    this.bytes.fill(0, at, at + ROW_LENGTH);
    this.bytes.writeInt32LE(tick, at);
    this.bytes.writeFloatLE(speed, at + 8);
    this.bytes.writeDoubleLE(1000.5 + tick, at + 24);
    this.bytes.writeInt32LE(tick, 48 + slot * 16);
  }
}

describe("iRacing raw dump records", () => {
  let dir: string;
  let nowMs = 0;
  let previousFrequency: ReturnType<typeof getRecordingFrequencyHz>;
  let clockSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "iracing-raw-dump-"));
    previousFrequency = getRecordingFrequencyHz();
    setRecordingFrequencyHz(100);
    nowMs = 0;
    clockSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
  });
  afterEach(() => {
    clockSpy.mockRestore();
    setRecordingFrequencyHz(previousFrequency);
    rmSync(dir, { recursive: true, force: true });
  });

  test("processed frames equal the live dispatch; raw records keep unknown channels and NaN", async () => {
    const tap = new FakeTap();
    tap.setYaml(yaml("GT3 Test Car"));
    const recorder = new IRacingRecorder();
    const dispatched: Buffer[] = [];
    let tick = 0;
    // Scripted stand-in for the unchanged production reader.
    const prod = {
      start() {},
      async stop() {},
      readLatest(): IRacingSdkSnapshot {
        tick++;
        return {
          tick,
          sessionInfoUpdate: tick >= 4 ? 2 : 1,
          sessionInfo: yaml(tick >= 4 ? "GT3 Updated Car" : "GT3 Test Car"),
          values: { SessionTick: tick, SessionNum: 0, Speed: 40 + tick },
        };
      },
    };
    const source = new IRacingTelemetrySource({
      reader: new IRacingRawDumpReader(prod, recorder, tap),
      recorder,
      recordingEnabled: true,
      recordingDir: dir,
      pollIntervalMs: 60_000,
      dispatchRawFrame: async (frame) => { dispatched.push(Buffer.from(frame)); },
    });
    source.start();
    try {
      for (let t = 1; t <= 6; t++) {
        if (t === 4) tap.setYaml(yaml("GT3 Updated Car"));
        tap.push(t, t === 3 ? Number.NaN : 40 + t);
        nowMs = t * 10;
        expect(await source.pollOnce()).toBe(true);
      }
    } finally {
      await source.stop();
    }
    expect(tap.closed).toBe(true);

    const path = recorder.path!;
    const bytes = readFileSync(path);
    expect(bytes.readUInt32LE(8)).toBe(IRACING_DUMP_VERSION);
    expect(bytes.readUInt32LE(12)).toBe(6);
    const frames = readIRacingFrames(path);
    expect(frames).toEqual(dispatched);
    expect(frames).toHaveLength(6);

    const raw = readIRacingRawRecords(path);
    const ofType = (type: number) => raw.filter((r) => r.type === type);
    expect(ofType(IRACING_RAW_RECORD_ROW)).toHaveLength(6);
    expect(ofType(IRACING_RAW_RECORD_VARIABLE_HEADERS)).toHaveLength(1);
    expect(ofType(IRACING_RAW_RECORD_SESSION_INFO)).toHaveLength(2);
    for (const r of raw) {
      expect(r.wallMs).toBeGreaterThan(0);
      expect(Number.isFinite(r.monoMs)).toBe(true);
    }
    const table = new IRacingVariableTable(ofType(IRACING_RAW_RECORD_VARIABLE_HEADERS)[0]!.body, ROW_LENGTH);
    const rows = ofType(IRACING_RAW_RECORD_ROW).map((r) => r.body.subarray(4));
    expect(rows.map((row) => table.read(row, "FutureChannel"))).toEqual([1, 2, 3, 4, 5, 6].map((t) => 1000.5 + t));
    expect(rows[2]!.readFloatLE(8)).toBeNaN();
  });

  test("legacy v2 dumps still decode and have no raw records", () => {
    const raw = gunzipSync(readFileSync(LEGACY_FIXTURE));
    expect(raw.readUInt32LE(8)).toBe(2);
    expect(readIRacingFrames(LEGACY_FIXTURE)).toHaveLength(138);
    expect(readIRacingRawRecords(LEGACY_FIXTURE)).toEqual([]);
  });
});
