import { describe, expect, test, spyOn } from "bun:test";
import { LmuOpponentIdentityTracker } from "@raceiq/capture-formats/lmu/opponent-snapshot";
import { lmuSnapshotsCoherent } from "@raceiq/game-lmu/test-support/memory-reader";
import { isLmuRestValue } from "@raceiq/shared/telemetry/lmu-rest-channels";
import { LMUTelemetrySource } from "@raceiq/game-lmu/source";
import { normalizeLMUSourceFrame } from "@raceiq/game-lmu/normalizer";
import { GapTrendTracker } from "@raceiq/live-engineer-core/gap-trend";
import { LMU_SOURCE_FRAME_V2_SIZE } from "@raceiq/capture-formats/lmu/frame-header";
import { encodeLMUSourceFrame, decodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { LMU_SHARED_MEMORY_SIZE, LMU_TELEMETRY_HEADER_OFFSET, LMU_TELEMETRY_INFO_OFFSET, LMU_TELEMETRY_INFO_SIZE, LMU_TELEMETRY, LMU_SCORING_INFO_OFFSET, LMU_SCORING_INFO, LMU_SCORING_VEHICLES_OFFSET, LMU_SCORING_VEHICLE, LMU_SCORING_VEHICLE_SIZE } from "@raceiq/capture-formats/lmu/layout";
import { LiveTelemetryProjector, type LiveProjection } from "@raceiq/telemetry-core/telemetry/live-projector";
import { isLiveTelemetryFrameMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { encodeLmuContext, decodeLmuContext, isLmuLiveContextWire } from "@raceiq/shared/telemetry/lmu-context";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import { SparseCaptureEncoder } from "@raceiq/capture-formats/session/sparse-recorder";
import { encodeFrameLength, iterateSessionCaptureRecords, iterateSessionCaptureRecordsAsync } from "@raceiq/capture-formats/session/framing";
import { playerMemory } from "../../../support/player-memory";

describe("LMU Phase 1 player pipeline", () => {
  test("projects independent native energy and double-precision player channels with honest invalid and zero states", () => {
    const memory = playerMemory();
    memory.writeInt32LE(1, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.currentSector);
    const frame = decodeLMUSourceFrame(encodeLMUSourceFrame(memory, 1000)!)!;
    const packet = normalizeLMUSourceFrame(frame)!;
    const projector = new LiveTelemetryProjector();
    const result = projector.project({ packet, receivedAtMs: 1000 });
    const schema = result.schema!;
    const value = (id: string) => result.frame!.values[schema.definitions.findIndex((entry) => entry.semanticId === id)];
    expect(value("fuel.battery-charge-fraction")).toBe(0.25);
    expect(value("fuel.state-of-charge")).toBe(72);
    expect(value("fuel.virtual-energy")).toBeCloseTo(0.63);
    expect(value("diagnostics.regen-kw")).toBe(-80);
    expect(value("engine.water-temperature")).toBe(95);
    expect(value("hybrid.motor.temperature")).toBe(64);
    expect(value("hybrid.motor.torque")).toBe(57);
    expect(value("engine.torque")).toBe(430);
    expect(value("steering.shaft-torque")).toBe(-6.25);
    expect(value("weather.average-path-wetness")).toBe(0.4);
    expect(value("weather.rain-intensity")).toBe(0);
    expect(value("electronics.traction-control-level")).toBe(0);
    expect(value("electronics.abs-level")).toBe(0);
    expect(value("race.penalty-count")).toBe(2);
    expect(value("timing.sector.current-index")).toBe(1);
    expect(schema.definitions.find((entry) => entry.semanticId === "fuel.state-of-charge")?.unit).toBe("%");
    expect(schema.definitions.find((entry) => entry.semanticId === "fuel.virtual-energy")?.unit).toBe("fraction");
    expect(schema.definitions.find((entry) => entry.semanticId === "diagnostics.regen-kw")?.unit).toBe("kW");
    expect(isLiveTelemetryFrameMessageV1(JSON.parse(JSON.stringify(result.frame)), schema)).toBe(true);
    memory.writeFloatLE(NaN, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.virtualEnergy);
    memory.writeDoubleLE(0, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.batteryChargeFraction);
    const invalid = projector.project({ packet: normalizeLMUSourceFrame(decodeLMUSourceFrame(encodeLMUSourceFrame(memory, 1010)!)!)!, receivedAtMs: 1010 }).frame!;
    const energy = schema.definitions.findIndex((entry) => entry.semanticId === "fuel.virtual-energy");
    expect(invalid.values[energy]).toBeNull();
    expect(invalid.states?.[energy]).toBe("invalid");
    expect(invalid.values[schema.definitions.findIndex((entry) => entry.semanticId === "fuel.battery-charge-fraction")]).toBe(0);
  });

  test("carries competitor pit state and missing speed from scoring to engineer hazards", () => {
    const frame = decodeLMUSourceFrame(encodeLMUSourceFrame(playerMemory(), 1000)!)!;
    const player = normalizeLMUSourceFrame(frame)!;
    const competitor = (vehicleId: number, distanceM: number, speed: number | null, inPits: boolean | null) => {
      const channel = (value: number | boolean | null) => ({ state: value === null ? "invalid" : "ok", value });
      return { vehicleId, isPlayer: vehicleId === 1, channels: {
        "race.competitor.position": channel(vehicleId), "race.competitor.total-laps": channel(1),
        "motion.competitor.position.x": channel(player.PositionX + Math.sin(player.Yaw) * distanceM),
        "motion.competitor.position.z": channel(-(player.PositionZ + Math.cos(player.Yaw) * distanceM)),
        "motion.competitor.speed": channel(speed), "race.competitor.in-pits": channel(inPits),
      } };
    };
    const competitors = [
      competitor(1, 0, 40, false), competitor(2, 50, 0, true), competitor(3, 80, 0, false),
      competitor(4, 100, 0, null), competitor(5, 120, null, false),
    ];
    const context = { key: { sessionKey: "lmu-phase1-session" }, playerVehicleId: 1, competitors, supplemental: [] } as unknown as NonNullable<typeof frame.lmuContext>;
    const packet = normalizeLMUSourceFrame({ ...frame, lmuContext: context })!;
    expect(packet.lmu?.competitorInPits).toEqual([false, true, false, null, false]);
    expect(packet.lmu?.competitorSpeed).toEqual([40, 0, 0, 0, null]);
    const projection = new LiveTelemetryProjector().project({ packet, receivedAtMs: 1000 });
    const gap = new GapTrendTracker().feed(projection.radarFrame!, 1000);
    expect(gap?.trafficAhead.map((hazard) => hazard.carId)).toEqual(["3", "4"]);
  });

  test("opponents follow per-car telemetry between scoring updates and fall back to scoring without it", () => {
    const memory = playerMemory();
    const entry = LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY_INFO_SIZE;
    memory.writeUInt8(2, LMU_TELEMETRY_HEADER_OFFSET);
    memory.writeInt32LE(2, entry + LMU_TELEMETRY.id);
    [101, 5, 202].forEach((value, axis) => memory.writeDoubleLE(value, entry + LMU_TELEMETRY.position + axis * 8));
    memory.writeInt32LE(2, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
    const scoring = LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE_SIZE;
    memory.writeInt32LE(2, scoring + LMU_SCORING_VEHICLE.id);
    memory.writeDoubleLE(-7.5, scoring + LMU_SCORING_VEHICLE.pathLateral);
    memory.writeDoubleLE(-5, scoring + LMU_SCORING_VEHICLE.trackEdge);
    const frame = decodeLMUSourceFrame(encodeLMUSourceFrame(memory, 1000)!)!;
    const channels = Object.fromEntries(Object.entries({
      "race.competitor.position": 2, "race.competitor.total-laps": 1,
      "motion.competitor.position.x": 90, "motion.competitor.position.y": 4, "motion.competitor.position.z": 190,
    }).map(([id, value]) => [id, { state: "ok", value }]));
    const lmuContext = { key: { sessionKey: "lmu-phase1-session" }, playerVehicleId: 1, competitors: [2, 9].map((vehicleId) => ({ vehicleId, isPlayer: false, channels })), supplemental: [] } as unknown as NonNullable<typeof frame.lmuContext>;
    const lmu = normalizeLMUSourceFrame({ ...frame, lmuContext })!.lmu!;
    expect(lmu.competitorPositionX).toEqual([101, 90]);
    expect(lmu.competitorPositionY).toEqual([5, 4]);
    expect(lmu.competitorPositionZ).toEqual([-202, -190]);
    expect(lmu.competitorPathLateral).toEqual([-7.5, null]);
    expect(lmu.competitorTrackEdge).toEqual([-5, null]);
  });

  test("native lap fraction resolves boundaries and rejects invalid distance without inventing zero", () => {
    const memory = playerMemory();
    const projector = new LiveTelemetryProjector();
    let timestamp = 1000;
    let slot = -1;
    const project = (distance: number, length: number) => {
      memory.writeDoubleLE(distance, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.lapDistance);
      memory.writeDoubleLE(length, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.lapDistance);
      const packet = normalizeLMUSourceFrame(decodeLMUSourceFrame(encodeLMUSourceFrame(memory, timestamp++)!)!);
      if (!packet) throw new Error("Expected a player packet from the native LMU fixture");
      const result = projector.project({ packet, receivedAtMs: timestamp });
      if (result.schema) slot = result.schema.definitions.findIndex((definition) => definition.semanticId === "timing.lap-fraction");
      return { value: result.frame!.values[slot], state: result.frame!.states?.[slot] ?? "ok" };
    };
    expect(project(250, 1000)).toEqual({ value: 0.25, state: "ok" });
    expect(project(0, 1000)).toEqual({ value: 0, state: "ok" });
    expect(project(1000, 1000)).toEqual({ value: 1, state: "ok" });
    for (const [distance, length] of [[NaN, 1000], [-1, 1000], [1001, 1000], [250, 0], [250, NaN]]) {
      expect(project(distance!, length!).value).toBeNull();
    }
    expect(project(500, 1000)).toEqual({ value: 0.5, state: "ok" });
    memory.writeDoubleLE(20, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
    expect(project(500, 1000)).toEqual({ value: null, state: "stale" });
    memory.writeDoubleLE(20, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.currentElapsedTime);
    expect(project(500, 1000)).toEqual({ value: 0.5, state: "ok" });
  });

  test("invalidates no-player, duplicate identity, rewind and frozen snapshots without guessing a player", async () => {
    let wallNow = 100_000;
    let monotonicNow = 500;
    const wallClock = spyOn(Date, "now").mockImplementation(() => wallNow);
    const monotonicClock = spyOn(performance, "now").mockImplementation(() => monotonicNow);
    const memory = playerMemory();
    let available = true;
    const contexts: LmuLiveContext[] = [];
    const frames: Buffer[] = [];
    const source = new LMUTelemetrySource({ rest: false, reader: { start() {}, async stop() {}, readLatest: () => available ? memory : null }, dispatchRawFrame: async (frame) => { frames.push(frame); }, publishUnavailable: (context) => { contexts.push(context); } });
    try {
      expect(await source.pollOnce()).toBe(true);
      const firstKey = decodeLMUSourceFrame(frames[0]!)!.lmuContext!.key.sessionKey;
      memory.writeDoubleLE(1, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
      expect(await source.pollOnce()).toBe(true);
      expect(decodeLMUSourceFrame(frames[1]!)!.lmuContext!.key.sessionKey).not.toBe(firstKey);
      wallNow -= 50_000;
      monotonicNow += 1001;
      expect(await source.pollOnce()).toBe(false);
      expect(contexts.at(-1)?.status).toBe("unavailable");
      memory.writeDoubleLE(2, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
      expect(await source.pollOnce()).toBe(true);
      available = false;
      wallNow -= 50_000;
      monotonicNow += 1001;
      expect(await source.pollOnce()).toBe(false);
      memory.writeUInt8(0, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.isPlayer);
      expect(await source.pollOnce()).toBe(false);
      memory.writeUInt8(1, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.isPlayer);
      available = true;
      memory.copy(memory, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE_SIZE, LMU_SCORING_VEHICLES_OFFSET, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE_SIZE);
      memory.writeInt32LE(2, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
      expect(await source.pollOnce()).toBe(false);
      expect(frames).toHaveLength(3);
    } finally { await source.stop(); wallClock.mockRestore(); monotonicClock.mockRestore(); }
  });

  test("invalidates ambiguous telemetry, garage and pause, and rotates generation after slot and vehicle changes", async () => {
    const memory = playerMemory();
    const frames: Buffer[] = [];
    const unavailable: LmuLiveContext[] = [];
    const source = new LMUTelemetrySource({ rest: false, reader: { start() {}, async stop() {}, readLatest: () => memory }, dispatchRawFrame: async (frame) => { frames.push(frame); }, publishUnavailable: (context) => { unavailable.push(context); } });
    const lastContext = () => decodeLMUSourceFrame(frames.at(-1)!)!.lmuContext!;
    try {
      expect(await source.pollOnce()).toBe(true);
      const initialKey = lastContext().key.sessionKey;
      memory.copy(memory, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY_INFO_SIZE, LMU_TELEMETRY_INFO_OFFSET, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY_INFO_SIZE);
      memory.writeUInt8(2, LMU_TELEMETRY_HEADER_OFFSET);
      memory.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET + 1);
      expect(await source.pollOnce()).toBe(false);
      expect(unavailable.at(-1)?.status).toBe("unavailable");
      memory.writeInt32LE(7, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.id);
      expect(await source.pollOnce()).toBe(true);
      const slotKey = lastContext().key.sessionKey;
      expect(slotKey).not.toBe(initialKey);
      memory.writeUInt8(1, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.inGarageStall);
      expect(await source.pollOnce()).toBe(false);
      memory.writeUInt8(0, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.inGarageStall);
      memory.writeUInt8(9, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.gamePhase);
      expect(await source.pollOnce()).toBe(false);
      memory.writeUInt8(0, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.gamePhase);
      memory.writeInt32LE(84, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY_INFO_SIZE + LMU_TELEMETRY.id);
      memory.writeInt32LE(84, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.id);
      expect(await source.pollOnce()).toBe(true);
      expect(lastContext().playerVehicleId).toBe(84);
      expect(lastContext().key.sessionKey).not.toBe(slotKey);
    } finally { await source.stop(); }
  });

  test("does not restore a lost player identity while previously queued frames finish", async () => {
    const memory = playerMemory();
    memory.write("Ferrari 499P", LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.vehicleName);
    memory.write("Circuit de la Sarthe", LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.trackName);
    const firstStarted = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    const firstGate = Promise.withResolvers<void>();
    const secondGate = Promise.withResolvers<void>();
    let dispatched = 0;
    const source = new LMUTelemetrySource({
      rest: false,
      reader: { start() {}, async stop() {}, readLatest: () => memory },
      dispatchRawFrame: async () => {
        if (++dispatched === 1) { firstStarted.resolve(); await firstGate.promise; }
        else { secondStarted.resolve(); await secondGate.promise; }
      },
    });
    const first = source.pollOnce();
    await firstStarted.promise;
    expect(source.currentIdentity?.carName).toBe("Ferrari 499P");
    memory.writeDoubleLE(11, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
    const second = source.pollOnce();
    memory.writeUInt8(0, LMU_TELEMETRY_HEADER_OFFSET + 2);
    const invalidated = source.pollOnce();
    firstGate.resolve();
    await secondStarted.promise;
    try { expect(source.currentIdentity).toBeNull(); }
    finally {
      secondGate.resolve();
      await Promise.all([first, second, invalidated]);
      await source.stop();
    }
  });
  test("validates condition values by semantic shape and preserves zero", () => {
    expect(isLmuRestValue("lmu.rest.condition.aero", 0)).toBe(true);
    expect(isLmuRestValue("lmu.rest.condition.aero", [0, 0, 0, 0])).toBe(false);
    expect(isLmuRestValue("lmu.rest.condition.brakes", [0, 0, 0, 0])).toBe(true);
    expect(isLmuRestValue("lmu.rest.condition.brakes", 0)).toBe(false);
    expect(isLmuRestValue("lmu.rest.condition.suspension", [0, 0, 0, 0])).toBe(true);
    expect(isLmuRestValue("lmu.rest.condition.suspension", [0, 0, 0])).toBe(false);
  });

  test("retains precise changing contexts through production sparse framing and rejects malformed capture metadata", async () => {
    const memory = playerMemory();
    const context: LmuLiveContext = { schemaVersion: 1, key: { sessionKey: "capture", captureSequence: "9007199254740993", frameTime: { domain: "monotonic", nanoseconds: 9007199254740993123n } }, playerVehicleId: 42, status: "active", supplemental: [] };
    const first = encodeLMUSourceFrame(memory, 1000, { context })!;
    memory.writeFloatLE(0, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.virtualEnergy);
    const second = encodeLMUSourceFrame(memory, 1010, { context: { ...context, key: { ...context.key, captureSequence: "9007199254740994" } } })!;
    const encoder = new SparseCaptureEncoder("lmu");
    const prefix = encodeFrameLength(first.length);
    const firstPayload = encoder.encode(first, 0);
    const delta = encoder.encode(second, prefix.length + firstPayload.length);
    expect(delta.length).toBeLessThan(LMU_SOURCE_FRAME_V2_SIZE / 10);
    const bytes = Buffer.concat([prefix, firstPayload, encodeFrameLength(delta.length), delta]);
    const sync = [...iterateSessionCaptureRecords(bytes, 0, { strict: true })].filter((entry) => entry.kind === "frame");
    expect(sync.map((entry) => entry.frame)).toEqual([first, second]);
    async function* chunks() { for (let offset = 0; offset < bytes.length; offset += 777) yield bytes.subarray(offset, offset + 777); }
    const asyncRecords = await Array.fromAsync(iterateSessionCaptureRecordsAsync(chunks(), { strict: true }));
    expect(asyncRecords.filter((entry) => entry.kind === "frame").map((entry) => entry.frame)).toEqual([first, second]);
    expect(decodeLMUSourceFrame(second)!.lmuContext!.key.frameTime).toEqual(context.key.frameTime);
    const competitorContext: LmuLiveContext = {
      ...context,
      competitors: [{
        vehicleId: 42,
        incarnation: 0,
        isPlayer: true,
        channels: {
          "timing.competitor.total-time": {
            semanticId: "timing.competitor.total-time",
            value: 0,
            unit: "s",
            mappingStatus: "direct",
            state: "ok",
            confidence: 1,
            freshness: "fresh",
            confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
            provenance: {
              simulator: "lmu",
              parserId: "lmu-scoring",
              parserVersion: "1",
              resolverVersion: "1",
              catalogVersion: "1",
              catalogHash: "test",
              observedAt: { domain: "monotonic", nanoseconds: 9007199254740993123n },
              sourceObservation: { timestamp: { domain: "monotonic", nanoseconds: 9007199254740993123n }, updateSequence: 9007199254740993123n },
            },
            schemaVersion: "1",
            limitations: [],
          },
        },
      }],
    };
    const competitorWire = JSON.parse(JSON.stringify(encodeLmuContext(competitorContext)));
    expect(decodeLmuContext(competitorWire)).toEqual(competitorContext);
    const scoringOnlyContext = { ...context, playerVehicleId: null, competitors: [] as const };
    expect(isLmuLiveContextWire(encodeLmuContext(scoringOnlyContext))).toBe(true);
    expect(isLmuLiveContextWire(competitorWire)).toBe(true);
    const impreciseWire = structuredClone(competitorWire);
    impreciseWire.competitors[0].channels["timing.competitor.total-time"].provenance.sourceObservation.updateSequence = "1".repeat(41);
    expect(isLmuLiveContextWire(impreciseWire)).toBe(false);
    competitorWire.competitors[0].channels["timing.competitor.total-time"].provenance.sourceObservation.updateSequence = "9007199254740993124";
    expect(decodeLmuContext(competitorWire)!.competitors?.[0]?.channels["timing.competitor.total-time"]?.provenance.sourceObservation?.updateSequence).toBe(9007199254740993124n);
    const corrupt = Buffer.from(first);
    corrupt.writeUInt8(255, 28 + LMU_TELEMETRY_HEADER_OFFSET + 1);
    expect(decodeLMUSourceFrame(corrupt)).toBeNull();
    expect(decodeLmuContext({ ...encodeLmuContext(context), competitors: [] })).toBeNull();
  });
});

describe("LMU scoring competitor snapshots", () => {
  test("preserves scalar competitor positions through native source dispatch and live context encoding", async () => {
    const memory = playerMemory();
    const projector = new LiveTelemetryProjector();
    const projected: LiveProjection[] = [];
    const contexts: NonNullable<NonNullable<ReturnType<typeof normalizeLMUSourceFrame>>["lmuContext"]>[] = [];
    const source = new LMUTelemetrySource({
      rest: false,
      reader: { start() {}, async stop() {}, readLatest: () => memory },
      dispatchRawFrame: async (rawFrame) => {
        const packet = normalizeLMUSourceFrame(decodeLMUSourceFrame(rawFrame)!)!;
        if (packet.lmuContext) contexts.push(packet.lmuContext);
        projected.push(projector.project({ packet, receivedAtMs: 1000 + projected.length }));
      },
      publishUnavailable() {},
    });
    try {
      memory.writeUInt8(3, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.place);
      expect(await source.pollOnce()).toBe(true);
      const first = projected[0]!;
      expect(isLiveTelemetryFrameMessageV1(JSON.parse(JSON.stringify(first.frame)), first.schema!)).toBe(true);
      expect("lmu" in first.frame!).toBe(false);
      const context = decodeLmuContext(JSON.parse(JSON.stringify(encodeLmuContext(contexts[0]!))))!;
      expect(context.competitors?.[0]).toMatchObject({
        vehicleId: 42,
        channels: { "race.competitor.position": { value: 3, state: "ok", unit: "count" } },
      });

      memory.writeUInt8(0, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.place);
      memory.writeDoubleLE(10.5, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.currentElapsedTime);
      expect(await source.pollOnce()).toBe(true);
      const next = projected[1]!.frame!;
      expect(isLiveTelemetryFrameMessageV1(JSON.parse(JSON.stringify(next)), first.schema!)).toBe(true);
      const invalid = decodeLmuContext(JSON.parse(JSON.stringify(encodeLmuContext(contexts[1]!))))!;
      expect(invalid.competitors?.[0]?.channels["race.competitor.position"]).toMatchObject({
        value: null, state: "invalid", unit: "count",
      });
    } finally {
      await source.stop();
    }
  });

  test("keeps mID identity through reorder, increments reuse incarnations, rejects duplicates and supports no-player grids", () => {
    const memory = playerMemory();
    const tracker = new LmuOpponentIdentityTracker();
    const first = tracker.snapshot(memory, "session-generation", 1n, 42)!;
    expect(first.map((entry) => [entry.vehicleId, entry.incarnation, entry.isPlayer])).toEqual([[42, 0, true]]);
    expect(first[0]!.channels["motion.competitor.position.x"]!.unit).toBe("m");
    expect(first[0]!.channels["motion.competitor.local-velocity.x"]!.unit).toBe("m/s");
    expect(first[0]!.channels["race.competitor.estimated-lap-time"]!.semanticId).toBe("race.competitor.estimated-lap-time");
    const firstId = LMU_SCORING_VEHICLES_OFFSET;
    const secondId = firstId + LMU_SCORING_VEHICLE_SIZE;
    memory.writeInt32LE(7, secondId + LMU_SCORING_VEHICLE.id);
    memory.write("Opponent", secondId + LMU_SCORING_VEHICLE.driverName);
    memory.write("Car B", secondId + LMU_SCORING_VEHICLE.vehicleName);
    memory.write("GT3", secondId + LMU_SCORING_VEHICLE.vehicleClass);
    memory.writeInt16LE(0, secondId + LMU_SCORING_VEHICLE.totalLaps);
    memory.writeUInt8(0, secondId + LMU_SCORING_VEHICLE.isPlayer);
    memory.writeInt32LE(2, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
    const expanded = tracker.snapshot(memory, "session-generation", 2n, 42)!;
    expect(expanded.map((entry) => entry.vehicleId)).toEqual([42, 7]);
    const firstRow = Buffer.from(memory.subarray(firstId, firstId + LMU_SCORING_VEHICLE_SIZE));
    const secondRow = Buffer.from(memory.subarray(secondId, secondId + LMU_SCORING_VEHICLE_SIZE));
    secondRow.copy(memory, firstId);
    firstRow.copy(memory, secondId);
    const reordered = tracker.snapshot(memory, "session-generation", 3n, 42)!;
    expect(reordered.map((entry) => [entry.vehicleId, entry.incarnation])).toEqual([[7, 0], [42, 0]]);
    memory.copy(memory, firstId, secondId, secondId + LMU_SCORING_VEHICLE_SIZE);
    expect(tracker.snapshot(memory, "session-generation", 4n, 42)).toBeNull();
    secondRow.copy(memory, firstId);
    firstRow.copy(memory, secondId);
    memory.writeInt32LE(1, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
    memory.writeUInt8(1, firstId + LMU_SCORING_VEHICLE.isPlayer);
    expect(tracker.snapshot(memory, "session-generation", 5n, 7)!.map((entry) => entry.vehicleId)).toEqual([7]);
    firstRow.copy(memory, secondId);
    memory.writeUInt8(0, secondId + LMU_SCORING_VEHICLE.isPlayer);
    memory.writeInt32LE(2, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
    const rejoined = tracker.snapshot(memory, "session-generation", 6n, 7)!;
    expect(rejoined.find((entry) => entry.vehicleId === 42)?.incarnation).toBe(1);
    memory.write("Rejoined", secondId + LMU_SCORING_VEHICLE.driverName);
    expect(tracker.snapshot(memory, "session-generation", 7n, 7)!.find((entry) => entry.vehicleId === 42)?.incarnation).toBe(2);
    memory.writeUInt8(0, firstId + LMU_SCORING_VEHICLE.isPlayer);
    const noPlayer = tracker.snapshot(memory, "session-generation", 8n, null)!;
    expect(noPlayer.every((entry) => !entry.isPlayer)).toBe(true);
  });

  test("retains scoring source sequence at repeated clock and advances it on scoring time updates", () => {
    const memory = playerMemory();
    const tracker = new LmuOpponentIdentityTracker();
    const observationSequence = (captureSequence: bigint) => tracker.snapshot(memory, "session-generation", captureSequence, 42)![0]!.channels["race.competitor.scoring-time"]!.provenance.sourceObservation!.updateSequence;
    const first = observationSequence(1n);
    expect(observationSequence(2n)).toBe(first);
    memory.writeDoubleLE(10.5, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.currentElapsedTime);
    expect(observationSequence(3n)).toBe(first + 1n);
  });
  test("publishes scoring-only contexts without dispatching fabricated player frames", async () => {
    const memory = playerMemory();
    memory.writeUInt8(0, LMU_TELEMETRY_HEADER_OFFSET + 2);
    const contexts: LmuLiveContext[] = [];
    const frames: Buffer[] = [];
    const source = new LMUTelemetrySource({
      rest: false,
      reader: { start() {}, async stop() {}, readLatest: () => memory },
      dispatchRawFrame: async (frame) => { frames.push(frame); },
      publishScoringContext: (context) => { contexts.push(context); },
    });
    try {
      expect(await source.pollOnce()).toBe(true);
      expect(contexts.at(-1)).toMatchObject({ status: "active", playerVehicleId: 42, competitors: [{ vehicleId: 42, isPlayer: true }] });
      expect(await source.pollOnce()).toBe(false);
      memory.writeDoubleLE(11, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.currentElapsedTime);
      expect(await source.pollOnce()).toBe(true);
      expect(contexts.at(-1)?.key.captureSequence).toBe("2");
      expect(frames).toHaveLength(0);
    } finally { await source.stop(); }
  });
});

test("LMU coherence covers scoring and active player telemetry, while scoring-only snapshots need no guessed slot", () => {
  const first = Buffer.alloc(LMU_SHARED_MEMORY_SIZE);
  const second = Buffer.from(first);
  first.writeInt32LE(1, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
  second.writeInt32LE(1, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
  expect(lmuSnapshotsCoherent(first, second)).toBe(true);
  second.writeDoubleLE(1, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.lapDistance);
  expect(lmuSnapshotsCoherent(first, second)).toBe(false);
  first.copy(second);
  second.writeDoubleLE(2, LMU_TELEMETRY_INFO_OFFSET);
  expect(lmuSnapshotsCoherent(first, second)).toBe(true);
  first.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET);
  first.writeUInt8(0, LMU_TELEMETRY_HEADER_OFFSET + 1);
  first.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET + 2);
  first.copy(second);
  second.writeDoubleLE(3, LMU_TELEMETRY_INFO_OFFSET);
  expect(lmuSnapshotsCoherent(first, second)).toBe(false);
  first.writeUInt8(2, LMU_TELEMETRY_HEADER_OFFSET);
  first.copy(second);
  second.writeInt32LE(7, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY_INFO_SIZE + LMU_TELEMETRY.id);
  expect(lmuSnapshotsCoherent(first, second)).toBe(false);
});

test("retains distinct scoring time/lap gaps and remote pit limitations, including zero and invalid reports", () => {
  const memory = playerMemory();
  const offset = LMU_SCORING_VEHICLES_OFFSET;
  memory.writeDoubleLE(2.5, offset + LMU_SCORING_VEHICLE.timeBehindNext);
  memory.writeInt32LE(1, offset + LMU_SCORING_VEHICLE.lapsBehindNext);
  memory.writeDoubleLE(17.25, offset + LMU_SCORING_VEHICLE.timeBehindLeader);
  memory.writeInt32LE(2, offset + LMU_SCORING_VEHICLE.lapsBehindLeader);
  memory.writeUInt8(1, offset + LMU_SCORING_VEHICLE.inPits);
  memory.writeUInt8(3, offset + LMU_SCORING_VEHICLE.pitState);
  const tracker = new LmuOpponentIdentityTracker();
  const channels = tracker.snapshot(memory, "scoring-reports", 1n, 42)![0]!.channels;
  expect(channels["race.competitor.time-behind-next"]).toMatchObject({ value: 2.5, unit: "s", state: "ok" });
  expect(channels["race.competitor.laps-behind-next"]).toMatchObject({ value: 1, unit: "count", state: "ok" });
  expect(channels["race.competitor.time-behind-leader"]).toMatchObject({ value: 17.25, unit: "s", state: "ok" });
  expect(channels["race.competitor.laps-behind-leader"]).toMatchObject({ value: 2, unit: "count", state: "ok" });
  expect(channels["race.competitor.in-pits"]).toMatchObject({ value: true, unit: "boolean", state: "ok" });
  expect(channels["race.competitor.in-pits"]!.limitations.join(" ")).toContain("not always accurate for remote vehicles");
  expect(channels["race.competitor.pit-state"]).toMatchObject({ value: 3, state: "ok" });
  expect(channels["race.competitor.server-scored"]).toMatchObject({ value: false, state: "ok" });
  memory.writeDoubleLE(0, offset + LMU_SCORING_VEHICLE.timeBehindNext);
  memory.writeInt32LE(0, offset + LMU_SCORING_VEHICLE.lapsBehindNext);
  memory.writeDoubleLE(-1, offset + LMU_SCORING_VEHICLE.timeBehindLeader);
  memory.writeInt32LE(-1, offset + LMU_SCORING_VEHICLE.lapsBehindLeader);
  memory.writeUInt8(255, offset + LMU_SCORING_VEHICLE.pitState);
  const invalid = tracker.snapshot(memory, "scoring-reports", 2n, 42)![0]!.channels;
  expect(invalid["race.competitor.time-behind-next"]).toMatchObject({ value: 0, state: "ok" });
  expect(invalid["race.competitor.laps-behind-next"]).toMatchObject({ value: 0, state: "ok" });
  expect(invalid["race.competitor.time-behind-leader"]).toMatchObject({ value: null, state: "invalid" });
  expect(invalid["race.competitor.laps-behind-leader"]).toMatchObject({ value: null, state: "invalid" });
  expect(invalid["race.competitor.pit-state"]).toMatchObject({ value: null, state: "invalid" });
});
