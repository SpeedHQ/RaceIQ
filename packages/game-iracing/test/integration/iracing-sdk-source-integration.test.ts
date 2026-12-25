import { registerGame } from "@raceiq/shared/games/registry";
import { iracingServerAdapter } from "../../src/index";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  captureIRacingParserCheckpoint, createIRacingParserState, normalizeIRacingFrame,
  projectIRacingLapIndex, restoreIRacingParserCheckpoint,
} from "../../src/normalizer";
import {
  iracingActorFromSessionInfo,
  type IRacingFrameReader,
  IRacingTelemetrySource,
} from "../../src/source";
import type { IRacingSdkSnapshot } from "../../src/sdk-reader";
import {
  createIRacingSourceDecoderState,
  decodeIRacingSourceFrame,
  IRacingSourceFrameEncoder,
  type IRacingSourceFrameV3,
} from "@raceiq/capture-formats/iracing/source-frame";
import { iracingParser } from "../../src/game-parser";
import { resolveDriverAttribution } from "@raceiq/shared/driver-attribution";
import { parsePacket } from "@raceiq/backend-core/games/packet-dispatch";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { timerResolutionRefCount } from "@raceiq/game-sdk/games/shared/win-timer-resolution";
import { IRacingRecorder } from "../../src/recorder";
import { readIRacingFrames } from "@raceiq/capture-formats/iracing/dump";
import {
  iracingAdapter,
  rememberIRacingIdentity,
} from "@raceiq/game-iracing-metadata/index";
import { getRecordingFrequencyHz, setRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";

registerGame(iracingServerAdapter);
registerServerGame(iracingServerAdapter);
import { sampleFrame, } from "../support/games/iracing-sdk";
import { ReplayedIRacingFrameReader } from "../support/recordings/replayed-iracing-frame-reader";

const IRACING_FIXTURE =
  "packages/test-fixtures/artifacts/sessions/iracing-road-america-gt3.bin.gz";
class CapturingIRacingRecorder extends IRacingRecorder {
  readonly frames: Buffer[] = [];
  stopped = false;

  override get recording(): boolean {
    return true;
  }

  override start(): string {
    return "memory://iracing.bin";
  }

  override writeFrame(frame: Buffer): void {
    this.frames.push(Buffer.from(frame));
  }

  override async stop(): Promise<void> {
    this.stopped = true;
  }
}

describe("iRacing source ownership integration", () => {
  test("active UserID creates a source actor; missing active UserID stays absent", () => {
    const sessionInfo = [
      "DriverInfo:",
      "  DriverCarIdx: 7",
      "  Drivers:",
      "  - CarIdx: 7",
      "    UserID: 222",
      "    UserName: example",
    ].join("\n");
    expect(iracingActorFromSessionInfo(sessionInfo, "s-1", 1500, "iracing:s-1")).toEqual({
      gameId: "iracing",
      source: "iracing-sdk-session-info",
      actorId: "222",
      bindingScope: "installation",
      sessionId: "s-1",
      clockDomain: "iracing:s-1",
      observedAtMs: 1500,
    });
    expect(iracingActorFromSessionInfo(sessionInfo.replace("UserID: 222", "UserID: 0"), "s-1", 1500, "iracing:s-1"))
      .toBeNull();
    expect(iracingActorFromSessionInfo(sessionInfo, "", 1500, "iracing:s-1")).toBeNull();
  });
  test("normalizes current DriverCarIdx UserID as native actor, not car slot", () => {
    const sessionInfo = [
      "DriverInfo:",
      "  DriverCarIdx: 7",
      "  Drivers:",
      "  - CarIdx: 7",
      "    UserID: 222",
    ].join("\n");
    const frame = {
      ...sampleFrame(),
      schemaVersion: 3 as const,
      sessionInfo,
      sessionInfoUpdate: 1,
    };
    expect(normalizeIRacingFrame(frame).driverActor).toMatchObject({
      gameId: "iracing",
      source: "iracing-sdk-session-info",
      actorId: "222",
      sessionId: "456:123:2",
      clockDomain: "iracing-session:456:123:2",
      observedAtMs: 125_500,
    });
    expect(normalizeIRacingFrame(sampleFrame()).driverActor).toBeNull();
  });
  test("fractional native SessionTime resolves Self without accepting genuinely future actor evidence", () => {
    const sessionInfo = "DriverInfo:\n  DriverCarIdx: 7\n  Drivers:\n  - CarIdx: 7\n    UserID: 222\n";
    const frame: IRacingSourceFrameV3 = { ...sampleFrame(), schemaVersion: 3, sessionInfo, sessionInfoUpdate: 1,
      values: { ...sampleFrame().values, SessionTime: 125.50075 } };
    const packet = normalizeIRacingFrame(frame);
    const actor = packet.driverActor!;
    const observation = { actor, gameId: actor.gameId, source: actor.source, sessionId: actor.sessionId,
      clockDomain: actor.clockDomain, observedAtMs: packet.CurrentRaceTime * 1000, maxAgeMs: 2_000,
      bindings: [{ gameId: actor.gameId, source: actor.source, actorId: "222", revision: 1 }] };
    expect(actor.observedAtMs).toBe(packet.CurrentRaceTime * 1000);
    expect(resolveDriverAttribution(observation).attribution).toBe("Self");
    expect(resolveDriverAttribution({ ...observation, actor: { ...actor, observedAtMs: actor.observedAtMs + 0.0001 } }).attribution)
      .toBe("Unknown");
  });

  test("restored native metadata keeps physics but requires genuine session metadata before driver proof", () => {
    const sessionInfo = "DriverInfo:\n  DriverCarIdx: 7\n  Drivers:\n  - CarIdx: 7\n    UserID: 222\n";
    const initial: IRacingSourceFrameV3 = { ...sampleFrame(), schemaVersion: 3, sessionInfo, sessionInfoUpdate: 1 };
    const encoder = new IRacingSourceFrameEncoder();
    const state = iracingParser.createParserState();
    expect(iracingParser.tryParse(encoder.encode(initial), state)?.driverActor?.actorId).toBe("222");
    const restored = iracingParser.restoreParserCheckpoint!(iracingParser.createParserState(), captureIRacingParserCheckpoint(state));
    const next: IRacingSourceFrameV3 = { ...initial,
      values: { ...initial.values, SessionTime: 125.75, SessionTick: 7531, Speed: 70 } };
    const cached = iracingParser.tryParse(encoder.encode(next), restored)!;
    expect(cached.CurrentRaceTime).toBe(125.75);
    expect(cached.Speed).toBe(70);
    expect(cached.driverActor).toBeNull();
    const actualMetadata = new IRacingSourceFrameEncoder().encode(next);
    expect(iracingParser.tryParse(actualMetadata, restored)?.driverActor?.actorId).toBe("222");
    iracingParser.invalidateDriverEvidence!(restored);
    const later = { ...next, values: { ...next.values, SessionTime: 126, SessionTick: 7532, Speed: 65 } };
    const invalidated = iracingParser.tryParse(encoder.encode(later), restored)!;
    expect(invalidated.Speed).toBe(65);
    expect(invalidated.driverActor).toBeNull();
  });
  test("repeated start owns one polling loop and stop releases it", async () => {
    const callbacks = new Map<number, () => void>();
    let nextTimerId = 0;
    let starts = 0;
    let reads = 0;
    const timerSpy = spyOn(globalThis, "setInterval").mockImplementation(((callback: TimerHandler, ..._args: unknown[]) => {
      const id = ++nextTimerId;
      callbacks.set(id, callback as () => void);
      return id as never;
    }) as typeof setInterval);
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((id) => {
      callbacks.delete(Number(id));
    });
    const initialRefCount = timerResolutionRefCount();
    const source = new IRacingTelemetrySource({
      reader: {
        start() { starts++; },
        async stop() {},
        readLatest() { reads++; return null; },
      },
    });
    try {
      source.start();
      source.start();
      for (const callback of callbacks.values()) callback();
      expect(starts).toBe(1);
      expect(reads).toBe(1);
      if (process.platform === "win32") expect(timerResolutionRefCount()).toBe(initialRefCount + 1);
      await source.stop();
      for (const callback of callbacks.values()) callback();
      expect(reads).toBe(1);
      expect(callbacks.size).toBe(0);
      expect(timerResolutionRefCount()).toBe(initialRefCount);
    } finally {
      await source.stop();
      timerSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  test.skipIf(process.platform !== "win32")("holds high-resolution timer while polling iRacing", async () => {
    const initialRefCount = timerResolutionRefCount();
    const reader: IRacingFrameReader = { start() {}, async stop() {}, readLatest: () => null };
    const source = new IRacingTelemetrySource({ reader, pollIntervalMs: 1000 });
    source.start();
    try {
      expect(timerResolutionRefCount()).toBe(initialRefCount + 1);
    } finally {
      await source.stop();
    }
    expect(timerResolutionRefCount()).toBe(initialRefCount);
  });

  test("parsing a historical frame cannot overwrite live identity", () => {
    const carOrdinal = 901_042;
    const trackOrdinal = 901_099;
    rememberIRacingIdentity({
      carId: carOrdinal,
      carName: "Live GT3",
      trackId: trackOrdinal,
      trackName: "Live Raceway",
    });

    const historical = sampleFrame();
    historical.session = {
      ...historical.session,
      carId: carOrdinal,
      carName: "Old Capture GT3",
      trackId: trackOrdinal,
      trackName: "Old Capture Raceway",
    };
    normalizeIRacingFrame(historical);

    expect(iracingAdapter.getCarName(String(carOrdinal))).toBe("Live GT3");
    expect(iracingAdapter.getTrackName(String(trackOrdinal))).toBe("Live Raceway");
  });

  test("translates iRacing gear and weather into canonical dashboard fields", () => {
    const reverse = sampleFrame();
    reverse.values = {
      ...reverse.values,
      Gear: -1,
      Precipitation: 0.42,
      TrackWetness: 5,
    };
    const reversePacket = normalizeIRacingFrame(reverse);
    expect(reversePacket.Gear).toBe(0);
    expect(reversePacket.RainPercent).toBe(42);
    expect(projectIRacingLapIndex(reverse)).toMatchObject({ RainPercent: 42, AirTemp: reversePacket.AirTemp, TrackTemp: reversePacket.TrackTemp });
    expect(reversePacket.iracing?.trackWetness).toBe(5);

    const neutral = sampleFrame();
    neutral.values = {
      ...neutral.values,
      Gear: 0,
      TrackWetness: 1,
    };
    const neutralPacket = normalizeIRacingFrame(neutral);
    expect(neutralPacket.Gear).toBe(11);
    expect(neutralPacket.RainPercent).toBe(0);
  });

  test("rejects truncated and corrupt source frames", () => {
    const raw = new IRacingSourceFrameEncoder().encode(sampleFrame());
    expect(decodeIRacingSourceFrame(raw.subarray(0, raw.length - 1))).toBeNull();
    raw.writeUInt32LE(0xffffffff, 8);
    expect(decodeIRacingSourceFrame(raw)).toBeNull();
  });

  test("source owns the SDK snapshot and emits its raw frame to the parser boundary", async () => {
    let delivered: Buffer | null = null;
    const frame = sampleFrame();
    const sessionInfo = `
WeekendInfo:
  TrackID: 99
  TrackLength: 6.515 km
  TrackDisplayName: Road America
  SessionID: 123
  SubSessionID: 456
SplitTimeInfo:
  Sectors:
  - SectorNum: 0
    SectorStartPct: 0.000000
  - SectorNum: 1
    SectorStartPct: 0.340000
  - SectorNum: 2
    SectorStartPct: 0.670000
DriverInfo:
  DriverCarIdx: 7
  DriverCarIdleRPM: 900
  DriverCarRedLine: 8500
  DriverCarEngCylinderCount: 8
  DriverCarFuelMaxLtr: 105.0
  Drivers:
  - CarIdx: 7
    CarID: 42
    CarScreenName: GT3 Test Car
    CarClassID: 8
    CarClassShortName: GT3
`;
    const reader: IRacingFrameReader = {
      start() {},
      async stop() {},
      readLatest() {
        return {
          tick: 7530,
          sessionInfoUpdate: 1,
          sessionInfo,
          values: frame.values,
        };
      },
    };
    const source = new IRacingTelemetrySource({
      reader,
      dispatchRawFrame: async (raw) => {
        delivered = raw;
      },
    });

    expect(await source.pollOnce()).toBe(true);
    expect(delivered).not.toBeNull();
    const decoded = decodeIRacingSourceFrame(delivered!);
    expect(decoded).toMatchObject({
      schemaVersion: 3,
      sessionInfo,
      sessionInfoUpdate: 1,
    });
    expect((decoded as IRacingSourceFrameV3 | null)?.sessionInfo).toBe(
      sessionInfo,
    );
    expect(parsePacket(delivered!)).toMatchObject({
      gameId: "iracing",
      FuelCapacity: 105,
      iracing: { sectorStarts: [0, 0.34, 0.67] },
    });
  });
  test("retains newest rate-limited snapshot through empty polls without duplicates", async () => {
    const previousFrequency = getRecordingFrequencyHz();
    let nowMs = 0;
    let latest: IRacingSdkSnapshot | null = null;
    const delivered: Buffer[] = [];
    const acquisitionTimes: Array<number | undefined> = [];
    const clockSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
    const acquisitionClockSpy = spyOn(Date, "now").mockImplementation(() => 1_000_000 + nowMs);
    setRecordingFrequencyHz(60);
    const reader: IRacingFrameReader = {
      start() {},
      async stop() {},
      readLatest: () => {
        const snapshot = latest;
        latest = null;
        return snapshot;
      },
    };
    const source = new IRacingTelemetrySource({
      reader,
      pollIntervalMs: 60_000,
      dispatchRawFrame: async (raw, frameTimeMs) => {
        delivered.push(Buffer.from(raw));
        acquisitionTimes.push(frameTimeMs);
      },
    });
    const snapshot = (tick: number) => ({
      tick,
      sessionInfoUpdate: 1,
      sessionInfo: "WeekendInfo:\n  TrackDisplayName: Road America\n",
      values: { ...sampleFrame().values, SessionTick: tick, Speed: tick },
    });

    try {
      source.start();
      latest = snapshot(1);
      nowMs = 0;
      expect(await source.pollOnce()).toBe(true);
      latest = snapshot(2);
      nowMs = 16;
      expect(await source.pollOnce()).toBe(false);
      nowMs = 17;
      expect(await source.pollOnce()).toBe(true);
      nowMs = 18;
      expect(await source.pollOnce()).toBe(false);
      latest = snapshot(3);
      nowMs = 33;
      expect(await source.pollOnce()).toBe(false);
      latest = snapshot(4);
      nowMs = 34;
      expect(await source.pollOnce()).toBe(true);
      latest = snapshot(5);
      nowMs = 51;
      expect(await source.pollOnce()).toBe(true);
      latest = snapshot(6);
      nowMs = 66;
      expect(await source.pollOnce()).toBe(false);

      const decoder = createIRacingSourceDecoderState();
      expect(delivered.map((raw) => decodeIRacingSourceFrame(raw, decoder)?.values.SessionTick))
        .toEqual([1, 2, 4, 5]);
      expect(acquisitionTimes).toEqual([1_000_000, 1_000_016, 1_000_034, 1_000_051]);
      await source.stop();
      await source.start();
      latest = null;
      nowMs = 53;
      expect(await source.pollOnce()).toBe(false);
      delivered.length = 0;

      let nextTick = 1;
      let nextFrameAt = 0;
      for (nowMs = 0; nowMs <= 10_000; nowMs += 1000 / 240) {
        if (nowMs >= nextFrameAt) {
          latest = snapshot(nextTick++);
          nextFrameAt += 1000 / 60 + (nextTick % 2 === 0 ? 1 : -1);
        }
        await source.pollOnce();
      }
      expect(nextTick).toBe(601);
      expect(delivered.length).toBeGreaterThanOrEqual(550);
    } finally {
      await source.stop();
      setRecordingFrequencyHz(previousFrequency);
      clockSpy.mockRestore();
      acquisitionClockSpy.mockRestore();
    }
  });


  test("replays a healthy recording through the SDK source and recorder", async () => {
    const previousFrequency = getRecordingFrequencyHz();
    let nowMs = 0;
    const clockSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
    setRecordingFrequencyHz(100);
    const dir = mkdtempSync(join(tmpdir(), "iracing-source-replay-"));
    const input = readIRacingFrames(IRACING_FIXTURE, 12);
    const reader = new ReplayedIRacingFrameReader(
      IRACING_FIXTURE,
      input.length,
    );
    const recorder = new IRacingRecorder();
    const source = new IRacingTelemetrySource({
      reader,
      recorder,
      recordingEnabled: true,
      recordingDir: dir,
      pollIntervalMs: 60_000,
      dispatchRawFrame: async () => {},
    });

    try {
      source.start();
      for (let index = 0; index < reader.frameCount; index++) {
        nowMs = index * 10;
        expect(await source.pollOnce()).toBe(true);
      }
      await source.stop();

      const output = readIRacingFrames(recorder.path!);
      expect(output).toHaveLength(input.length);
      const adapter = getServerGame("iracing");
      const inputState = adapter.createParserState();
      const outputState = adapter.createParserState();
      for (let index = 0; index < input.length; index++) {
        expect(adapter.tryParse(output[index]!, outputState)).toEqual(
          adapter.tryParse(input[index]!, inputState),
        );
      }
    } finally {
      await source.stop();
      setRecordingFrequencyHz(previousFrequency);
      clockSpy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fixture suffix matches continuous parsing after restoring parser state", () => {
    const frames = readIRacingFrames(IRACING_FIXTURE, 24);
    expect(frames.length).toBeGreaterThan(12);
    const continuous = createIRacingParserState();
    const uninterrupted = frames.map((frame) => iracingServerAdapter.tryParse(frame, continuous));
    const prefixState = createIRacingParserState();
    for (const frame of frames.slice(0, 12)) iracingServerAdapter.tryParse(frame, prefixState);
    const restoredState = restoreIRacingParserCheckpoint(captureIRacingParserCheckpoint(prefixState));
    const continuousSuffix = frames.slice(12).map((frame) =>
      iracingServerAdapter.tryParse(frame, prefixState));
    const restoredSuffix = frames.slice(12).map((frame) =>
      iracingServerAdapter.tryParse(frame, restoredState));
    expect(uninterrupted.slice(12)).toEqual(continuousSuffix);
    expect(restoredSuffix).toEqual(continuousSuffix);
  });

  test("captures SDK ticks while downstream processing is busy", async () => {
    const values = sampleFrame().values;
    const sessionInfo = `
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
    CarScreenName: GT3 Test Car
`;
    const snapshots = [7530, 7531, 7532].map((tick) => ({
      tick,
      sessionInfoUpdate: 1,
      sessionInfo,
      values: {
        ...values,
        SessionTick: tick,
        SessionTime: tick / 60,
      },
    }));
    let reads = 0;
    const reader: IRacingFrameReader = {
      start() {},
      async stop() {},
      readLatest() {
        reads++;
        return snapshots.shift() ?? null;
      },
    };
    let releaseDispatch!: () => void;
    const dispatchGate = new Promise<void>((resolve) => {
      releaseDispatch = resolve;
    });
    let signalDispatchStarted!: () => void;
    const dispatchStarted = new Promise<void>((resolve) => {
      signalDispatchStarted = resolve;
    });
    const delivered: Buffer[] = [];
    const capturedTimes: number[] = [];
    const recorder = new CapturingIRacingRecorder();
    const source = new IRacingTelemetrySource({
      reader,
      dispatchRawFrame: async (raw, frameTimeMs) => {
        if (delivered.length === 0) {
          signalDispatchStarted();
          await dispatchGate;
        }
        capturedTimes.push(frameTimeMs!);
        delivered.push(raw);
      },
      recordingEnabled: true,
      recorder,
    });

    const first = source.pollOnce();
    await dispatchStarted;
    const second = source.pollOnce();
    const third = source.pollOnce();
    const stop = source.stop();
    await Promise.resolve();
    expect(recorder.stopped).toBe(false);
    expect(reads).toBe(3);
    expect(delivered).toHaveLength(0);
    const beforeRelease = Date.now();
    await Bun.sleep(10);
    releaseDispatch();
    expect(await Promise.all([first, second, third])).toEqual([
      true,
      true,
      true,
    ]);
    await stop;

    const decoder = createIRacingSourceDecoderState();
    expect(
      delivered.map(
        (raw) => decodeIRacingSourceFrame(raw, decoder)?.values.SessionTick,
      ),
    ).toEqual([7530, 7531, 7532]);
    expect(capturedTimes).toHaveLength(3);
    expect(capturedTimes[1]).toBeLessThanOrEqual(beforeRelease);
    expect(capturedTimes[2]).toBeLessThanOrEqual(beforeRelease);
    const recordedDecoder = createIRacingSourceDecoderState();
    expect(
      recorder.frames.map(
        (raw) => decodeIRacingSourceFrame(raw, recordedDecoder)?.values.SessionTick,
      ),
    ).toEqual([7530, 7531, 7532]);
    expect(recorder.stopped).toBe(true);
  });

  test("running capture gates before encoding and rephases live rate changes", async () => {
    const previousFrequency = getRecordingFrequencyHz();
    let nowMs = 0;
    let timerCallback: (() => void) | null = null;
    const timerSpy = spyOn(globalThis, "setInterval").mockImplementation(((callback: TimerHandler, ..._args: unknown[]) => {
      timerCallback = callback as () => void;
      return 1 as never;
    }) as typeof setInterval);
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation(() => {});
    const clockSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
    const values = sampleFrame().values;
    const sessionInfo = `
WeekendInfo:
  TrackID: 99
  TrackLength: 6.515 km
  TrackDisplayName: Road America
  SessionID: 123
DriverInfo:
  DriverCarIdx: 7
  Drivers:
  - CarIdx: 7
    CarID: 42
    CarScreenName: GT3 Test Car
`;
    let tick = 0;
    let reads = 0;
    const reader: IRacingFrameReader = {
      start() {},
      async stop() {},
      readLatest() {
        reads++;
        const current = tick++;
        return {
          tick: current,
          sessionInfoUpdate: 1,
          sessionInfo,
          values: { ...values, SessionTick: current, SessionTime: current / 100 },
        };
      },
    };
    const delivered: Buffer[] = [];
    const capturedTimes: number[] = [];
    const recorder = new CapturingIRacingRecorder();
    const source = new IRacingTelemetrySource({
      reader,
      pollIntervalMs: 1000 / 240,
      recordingEnabled: true,
      recorder,
      dispatchRawFrame: async (raw, frameTimeMs) => {
        delivered.push(raw);
        capturedTimes.push(frameTimeMs!);
      },
    });
    try {
      setRecordingFrequencyHz(50);
      source.start();
      for (let i = 0; i < 10; i++) {
        nowMs = i * 10;
        timerCallback!();
        await Promise.resolve();
        await Promise.resolve();
      }
      expect(reads).toBe(10);

      setRecordingFrequencyHz(100);
      nowMs = 100;
      timerCallback!();
      await Promise.resolve();
      await Promise.resolve();
      for (let i = 11; i < 15; i++) {
        nowMs = i * 10;
        timerCallback!();
        await Promise.resolve();
        await Promise.resolve();
      }
      expect(reads).toBe(15);

      await source.stop();
      expect(delivered).toHaveLength(10);
      const decoder = createIRacingSourceDecoderState();
      const decodedTicks: number[] = [];
      const decodedTracks: string[] = [];
      for (const raw of delivered) {
        const frame = decodeIRacingSourceFrame(raw, decoder);
        if (frame) {
          decodedTicks.push(frame.values.SessionTick as number);
          decodedTracks.push(frame.session.trackName);
        }
      }
      expect(decodedTicks).toEqual([0, 2, 4, 6, 8, 10, 11, 12, 13, 14]);
      expect(decodedTracks).toEqual(Array(10).fill("Road America"));
      expect(recorder.frames).toHaveLength(10);
      expect(recorder.stopped).toBe(true);
      expect(capturedTimes).toHaveLength(10);
      expect(capturedTimes.every((time, index) => index === 0 || time >= capturedTimes[index - 1]!)).toBe(true);
    } finally {
      await source.stop();
      setRecordingFrequencyHz(previousFrequency);
      timerSpy.mockRestore();
      clearSpy.mockRestore();
      clockSpy.mockRestore();
    }
  });

  test("reparses session YAML when raw content or revision changes", async () => {
    const frame = sampleFrame();
    const sessionInfo = (trackName: string) => `
WeekendInfo:
  TrackID: 99
  TrackLength: 6.515 km
  TrackDisplayName: ${trackName}
  SessionID: 123
  SubSessionID: 456
DriverInfo:
  DriverCarIdx: 7
  Drivers:
  - CarIdx: 7
    CarID: 42
    CarScreenName: GT3 Test Car
`;
    const snapshots = [
      {
        tick: 7530,
        sessionInfoUpdate: 1,
        sessionInfo: sessionInfo("Road America"),
        values: frame.values,
      },
      {
        tick: 7531,
        sessionInfoUpdate: 1,
        sessionInfo: sessionInfo("Content Only Update"),
        values: frame.values,
      },
      {
        tick: 7532,
        sessionInfoUpdate: 2,
        sessionInfo: sessionInfo("Spa"),
        values: frame.values,
      },
      {
        tick: 7533,
        sessionInfoUpdate: 3,
        sessionInfo: `${sessionInfo("Spa")}\n# Results revision`,
        values: frame.values,
      },
    ];
    const reader: IRacingFrameReader = {
      start() {},
      async stop() {},
      readLatest() {
        return snapshots.shift() ?? null;
      },
    };
    const delivered: Buffer[] = [];
    const registeredTrackNames: string[] = [];
    const source = new IRacingTelemetrySource({
      reader,
      dispatchRawFrame: async (raw) => {
        delivered.push(raw);
      },
      registerIdentity: async (session) => {
        registeredTrackNames.push(session.trackName);
      },
    });

    expect(await source.pollOnce()).toBe(true);
    expect(await source.pollOnce()).toBe(true);
    expect(await source.pollOnce()).toBe(true);
    expect(await source.pollOnce()).toBe(true);
    const decoder = createIRacingSourceDecoderState();
    const decoded = delivered.map((raw) =>
      decodeIRacingSourceFrame(raw, decoder),
    ) as Array<IRacingSourceFrameV3 | null>;
    expect(decoded.map((raw) => raw?.session.trackName)).toEqual([
      "Road America",
      "Content Only Update",
      "Spa",
      "Spa",
    ]);
    expect(decoded.map((raw) => raw?.sessionInfoUpdate)).toEqual([1, 1, 2, 3]);
    expect(decoded.map((raw) => raw?.sessionInfo)).toEqual([
      sessionInfo("Road America"),
      sessionInfo("Content Only Update"),
      sessionInfo("Spa"),
      `${sessionInfo("Spa")}\n# Results revision`,
    ]);
    expect(registeredTrackNames).toEqual([
      "Road America",
      "Content Only Update",
      "Spa",
    ]);
  });
});

