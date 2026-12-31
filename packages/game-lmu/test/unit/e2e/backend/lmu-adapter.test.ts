import { describe, expect, test } from "bun:test";
import {
  resolveLMUCar,
  resolveLMUTrack,
} from "@raceiq/game-lmu-metadata/catalog";
import { resolveLMUInvalidReason } from "@raceiq/game-lmu/lap-policy";
import { lmuServerAdapter } from "@raceiq/game-lmu";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import { LiveEngineerVoiceEngine } from "@raceiq/live-engineer-core/live-engineer-voice-engine";
import {
  LMU_SCORING_INFO,
  LMU_SCORING_INFO_OFFSET,
  LMU_SCORING_VEHICLE,
  LMU_SCORING_VEHICLES_OFFSET,
  LMU_SESSION_EVENT_OFFSET,
  LMU_SHARED_MEMORY_SIZE,
  LMU_TELEMETRY,
  LMU_TELEMETRY_INFO_OFFSET,
  LMU_WHEEL,
  LMU_WHEEL_SIZE,
} from "@raceiq/capture-formats/lmu/layout";
import { normalizeLMUSourceFrame } from "@raceiq/game-lmu/normalizer";
import { LMUTelemetrySource } from "@raceiq/game-lmu/source";
import { canHandleLMUSourceFrame } from "@raceiq/capture-formats/lmu/frame-header";
import {
  decodeLMUSourceFrame,
  encodeLMUSourceFrame,
  createLMUSourceFrameDecoder,
} from "@raceiq/capture-formats/lmu/source-frame";
import { LmuOpponentIdentityTracker } from "@raceiq/capture-formats/lmu/opponent-snapshot";
import { LMUPartitionContextCache, partitionLMUSourceFrame } from "@raceiq/capture-formats/lmu/partition";
import { lmuSharedMemoryFixture } from "../../../support/lmu-shared-memory";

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

  test("early imports with the wheel speed as patch velocity decode to real slip", () => {
    const slipOf = (patch: number, rotation: number) => {
      const memory = lmuSharedMemoryFixture();
      const rearLeft = LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.wheels + 2 * LMU_WHEEL_SIZE;
      memory.writeDoubleLE(patch, rearLeft + LMU_WHEEL.longitudinalPatchVelocity);
      memory.writeDoubleLE(70, rearLeft + LMU_WHEEL.longitudinalGroundVelocity);
      memory.writeDoubleLE(rotation, rearLeft + LMU_WHEEL.rotation);
      return lmuServerAdapter.tryParse(encodeLMUSourceFrame(memory, 1_800_000_000_000)!, null)!.TireSlipRatioRL;
    };
    expect(slipOf(70.7, 70.7 / 0.33)).toBeCloseTo(0.01, 5);
    // The game itself turns wheels the other way, so its wheelspin and lockups stay as they are.
    expect(slipOf(70, -140 / 0.33)).toBeCloseTo(1, 5);
    expect(slipOf(-70, 0)).toBeCloseTo(-1, 5);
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
});

describe("LMU channel availability", () => {
  const nativeFrame = () => {
    const memory = lmuSharedMemoryFixture();
    memory.writeUInt8(2, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.electricBoostMotorState);
    return decodeLMUSourceFrame(encodeLMUSourceFrame(memory, 1_800_000_000_000)!)!;
  };

  test("a native frame carries every extension, in the stored key order", () => {
    const packet = normalizeLMUSourceFrame(nativeFrame())!;
    expect(Object.keys(packet.lmu!)).toEqual([
      "carId", "trackId", "gameVersion", "elapsedTime", "scoringCurrentElapsedTime", "telemetryElapsedTime", "scoringElapsedTime", "sessionType", "sessionTypeOrdinal",
      "deltaBest", "vehicleId", "driverName", "carName", "carModel", "vehicleClass", "trackName", "trackLengthM",
      "wheelFlat", "wheelDetached", "dentSeverity", "lapDistanceM", "lapDistancePct", "currentSectorIndex",
      "bestSector1", "bestSector2", "lastSector1", "lastSector2", "currentSector1", "currentSector2",
      "lapInvalidated", "currentLapValid", "inPits", "pitState", "frontTireCompound", "rearTireCompound",
      "rearFlapActivated", "rearFlapLegalStatus", "speedLimiterActive", "tcActive", "absActive", "tcCutLevel", "tcLevel", "absLevel",
      "motorMap", "migration", "frontAntiSway", "rearAntiSway", "batteryChargeFraction", "stateOfCharge", "virtualEnergy", "regenKw",
      "trackLimitsSteps", "trackGripLevel", "cloudCoverage", "engineRpm", "engineWaterTemp", "engineOilTemp", "engineTorque",
      "motorRpm", "motorTorque", "motorTemperature", "motorWaterTemperature", "motorState", "steeringShaftTorque",
      "throttle", "brake", "steering", "clutch", "timeGapCarAhead", "timeGapCarBehind", "timeGapPlaceAhead", "timeGapPlaceBehind",
      "rainIntensity", "darkCloud", "minimumPathWetness", "maximumPathWetness", "averagePathWetness", "wind",
      "ignitionStarter", "scheduledStops", "overheating", "penaltyCount", "pitStopCount", "primaryFlag", "underYellow", "countLapFlag",
      "inGarageStall", "finishStatus", "control", "yellowFlagState", "sectorFlags", "gamePhase",
    ]);
    expect(packet).toMatchObject({ RacePosition: 2, FuelCapacity: 90, BestLap: 230.5, LastLap: 232.25, RainPercent: 0, WeatherType: 0, DrsActive: 1 });
  });

  test("a synthetic frame carries only the channels it lists", () => {
    const packet = normalizeLMUSourceFrame({
      ...nativeFrame(), schemaVersion: 4, syntheticChannels: ["Lap Dist", "TC", "SoC", "Throttle Pos Unfiltered", "Brakes Temp"],
    })!;
    expect(Object.keys(packet.lmu!)).toEqual([
      "carId", "trackId", "gameVersion", "elapsedTime", "scoringCurrentElapsedTime", "sessionType", "sessionTypeOrdinal", "driverName", "carName", "carModel", "vehicleClass",
      "trackName", "trackLengthM", "lapDistanceM", "lapDistancePct", "tcActive", "stateOfCharge", "throttle",
    ]);
    expect(packet).toMatchObject({
      Accel: 191, Brake: NaN, Clutch: NaN, Steer: NaN, Gear: NaN, DistanceTraveled: 32_252, CurrentEngineRpm: NaN, EngineMaxRpm: NaN,
      Power: NaN, Torque: NaN, Fuel: NaN, FuelCapacity: NaN, BestLap: NaN, LastLap: NaN, LapNumber: NaN, RacePosition: NaN,
      BrakeTempFrontLeft: 500, TirePressureFrontLeft: NaN, DrsActive: NaN, TrackTemp: NaN, AirTemp: NaN, RainPercent: NaN, WeatherType: NaN,
      nativeInputs: { throttle: 0.75, brake: NaN, steering: NaN },
    });
  });
});
