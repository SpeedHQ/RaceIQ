import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { temporaryDirectory, createLMUDuckDB } from "@raceiq/game-lmu/test-support/duckdb";
import { describe, expect, spyOn, test } from "bun:test";


import { join } from "node:path";


import {
  resolveLMUCar,
  resolveLMUTrack,
} from "@raceiq/game-lmu-metadata/catalog";
import { resolveLMUInvalidReason } from "@raceiq/telemetry-core/processor/kunos-policy";
import { lmuServerAdapter } from "@raceiq/game-lmu";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import { LiveEngineerVoiceEngine } from "@raceiq/live-engineer-core/live-engineer-voice-engine";

import {
  previewLMUDuckDB,
  readLMUDuckDBFrames,
} from "@raceiq/game-lmu/import-duckdb";
import {
  LMU_GAME_VERSION_OFFSET,
  LMU_SCORING_INFO,
  LMU_SCORING_INFO_OFFSET,
  LMU_SCORING_VEHICLE,
  LMU_SCORING_VEHICLE_SIZE,
  LMU_SCORING_VEHICLES_OFFSET,
  LMU_SESSION_EVENT_OFFSET,
  LMU_SHARED_MEMORY_SIZE,
  LMU_TELEMETRY,
  LMU_TELEMETRY_HEADER_OFFSET,
  LMU_TELEMETRY_INFO_OFFSET,
  LMU_WHEEL,
  LMU_WHEEL_SIZE,
} from "@raceiq/capture-formats/lmu/layout";
import { LMURecorder } from "@raceiq/game-lmu/test-support/recorder";
import { readLMUFrames } from "@raceiq/capture-formats/lmu/dump";
import { LMUTelemetrySource } from "@raceiq/game-lmu/source";
import { canHandleLMUSourceFrame, LMU_SOURCE_FRAME_SIZE } from "@raceiq/capture-formats/lmu/frame-header";
import {
  decodeLMUSourceFrame,
  encodeLMUSourceFrame,
  createLMUSourceFrameDecoder,
} from "@raceiq/capture-formats/lmu/source-frame";
import { LmuOpponentIdentityTracker } from "@raceiq/capture-formats/lmu/opponent-snapshot";
import { LMUPartitionContextCache, partitionLMUSourceFrame } from "@raceiq/capture-formats/lmu/partition";
import { setRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";







function writeCString(
  buffer: Buffer,
  offset: number,
  length: number,
  value: string,
): void {
  Buffer.from(value, "utf8").copy(buffer, offset, 0, length - 1);
}

function lmuSharedMemoryFixture(): Buffer {
  const memory = Buffer.alloc(LMU_SHARED_MEMORY_SIZE);
  memory.writeInt32LE(1202, LMU_GAME_VERSION_OFFSET);
  memory.writeUInt32LE(9, LMU_SESSION_EVENT_OFFSET);
  memory.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET);
  memory.writeUInt8(0, LMU_TELEMETRY_HEADER_OFFSET + 1);
  memory.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET + 2);

  const telemetry = LMU_TELEMETRY_INFO_OFFSET;
  memory.writeInt32LE(42, telemetry + LMU_TELEMETRY.id);
  memory.writeDoubleLE(321.5, telemetry + LMU_TELEMETRY.elapsedTime);
  memory.writeInt32LE(3, telemetry + LMU_TELEMETRY.lapNumber);
  memory.writeDoubleLE(300, telemetry + LMU_TELEMETRY.lapStartElapsedTime);
  writeCString(memory, telemetry + LMU_TELEMETRY.vehicleName, 64, "Ferrari 499P #50");
  writeCString(memory, telemetry + LMU_TELEMETRY.trackName, 64, "Circuit de la Sarthe");
  writeCString(memory, telemetry + LMU_TELEMETRY.vehicleModel, 30, "Ferrari 499P");
  memory.writeUInt8(0, telemetry + LMU_TELEMETRY.vehicleClass);
  memory.writeDoubleLE(12, telemetry + LMU_TELEMETRY.position);
  memory.writeDoubleLE(3, telemetry + LMU_TELEMETRY.position + 8);
  memory.writeDoubleLE(45, telemetry + LMU_TELEMETRY.position + 16);
  memory.writeDoubleLE(-70, telemetry + LMU_TELEMETRY.localVelocity + 16);
  memory.writeDoubleLE(2, telemetry + LMU_TELEMETRY.localAcceleration);
  memory.writeDoubleLE(-4, telemetry + LMU_TELEMETRY.localAcceleration + 16);
  memory.writeDoubleLE(1, telemetry + LMU_TELEMETRY.orientation);
  memory.writeDoubleLE(1, telemetry + LMU_TELEMETRY.orientation + 24 + 8);
  memory.writeDoubleLE(-1, telemetry + LMU_TELEMETRY.orientation + 48 + 16);
  memory.writeInt32LE(4, telemetry + LMU_TELEMETRY.gear);
  memory.writeDoubleLE(8_000, telemetry + LMU_TELEMETRY.engineRpm);
  memory.writeDoubleLE(10_500, telemetry + LMU_TELEMETRY.engineMaxRpm);
  memory.writeDoubleLE(0.75, telemetry + LMU_TELEMETRY.throttle);
  memory.writeDoubleLE(0.2, telemetry + LMU_TELEMETRY.brake);
  memory.writeDoubleLE(-0.3, telemetry + LMU_TELEMETRY.steering);
  memory.writeDoubleLE(0.1, telemetry + LMU_TELEMETRY.clutch);
  memory.writeDoubleLE(42, telemetry + LMU_TELEMETRY.fuel);
  memory.writeDoubleLE(90, telemetry + LMU_TELEMETRY.fuelCapacity);
  memory.writeInt32LE(1, telemetry + LMU_TELEMETRY.currentSector);
  memory.writeUInt8(1, telemetry + LMU_TELEMETRY.rearFlapActivated);
  memory.writeUInt8(1, telemetry + LMU_TELEMETRY.tcActive);
  memory.writeUInt8(5, telemetry + LMU_TELEMETRY.tc);
  memory.writeUInt8(2, telemetry + LMU_TELEMETRY.abs);
  memory.writeUInt8(1, telemetry + LMU_TELEMETRY.absActive);
  memory.writeUInt8(6, telemetry + LMU_TELEMETRY.tcCut);
  memory.writeFloatLE(72, telemetry + LMU_TELEMETRY.stateOfCharge);
  memory.writeFloatLE(63, telemetry + LMU_TELEMETRY.virtualEnergy);
  memory.writeFloatLE(-80, telemetry + LMU_TELEMETRY.regenKw);

  for (let index = 0; index < 4; index++) {
    const wheel = telemetry + LMU_TELEMETRY.wheels + index * LMU_WHEEL_SIZE;
    memory.writeDoubleLE(0.04 + index * 0.001, wheel + LMU_WHEEL.suspensionDeflection);
    memory.writeDoubleLE(500 + index * 10, wheel + LMU_WHEEL.brakeTemperature);
    memory.writeDoubleLE(-(210 + index), wheel + LMU_WHEEL.rotation);
    memory.writeDoubleLE(1 + index, wheel + LMU_WHEEL.longitudinalPatchVelocity);
    memory.writeDoubleLE(70, wheel + LMU_WHEEL.longitudinalGroundVelocity);
    memory.writeDoubleLE(0.7, wheel + LMU_WHEEL.lateralPatchVelocity);
    memory.writeDoubleLE(180 + index, wheel + LMU_WHEEL.pressureKpa);
    memory.writeDoubleLE(363.15 + index, wheel + LMU_WHEEL.temperature);
    memory.writeDoubleLE(365.15 + index, wheel + LMU_WHEEL.temperature + 8);
    memory.writeDoubleLE(367.15 + index, wheel + LMU_WHEEL.temperature + 16);
    memory.writeDoubleLE(0.1 + index * 0.01, wheel + LMU_WHEEL.wear);
    memory.writeDoubleLE(360.15 + index, wheel + LMU_WHEEL.tireCarcassTemperature);
    memory.writeUInt8([1, 0, 1, 0][index]!, wheel + LMU_WHEEL.flat);
    memory.writeUInt8([0, 1, 0, 1][index]!, wheel + LMU_WHEEL.detached);
  }

  memory.writeDoubleLE(13_626, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.lapDistance);
  memory.writeInt32LE(1, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
  memory.writeUInt8(1, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.inRealtime);
  memory.writeDoubleLE(24, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.ambientTemperature);
  memory.writeInt32LE(10, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.session);
  memory.writeDoubleLE(31, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.trackTemperature);
  writeCString(memory, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.trackName, 64, "Circuit de la Sarthe");
  writeCString(memory, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.playerName, 32, "Test Driver");

  const scoring = LMU_SCORING_VEHICLES_OFFSET;
  memory.writeInt32LE(42, scoring + LMU_SCORING_VEHICLE.id);
  writeCString(memory, scoring + LMU_SCORING_VEHICLE.driverName, 32, "Test Driver");
  writeCString(memory, scoring + LMU_SCORING_VEHICLE.vehicleName, 64, "Ferrari 499P #50");
  memory.writeInt16LE(2, scoring + LMU_SCORING_VEHICLE.totalLaps);
  memory.writeDoubleLE(5_000, scoring + LMU_SCORING_VEHICLE.lapDistance);
  memory.writeDoubleLE(230.5, scoring + LMU_SCORING_VEHICLE.bestLapTime);
  memory.writeDoubleLE(232.25, scoring + LMU_SCORING_VEHICLE.lastLapTime);
  memory.writeUInt8(1, scoring + LMU_SCORING_VEHICLE.isPlayer);
  memory.writeUInt8(2, scoring + LMU_SCORING_VEHICLE.place);
  memory.writeUInt8(0, scoring + LMU_SCORING_VEHICLE.inPits);
  expect(scoring + LMU_SCORING_VEHICLE_SIZE).toBeLessThan(LMU_TELEMETRY_INFO_OFFSET);
  return memory;
}





