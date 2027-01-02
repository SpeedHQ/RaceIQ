import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { temporaryDirectory, createLMUDuckDB } from "@raceiq/game-lmu/test-support/duckdb";
import { describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { lmuServerAdapter } from "@raceiq/game-lmu";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import {
  previewLMUDuckDB,
  readLMUDuckDBFrames,
} from "@raceiq/game-lmu/import-duckdb";
import { LMU_TELEMETRY, LMU_TELEMETRY_INFO_OFFSET } from "@raceiq/capture-formats/lmu/layout";
import { LMURecorder } from "@raceiq/game-lmu/test-support/recorder";
import { readLMUFrames } from "@raceiq/capture-formats/lmu/dump";
import { LMUTelemetrySource } from "@raceiq/game-lmu/source";
import { canHandleLMUSourceFrame, LMU_SOURCE_FRAME_SIZE } from "@raceiq/capture-formats/lmu/frame-header";
import { decodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { setRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";
import { lmuSharedMemoryFixture } from "../../../support/lmu-shared-memory";

describe("LMU adapter", () => {

  test("polls only changed snapshots and records replayable source frames", async () => {
    const snapshot = lmuSharedMemoryFixture();
    const delivered: Buffer[] = [];
    const reader = {
      start() {},
      async stop() {},
      readLatest: () => snapshot,
    };
    const source = new LMUTelemetrySource({
      reader,
      dispatchRawFrame: async (frame) => {
        delivered.push(Buffer.from(frame));
      },
    });
    expect(await source.pollOnce()).toBe(true);
    expect(await source.pollOnce()).toBe(false);
    expect(delivered).toHaveLength(1);

    const directory = temporaryDirectory();
    const recorder = new LMURecorder();
    const path = recorder.start(directory);
    await recorder.writeFrame(delivered[0]!);
    await recorder.stop();
    expect(readLMUFrames(path)).toEqual(delivered);
    expect(recorder.recording).toBe(false);
  });
  test("propagates invalid recording directory failure", async () => {
    const directory = temporaryDirectory();
    const blocker = join(directory, "not-a-directory");
    await Bun.write(blocker, "file");
    const recorder = new LMURecorder();
    const path = recorder.start(join(blocker, "child"));
    recorder.writeFrame(lmuSharedMemoryFixture());
    await expect(recorder.stop()).rejects.toThrow();
    expect(await Bun.file(path).exists()).toBe(false);
  });

  test("queues changed snapshots FIFO and drains before recorder finalization", async () => {
    const snapshots = [321.5, 322.5, 322.5, 323.5].map((elapsedTime) => {
      const snapshot = lmuSharedMemoryFixture();
      snapshot.writeDoubleLE(elapsedTime, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
      return snapshot;
    });
    let reads = 0;
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const dispatched: number[] = [];
    const recorded: number[] = [];
    const capturedTimes: number[] = [];
    let recorderStopped = false;
    let readerStopped = false;
    const source = new LMUTelemetrySource({
      ports: backendGameHostPorts,
      reader: {
        start() {},
        async stop() { readerStopped = true; },
        readLatest() { reads++; return snapshots.shift() ?? null; },
      },
      recordingEnabled: true,
      recorder: {
        recording: true,
        start: () => "",
        writeFrame(frame) {
          recorded.push(decodeLMUSourceFrame(frame)!.telemetry.readDoubleLE(LMU_TELEMETRY.elapsedTime));
        },
        async stop() { recorderStopped = true; },
      },
      async dispatchRawFrame(frame, frameTimeMs) {
        const elapsedTime = decodeLMUSourceFrame(frame)!.telemetry.readDoubleLE(LMU_TELEMETRY.elapsedTime);
        dispatched.push(elapsedTime);
        capturedTimes.push(frameTimeMs!);
        if (elapsedTime === 321.5) await firstBlocked;
        if (elapsedTime === 322.5) throw new Error("expected downstream failure");
      },
    });

    const results = [source.pollOnce(), source.pollOnce(), source.pollOnce(), source.pollOnce()];
    expect(reads).toBe(4);
    expect(await results[2]).toBe(false);
    const stopped = source.stop();
    expect(readerStopped).toBe(true);
    expect(recorderStopped).toBe(false);
    const beforeRelease = Date.now();
    await Bun.sleep(10);
    releaseFirst();
    expect(await Promise.all(results)).toEqual([true, false, false, true]);
    await stopped;
    expect(recorded).toEqual([321.5, 322.5, 323.5]);
    expect(dispatched).toEqual([321.5, 322.5, 323.5]);
    expect(capturedTimes).toHaveLength(3);
    expect(capturedTimes[1]).toBeLessThanOrEqual(beforeRelease);
    expect(capturedTimes[2]).toBeLessThanOrEqual(beforeRelease);
    expect(recorderStopped).toBe(true);
  });

  test("scheduled dump capture waits for writer admission instead of accumulating snapshots", async () => {
    let nowMs = 0;
    let tick: (() => Promise<void>) | undefined;
    const release = Promise.withResolvers<void>();
    const captured: number[] = [], delivered: number[] = [];
    const snapshot = lmuSharedMemoryFixture();
    const intervalSpy = spyOn(globalThis, "setInterval").mockImplementation(((callback: TimerHandler, ..._args: unknown[]) => {
      tick = callback as () => Promise<void>;
      return 1 as never;
    }) as typeof setInterval);
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation(() => {});
    const clockSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
    const source = new LMUTelemetrySource({
      ports: backendGameHostPorts,
      recordingEnabled: true, rest: false,
      reader: {
        start() {}, async stop() {},
        readLatest() {
          const memory = Buffer.from(snapshot);
          memory.writeDoubleLE(321.5 + nowMs, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
          return memory;
        },
      },
      recorder: {
        recording: true, start: () => "memory://bounded-lmu", async stop() {},
        async writeFrame(frame) {
          captured.push(decodeLMUSourceFrame(frame)!.telemetry.readDoubleLE(LMU_TELEMETRY.elapsedTime));
          await release.promise;
        },
      },
      async dispatchRawFrame(frame) {
        delivered.push(decodeLMUSourceFrame(frame)!.telemetry.readDoubleLE(LMU_TELEMETRY.elapsedTime));
      },
    });
    try {
      source.start();
      const first = tick!();
      for (nowMs = 10; nowMs <= 1000; nowMs += 10) await tick!();
      expect(captured).toEqual([321.5]);
      expect(delivered).toEqual([]);
      release.resolve();
      await first;
      nowMs = 1000;
      await tick!();
      await source.stop();
      expect(captured).toEqual([321.5, 1321.5]);
      expect(delivered).toEqual(captured);
    } finally {
      release.resolve();
      await source.stop();
      intervalSpy.mockRestore(); clearSpy.mockRestore(); clockSpy.mockRestore();
    }
  });

  test("captures every 100Hz frame when LMU publishes 6-14ms apart and timers run late", async () => {
    let nowMs = 0;
    let tick: (() => Promise<void>) | undefined;
    let timerMs = 0;
    const delivered: number[] = [];
    const snapshot = lmuSharedMemoryFixture();
    const intervalSpy = spyOn(globalThis, "setInterval").mockImplementation(((callback: TimerHandler, delay?: number, ..._args: unknown[]) => {
      tick = callback as () => Promise<void>;
      timerMs = delay!;
      return 1 as never;
    }) as unknown as typeof setInterval);
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation(() => {});
    const clockSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
    const source = new LMUTelemetrySource({
      ports: backendGameHostPorts,
      rest: false,
      reader: {
        start() {}, async stop() {},
        readLatest() {
          const memory = Buffer.from(snapshot);
          const step = Math.floor(nowMs / 20);
          const publishedFrame = step * 2 + (nowMs - step * 20 >= 6 ? 1 : 0);
          memory.writeDoubleLE(321.5 + publishedFrame / 100, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
          return memory;
        },
      },
      dispatchRawFrame: async (frame) => {
        delivered.push(decodeLMUSourceFrame(frame)!.telemetry.readDoubleLE(LMU_TELEMETRY.elapsedTime));
      },
    });
    try {
      source.start();
      for (; nowMs < 1000; nowMs += timerMs + 0.7) await tick!();
      expect(delivered).toEqual(Array.from({ length: 100 }, (_, frame) => 321.5 + frame / 100));
    } finally {
      await source.stop();
      intervalSpy.mockRestore(); clearSpy.mockRestore(); clockSpy.mockRestore();
    }
  });

  test("rate-limits captured frames by game time and reacts to frequency changes", async () => {
    const originalFrequency = 100 as const;
    let nowMs = 0;
    let tick: (() => Promise<void>) | undefined;
    let stopped = false;
    let reads = 0;
    const delivered: number[] = [];
    const snapshot = lmuSharedMemoryFixture();
    const intervalSpy = spyOn(globalThis, "setInterval").mockImplementation(((callback: TimerHandler, ..._args: unknown[]) => {
      tick = callback as () => Promise<void>;
      return 1 as never;
    }) as typeof setInterval);
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation(() => {});
    const clockSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
    const source = new LMUTelemetrySource({
      ports: backendGameHostPorts,
      pollIntervalMs: 10,
      rest: false,
      reader: {
        start() {},
        async stop() {},
        readLatest() {
          reads++;
          const memory = Buffer.from(snapshot);
          memory.writeDoubleLE(321.5 + nowMs / 1000, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
          return memory;
        },
      },
      dispatchRawFrame: async (frame) => {
        delivered.push(decodeLMUSourceFrame(frame)!.telemetry.readDoubleLE(LMU_TELEMETRY.elapsedTime));
      },
    });
    try {
      source.start();
      for (let t = 0; t < 1_000; t += 10) {
        nowMs = t;
        await tick!();
      }
      expect(delivered).toHaveLength(100);

      setRecordingFrequencyHz(50);
      for (let t = 1_000; t < 2_000; t += 10) {
        nowMs = t;
        await tick!();
      }
      expect(delivered).toHaveLength(150);

      setRecordingFrequencyHz(100);
      nowMs = 2_000;
      await tick!();
      await source.stop();
      stopped = true;
      expect(delivered).toHaveLength(151);
      expect(clearSpy).toHaveBeenCalledTimes(1);

      const beforeExplicitPoll = reads;
      expect(await source.pollOnce()).toBe(true);
      expect(reads).toBe(beforeExplicitPoll + 1);
      expect(delivered).toHaveLength(152);
    } finally {
      if (!stopped) await source.stop();
      setRecordingFrequencyHz(originalFrequency);
      intervalSpy.mockRestore();
      clearSpy.mockRestore();
      clockSpy.mockRestore();
    }
  });

  test("reads LMU DuckDB uploads into canonical source frames", async () => {
    const path = join(temporaryDirectory(), "session.duckdb");
    await createLMUDuckDB(path);
    const preview = await previewLMUDuckDB(path, 50);
    expect(preview).toMatchObject({
      gameId: "lmu",
      driverName: "Test Driver",
      carName: "Ferrari 499P #50",
      trackName: "Circuit de la Sarthe",
      completedLapCount: 2,
      estimatedPacketCount: 1_501,
    });

    let firstPacket = null;
    let secondLapPacket = null;
    let finalPacket = null;
    let frameCount = 0;
    for await (const frame of readLMUDuckDBFrames(path, 50)) {
      const packet = lmuServerAdapter.tryParse(frame, null);
      firstPacket ??= packet;
      if (packet?.LapNumber === 2) secondLapPacket = packet;
      finalPacket = packet;
      frameCount++;
    }
    expect(frameCount).toBe(1_501);
    expect(firstPacket).toMatchObject({
      gameId: "lmu",
      IsRaceOn: 1,
      LapNumber: 1,
      Speed: 50,
      SuspensionTravelMFL: 0.05,
      carId: "ferrari_499p_2023",
      trackId: "lemans_2023/lemanswec",
      lmu: {
        carId: "ferrari_499p_2023",
        trackId: "lemans_2023/lemanswec",
      },
    });
    expect(secondLapPacket).toMatchObject({
      LapNumber: 2,
      LastLap: 15,
      lmu: {
        driverName: "Test Driver",
        carModel: "Ferrari 499P",
        trackName: "Circuit de la Sarthe",
      },
    });
    expect(finalPacket).toMatchObject({
      LapNumber: 3,
      LastLap: 15,
    });
    expect(firstPacket?.lmu?.engineWaterTemp).toBeUndefined();
    expect(firstPacket?.lmu?.engineOilTemp).toBeUndefined();
    expect(firstPacket?.lmu?.steeringShaftTorque).toBeUndefined();
    expect(firstPacket?.lmu?.rainIntensity).toBeUndefined();
    expect(firstPacket?.lmu?.cloudCoverage).toBeUndefined();
    expect(firstPacket?.lmu?.ignitionStarter).toBeUndefined();
    expect(firstPacket?.lmu?.scheduledStops).toBeUndefined();
    expect(firstPacket?.lmu?.primaryFlag).toBeUndefined();
    expect(firstPacket?.lmu?.control).toBeUndefined();
    for (const field of [
      "batteryChargeFraction",
      "stateOfCharge",
      "virtualEnergy",
      "regenKw",
      "throttle",
      "brake",
      "steering",
      "clutch",
      "timeGapCarAhead",
      "timeGapCarBehind",
      "timeGapPlaceAhead",
      "timeGapPlaceBehind",
      "motorMap",
      "migration",
      "frontAntiSway",
      "rearAntiSway",
      "engineTorque",
      "tcActive",
      "tcLevel",
      "absActive",
      "tcCutLevel",
    ] as const) {
      expect(firstPacket?.lmu?.[field]).toBeUndefined();
    }
    expect(Number.isNaN(firstPacket?.Torque)).toBe(true);
    expect(Number.isNaN(firstPacket?.Power)).toBe(true);
    const extensionResolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "lmu",
      requested: [
        "engine.water-temperature",
        "engine.oil-temperature",
        "steering.shaft-torque",
        "weather.rain-intensity",
        "weather.cloud-coverage",
        "race.control",
        "fuel.virtual-energy",
      ].map((semanticId) => ({ semanticId })),
    });
    const extensionFrame = extensionResolver.createFrameView(firstPacket!, {
      timestamp: { domain: "session", milliseconds: 1_000 },
      updateSequence: 1n,
    });
    for (const semanticId of [
      "engine.water-temperature",
      "engine.oil-temperature",
      "steering.shaft-torque",
      "weather.rain-intensity",
      "weather.cloud-coverage",
      "race.control",
      "fuel.virtual-energy",
    ]) {
      expect(extensionFrame.resolveValue(extensionResolver.slot(semanticId)).state)
        .toBe("missing");
    }
    const suppliedPath = join(
      temporaryDirectory(),
      "with-extensions.duckdb",
    );
    await createLMUDuckDB(suppliedPath, undefined, true, true);
    const suppliedFrame = await readLMUDuckDBFrames(suppliedPath, 50).next();
    const decodedSuppliedFrame = decodeLMUSourceFrame(suppliedFrame.value!);
    expect(decodedSuppliedFrame?.schemaVersion).toBe(4);
    expect(decodedSuppliedFrame?.syntheticChannels).toContain(
      "Throttle Pos Unfiltered",
    );
    const duplicateMetadata = Buffer.from(JSON.stringify([
      "Throttle Pos Unfiltered",
      "Throttle Pos Unfiltered",
    ]));
    const duplicateFrame = Buffer.alloc(
      LMU_SOURCE_FRAME_SIZE + duplicateMetadata.length,
    );
    suppliedFrame.value!.copy(duplicateFrame, 0, 0, LMU_SOURCE_FRAME_SIZE);
    duplicateMetadata.copy(duplicateFrame, LMU_SOURCE_FRAME_SIZE);
    expect(canHandleLMUSourceFrame(duplicateFrame)).toBe(true);
    expect(decodeLMUSourceFrame(duplicateFrame)).toBeNull();

    const oversizedMetadata = Buffer.from(
      JSON.stringify(["Throttle Pos Unfiltered"]).padEnd(4_097, " "),
    );
    const oversizedFrame = Buffer.alloc(
      LMU_SOURCE_FRAME_SIZE + oversizedMetadata.length,
    );
    suppliedFrame.value!.copy(oversizedFrame, 0, 0, LMU_SOURCE_FRAME_SIZE);
    oversizedMetadata.copy(oversizedFrame, LMU_SOURCE_FRAME_SIZE);
    expect(canHandleLMUSourceFrame(oversizedFrame)).toBe(false);
    expect(decodeLMUSourceFrame(oversizedFrame)).toBeNull();
    const suppliedPacket = lmuServerAdapter.tryParse(suppliedFrame.value!, null);
    expect(suppliedPacket?.lmu).toMatchObject({
      throttle: 0,
      stateOfCharge: 0,
      virtualEnergy: 0,
      regenKw: 12,
      tcActive: false,
      rearFlapActivated: false,
      speedLimiterActive: true,
    });
    const suppliedSemanticFrame = extensionResolver.createFrameView(
      suppliedPacket!,
      {
        timestamp: { domain: "session", milliseconds: 2_000 },
        updateSequence: 2n,
      },
    );
    expect(suppliedSemanticFrame.resolveValue<number>(
      extensionResolver.slot("fuel.virtual-energy"),
    )).toMatchObject({ value: 0, state: "ok" });
  }, 60_000);
});