describe("LMU adapter", () => {
  test("resolves only collision-safe native catalog aliases", () => {
    expect(resolveLMUCar("Ferrari 499P")?.id).toBe("ferrari_499p_2023");
    expect(resolveLMUCar("ferrari_499p_2023/50_24_afco15a3d85a")?.id).toBe(
      "ferrari_499p_2023",
    );
    expect(resolveLMUCar("50_24_afco15a3d85a")?.id).toBe(
      "ferrari_499p_2023",
    );
    expect(resolveLMUCar("McLaren 720S LMGT3 Evo", "Garage 59 2026 #10:LM")?.id).toBe(
      "mclaren_720sgt3evo_2023",
    );
    expect(resolveLMUCar("Peugeot 9x8")).toBeUndefined();
    expect(resolveLMUCar("Oreca 07")).toBeUndefined();
    expect(resolveLMUTrack("LeMansWEC")?.id).toBe(
      "lemans_2023/lemanswec",
    );
    expect(resolveLMUTrack("Circuit de la Sarthe")?.id).toBe(
      "lemans_2023/lemanswec",
    );
    expect(resolveLMUTrack("Circuit de Spa-Francorchamps")?.id).toBe(
      "spa_2023/spawec",
    );
    expect(resolveLMUTrack("Autodromo Enzo e Dino Ferrari")?.id).toBe(
      "imolawec_2024/imolawec",
    );
    expect(resolveLMUTrack("Algarve International Circuit")?.id).toBe(
      "portimaowec_2023/portimaowec",
    );
    expect(
      resolveLMUTrack("Circuit de Spa-Francorchamps", "SpaWEC")?.id,
    ).toBe("spa_2023/spawec");
    expect(
      resolveLMUTrack("SpaWEC", "PortimaoWEC"),
    ).toBeUndefined();
  });

  test("encodes installed shared-memory layout and normalizes player telemetry", () => {
    const rawFrame = encodeLMUSourceFrame(lmuSharedMemoryFixture(), 1_800_000_000_000);
    expect(rawFrame).not.toBeNull();
    expect(rawFrame!.length).toBeGreaterThan(LMU_SHARED_MEMORY_SIZE);
    expect(decodeLMUSourceFrame(rawFrame!.subarray(0, rawFrame!.length - 1))).toBeNull();
    expect(canHandleLMUSourceFrame(rawFrame!)).toBe(true);
    const decoded = decodeLMUSourceFrame(rawFrame!);
    expect(decoded?.schemaVersion).toBe(2);
    expect(decoded?.rawSharedMemory).toEqual(lmuSharedMemoryFixture());
    expect(decoded?.sessionEvent).toBe(9);

    const packet = lmuServerAdapter.tryParse(rawFrame!, null);
    expect(packet).not.toBeNull();
    expect(packet).toMatchObject({
      gameId: "lmu",
      IsRaceOn: 1,
      LapNumber: 4,
      RacePosition: 2,
      CurrentEngineRpm: 8_000,
      Gear: 4,
      Accel: 191,
      Brake: 51,
      TrackTemp: 31,
      AirTemp: 24,
      carId: "ferrari_499p_2023",
      trackId: "lemans_2023/lemanswec",
    });
    expect(packet).toMatchObject({
      TireTempFL: 92,
      TireSurfaceTempInnerFL: 94,
      TireSurfaceTempMiddleFL: 92,
      TireSurfaceTempOuterFL: 90,
      TireSurfaceTempInnerFR: 91,
      TireSurfaceTempMiddleFR: 93,
      TireSurfaceTempOuterFR: 95,
      TireCarcassAverageTempFL: 87,
    });
    expect(packet!.TireCarcassTempLeftFL).toBeUndefined();
    expect(packet!.lmu).toMatchObject({
      engineWaterTemp: 0,
      engineOilTemp: 0,
      steeringShaftTorque: 0,
      rainIntensity: 0,
      overheating: false,
    });
    expect(packet!.TireCarcassTempFL).toBeUndefined();
    const semanticIds = ["tire.temperature.surface.inner", "tire.temperature.surface.middle", "tire.temperature.surface.outer", "tire.temperature.carcass.representative", "tire.temperature.core"];
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, { simulator: "lmu", requested: semanticIds.map((semanticId) => ({ semanticId })) });
    const semanticFrame = resolver.createFrameView(packet!, { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: 1n });
    expect(semanticFrame.resolveValue<readonly number[]>(resolver.slot(semanticIds[0]!))).toMatchObject({ value: [94, 91, 96, 93], state: "ok" });
    expect(semanticFrame.resolveValue<readonly number[]>(resolver.slot(semanticIds[1]!))).toMatchObject({ value: [92, 93, 94, 95], state: "ok" });
    expect(semanticFrame.resolveValue<readonly number[]>(resolver.slot(semanticIds[2]!))).toMatchObject({ value: [90, 95, 92, 97], state: "ok" });
    expect(semanticFrame.resolveValue<readonly number[]>(resolver.slot(semanticIds[3]!))).toMatchObject({ value: [87, 88, 89, 90], state: "ok" });
    expect(semanticFrame.resolveValue(resolver.slot(semanticIds[4]!)).state).toBe("missing");
    expect(packet!.TireSlipAngleFL).toBeCloseTo(Math.atan2(0.7, 70), 12);
    expect(packet!.TireSlipRatioFL).toBeCloseTo(1 / 70, 12);
    expect(packet!.WheelRotationSpeedFL).toBe(210);
    expect(packet!.TireCombinedSlipFL).toBeCloseTo(
      Math.hypot(1 / 70, 0.7 / 70),
      12,
    );
    expect(packet!.Speed).toBeCloseTo(70, 5);
    expect(packet!.DistanceTraveled).toBeCloseTo(32_252, 3);
    expect(packet!.BrakeTempFrontLeft).toBe(500);
    expect(packet!.TirePressureFrontLeft).toBeCloseTo(180 / 6.8947572932, 6);
    expect(packet!.DrsActive).toBe(1);
    expect(packet!.lmu).toMatchObject({
      wheelFlat: [1, 0, 1, 0],
      wheelDetached: [0, 1, 0, 1],
      carId: "ferrari_499p_2023",
      trackId: "lemans_2023/lemanswec",
      driverName: "Test Driver",
      sessionType: "race",
      sessionTypeOrdinal: 10,
      carName: "Ferrari 499P #50",
      carModel: "Ferrari 499P",
      trackName: "Circuit de la Sarthe",
      trackLengthM: 13_626,
      lapDistanceM: 5_000,
      tcActive: true,
      tcLevel: 5,
      absLevel: 2,
      absActive: true,
      tcCutLevel: 6,
      rearFlapActivated: true,
    });
  });

  test("unknown native wheel markers preserve valid neighboring corners through projection", () => {
    const memory = lmuSharedMemoryFixture();
    const telemetry = LMU_TELEMETRY_INFO_OFFSET;
    const frontLeft = telemetry + LMU_TELEMETRY.wheels;
    memory.writeUInt8(2, frontLeft + LMU_WHEEL.flat);
    const frame = encodeLMUSourceFrame(memory, 1_800_000_000_000);
    const packet = frame && lmuServerAdapter.tryParse(frame, null);
    expect(packet?.lmu?.wheelFlat).toEqual([2, 0, 1, 0]);
    const projected = new LiveTelemetryProjector().project({ packet: packet!, sessionId: 1, receivedAtMs: 1_800_000_000_000 });
    const slot = projected.semanticFrame.ids.indexOf("tires.wheel-flat");
    expect(projected.semanticFrame.values[slot]?.value).toEqual([2, 0, 1, 0]);
    expect(packet?.lmu?.wheelDetached).toEqual([0, 1, 0, 1]);
  });


  test("decodes native body dent severity bytes", () => {
    const memory = lmuSharedMemoryFixture();
    memory.writeUInt8(1, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.dentSeverity + 2);
    memory.writeUInt8(2, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.dentSeverity + 7);
    const frame = encodeLMUSourceFrame(memory, 1_800_000_000_000);
    const packet = frame && lmuServerAdapter.tryParse(frame, null);
    expect(packet?.lmu?.dentSeverity).toEqual([0, 0, 1, 0, 0, 0, 0, 2]);
  });

  test("native LMU wheel flags reach damage voice clips through live projection", () => {
    const projector = new LiveTelemetryProjector();
    const catalog = new RaceEventDetector();
    const emitted: unknown[] = [];
    const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
    const consume = (seconds: number, flat: readonly number[], detached: readonly number[]) => {
      const memory = lmuSharedMemoryFixture();
      memory.writeDoubleLE(320 + seconds, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
      for (let index = 0; index < 4; index++) {
        const wheel = LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.wheels + index * LMU_WHEEL_SIZE;
        memory.writeUInt8(flat[index]!, wheel + LMU_WHEEL.flat);
        memory.writeUInt8(detached[index]!, wheel + LMU_WHEEL.detached);
      }
      const frame = encodeLMUSourceFrame(memory, 1_800_000_000_000 + seconds * 1000);
      const packet = frame && lmuServerAdapter.tryParse(frame, null);
      expect(packet).not.toBeNull();
      emitted.length = 0;
      const projected = projector.project({
        packet: packet!,
        sessionId: 1,
        receivedAtMs: 1_800_000_000_000 + seconds * 1000,
      });
      expect(projected.semanticFrame.observedAt).toEqual({ domain: "session", milliseconds: (320 + seconds) * 1000 });
      engine.consume(catalog.detect(projected.semanticFrame));
      return emitted
        .filter((message): message is { type: string; segmentIds?: readonly string[] } =>
          typeof message === "object" && message !== null && "type" in message &&
          message.type === "live-engineer-voice-line")
        .flatMap((message) => [...(message.segmentIds ?? [])]);
    };
    expect(consume(0, [0, 0, 0, 0], [0, 0, 0, 0])).toEqual([]);
    expect(consume(0.1, [1, 0, 0, 0], [0, 1, 0, 0])).toEqual([]);
    expect(consume(2.999, [1, 0, 0, 0], [0, 1, 0, 0])).toEqual([]);
    expect(consume(3.1, [1, 0, 0, 0], [0, 1, 0, 0])).toEqual([
      "race-engineer.damage-front-right-wheel-detached",
    ]);
    expect(consume(3.11, [1, 0, 0, 0], [0, 1, 0, 0])).toEqual([
      "race-engineer.damage-front-left-tyre-flat",
    ]);
    expect(consume(4, [2, 0, 1, 0], [0, 0, 0, 0])).toEqual([]);
    expect(consume(7, [2, 0, 1, 0], [0, 0, 0, 0])).toEqual([
      "race-engineer.damage-rear-left-tyre-flat",
    ]);
  });
  test("propagates game's lap-invalidated flag into lap validity", () => {
    const memory = lmuSharedMemoryFixture();
    memory.writeUInt8(
      1,
      LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.lapInvalidated,
    );
    const packet = lmuServerAdapter.tryParse(
      encodeLMUSourceFrame(memory, 1_800_000_000_000)!,
      null,
    );

    expect(packet?.lmu?.lapInvalidated).toBe(true);
    expect(resolveLMUInvalidReason([packet!])).toBe("game-invalidated");
  });

  test("preserves clean lap-invalidated flag without inventing an exclusion", () => {
    const packet = lmuServerAdapter.tryParse(
      encodeLMUSourceFrame(lmuSharedMemoryFixture(), 1_800_000_000_000)!,
      null,
    );
    expect(packet?.lmu?.lapInvalidated).toBe(false);
    expect(resolveLMUInvalidReason([packet!])).toBeNull();
  });

  test("records lap boundaries from low-rate live LMU frames", async () => {
    const db = new CapturingDbAdapter();
    const detector = lmuServerAdapter.createLapDetector({ db });
    const firstMemory = lmuSharedMemoryFixture();
    const nextMemory = Buffer.from(firstMemory);
    nextMemory.writeInt32LE(
      4,
      LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.lapNumber,
    );
    nextMemory.writeInt16LE(
      3,
      LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.totalLaps,
    );

    const first = lmuServerAdapter.tryParse(
      encodeLMUSourceFrame(firstMemory, 1_800_000_000_000)!,
      null,
    );
    const next = lmuServerAdapter.tryParse(
      encodeLMUSourceFrame(nextMemory, 1_800_000_001_000)!,
      null,
    );
    expect(first).not.toBeNull();
    expect(next).not.toBeNull();

    await detector.feed(first!);
    await detector.feed(next!);
    expect(db.sessions[0]?.sessionType).toBe("race");

    expect(db.laps).toHaveLength(1);
    expect(db.laps[0]).toMatchObject({
      lapNumber: 4,
      lapTime: 232.25,
    });
  });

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

  test("captures reusable reader bytes before awaiting session-transition invalidation", async () => {
    const memory = lmuSharedMemoryFixture();
    const enteredInvalidation = Promise.withResolvers<void>();
    const releaseInvalidation = Promise.withResolvers<void>();
    const captured: Buffer[] = [];
    const source = new LMUTelemetrySource({
      reader: { start() {}, async stop() {}, readLatest: () => memory },
      async publishUnavailable() {
        enteredInvalidation.resolve();
        await releaseInvalidation.promise;
      },
      async dispatchRawFrame(frame) {
        captured.push(Buffer.from(frame));
      },
    });
    expect(await source.pollOnce()).toBe(true);

    memory.writeUInt32LE(10, LMU_SESSION_EVENT_OFFSET);
    memory.writeDoubleLE(322.5, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
    memory.writeDoubleLE(322.5, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.currentElapsedTime);
    const transition = source.pollOnce();
    await enteredInvalidation.promise;

    memory.writeDoubleLE(999.5, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
    memory.writeDoubleLE(999.5, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.currentElapsedTime);
    releaseInvalidation.resolve();
    expect(await transition).toBe(true);

    const native = decodeLMUSourceFrame(captured[1]!)!;
    expect(native.telemetry.readDoubleLE(LMU_TELEMETRY.elapsedTime)).toBe(322.5);
    expect(native.lmuContext?.key.frameTime).toEqual({ domain: "session", milliseconds: 322_500 });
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

  test("a reused opponent grid encodes, partitions and decodes identically to a freshly built one", () => {
    const memory = lmuSharedMemoryFixture();
    const playerId = memory.readInt32LE(LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.id);
    const shared = new LmuOpponentIdentityTracker().snapshot(memory, "s", 1n, playerId)!;
    const cache = new LMUPartitionContextCache();
    const decoder = createLMUSourceFrameDecoder();
    const encode = (sequence: number, competitors: typeof shared) => encodeLMUSourceFrame(memory, 1_800_000_000_000 + sequence, { context: {
      schemaVersion: 1, key: { sessionKey: "s:1", captureSequence: String(sequence), frameTime: { domain: "session", milliseconds: sequence * 10 } },
      playerVehicleId: playerId, status: "active", supplemental: [], competitors,
    } })!;
    for (const sequence of [1, 2, 10]) {
      const reused = encode(sequence, shared);
      const reusedDecoded = decoder.decode(reused);
      const reusedPartition = partitionLMUSourceFrame(reused, true, cache);
      const fresh = encode(sequence, [...shared]);
      expect(reused.equals(fresh)).toBe(true);
      expect(reusedPartition).toEqual(partitionLMUSourceFrame(fresh));
      expect(reusedDecoded).toEqual(decodeLMUSourceFrame(fresh));
    }
    const tampered = encode(11, shared);
    const vehicle = tampered.lastIndexOf('"vehicleId":42');
    expect(vehicle).toBeGreaterThan(0);
    tampered.write('"vehicleId":43', vehicle);
    expect(createLMUSourceFrameDecoder().decode(tampered)).toBeNull();
    expect(partitionLMUSourceFrame(tampered)).toBeNull();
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
    const preview = await previewLMUDuckDB(path);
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
    for await (const frame of readLMUDuckDBFrames(path)) {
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
    const suppliedFrame = await readLMUDuckDBFrames(suppliedPath).next();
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
