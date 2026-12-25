import { registerGame } from "@raceiq/shared/games/registry";
import { accServerAdapter } from "../../src/index";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { describe, test, expect, afterAll } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { parseAccBuffers } from "../../src/parser";
import { parseAccLapIndex } from "../../src/lap-index";
import { PHYSICS, GRAPHICS, STATIC } from "@raceiq/capture-formats/acc/structs";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { parseRawLapFramesFromBuffer } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline"
import { getAccTrackName } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc"
import { getAccCarName } from "@raceiq/game-acc-metadata/racing/cars/acc"
import { ACC_PACKED_MAGIC, packTriplet, unpackTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";

registerGame(accServerAdapter);
registerServerGame(accServerAdapter);

afterAll(() => stopMaintenanceTasks());

/** Helper: create a minimal physics buffer with given values */
function makePhysicsBuf(overrides: Record<string, number> = {}): Buffer {
  const buf = Buffer.alloc(PHYSICS.SIZE);
  buf.writeFloatLE(overrides.gas ?? 0.8, PHYSICS.gas.offset);
  buf.writeFloatLE(overrides.brake ?? 0.0, PHYSICS.brake.offset);
  buf.writeFloatLE(overrides.fuel ?? 50.0, PHYSICS.fuel.offset);
  buf.writeInt32LE(overrides.gear ?? 4, PHYSICS.gear.offset);
  buf.writeInt32LE(overrides.rpms ?? 7500, PHYSICS.rpms.offset);
  buf.writeFloatLE(overrides.steerAngle ?? 0.1, PHYSICS.steerAngle.offset);
  buf.writeFloatLE(overrides.speedKmh ?? 180.0, PHYSICS.speedKmh.offset);
  buf.writeFloatLE(overrides.heading ?? 1.5, PHYSICS.heading.offset);
  buf.writeFloatLE(overrides.pitch ?? 0.02, PHYSICS.pitch.offset);
  buf.writeFloatLE(overrides.roll ?? 0.01, PHYSICS.roll.offset);
  buf.writeFloatLE(overrides.tc ?? 3, PHYSICS.tc.offset);
  buf.writeFloatLE(overrides.abs ?? 2, PHYSICS.abs.offset);
  buf.writeFloatLE(overrides.brakeBias ?? 0.58, PHYSICS.brakeBias.offset);
  // Tire temps
  buf.writeFloatLE(overrides.tyreTempFL ?? 85.0, PHYSICS.tyreTempFL.offset);
  buf.writeFloatLE(overrides.tyreTempFR ?? 86.0, PHYSICS.tyreTempFR.offset);
  buf.writeFloatLE(overrides.tyreTempRL ?? 90.0, PHYSICS.tyreTempRL.offset);
  buf.writeFloatLE(overrides.tyreTempRR ?? 91.0, PHYSICS.tyreTempRR.offset);
  // Tire core temps
  buf.writeFloatLE(85.0, PHYSICS.tyreCoreFL.offset);
  buf.writeFloatLE(86.0, PHYSICS.tyreCoreFR.offset);
  buf.writeFloatLE(90.0, PHYSICS.tyreCoreRL.offset);
  buf.writeFloatLE(91.0, PHYSICS.tyreCoreRR.offset);
  // Three-band surface temperatures
  buf.writeFloatLE(84.0, PHYSICS.tyreTempInnerFL.offset);
  buf.writeFloatLE(85.0, PHYSICS.tyreTempMiddleFL.offset);
  buf.writeFloatLE(86.0, PHYSICS.tyreTempOuterFL.offset);
  // Tire pressures (PSI)
  buf.writeFloatLE(27.5, PHYSICS.tyrePressureFL.offset);
  buf.writeFloatLE(27.6, PHYSICS.tyrePressureFR.offset);
  buf.writeFloatLE(27.3, PHYSICS.tyrePressureRL.offset);
  buf.writeFloatLE(27.4, PHYSICS.tyrePressureRR.offset);
  return buf;
}

/** Helper: create a minimal graphics buffer */
function makeGraphicsBuf(overrides: Record<string, number> = {}): Buffer {
  const buf = Buffer.alloc(GRAPHICS.SIZE);
  buf.writeInt32LE(overrides.status ?? 2, GRAPHICS.status.offset);
  buf.writeInt32LE(overrides.session ?? 0, GRAPHICS.session.offset);
  buf.writeInt32LE(overrides.flag ?? 0, GRAPHICS.flag.offset);
  buf.writeInt32LE(overrides.completedLaps ?? 3, GRAPHICS.completedLaps.offset);
  buf.writeInt32LE(overrides.position ?? 1, GRAPHICS.position.offset);
  buf.writeInt32LE(overrides.iCurrentTime ?? 45000, GRAPHICS.iCurrentTime.offset);
  buf.writeInt32LE(overrides.iLastTime ?? 92345, GRAPHICS.iLastTime.offset);
  buf.writeInt32LE(overrides.iBestTime ?? 91234, GRAPHICS.iBestTime.offset);
  return buf;
}

/** Helper: create a minimal static buffer */
function makeStaticBuf(overrides: { carModel?: string; track?: string; maxRpm?: number; maxFuel?: number } = {}): Buffer {
  const buf = Buffer.alloc(STATIC.SIZE);
  const carModel = overrides.carModel ?? "bmw_m4_gt3";
  buf.write(carModel, STATIC.carModel.offset, "utf16le");
  const track = overrides.track ?? "monza";
  buf.write(track, STATIC.track.offset, "utf16le");
  buf.writeInt32LE(overrides.maxRpm ?? 9000, STATIC.maxRpm.offset);
  buf.writeFloatLE(overrides.maxFuel ?? 120, STATIC.maxFuel.offset);
  return buf;
}

function frameAccTriplet(overrides: {
  currentLapMs: number;
  lastLapMs: number;
  completedLaps?: number;
}): Buffer {
  const triplet = packTriplet(
    ACC_PACKED_MAGIC,
    0,
    0,
    makePhysicsBuf({}),
    makeGraphicsBuf({
      iCurrentTime: overrides.currentLapMs,
      iLastTime: overrides.lastLapMs,
      completedLaps: overrides.completedLaps ?? 3,
    }),
    makeStaticBuf(),
  );
  const frame = Buffer.alloc(4 + triplet.length);
  frame.writeUInt32LE(triplet.length, 0);
  triplet.copy(frame, 4);
  return frame;
}

describe("parseRawLapFrames — delayed ACC finish", () => {
  test("does not append stale LastLap from boundary frame", () => {
    const raw = Buffer.concat([
      frameAccTriplet({ currentLapMs: 89522, lastLapMs: 97200 }),
      frameAccTriplet({ currentLapMs: 2, lastLapMs: 97200 }),
    ]);

    const packets = parseRawLapFramesFromBuffer(raw, 0, 1, "acc");

    expect(packets).toHaveLength(1);
    expect(packets[0]!.CurrentLap).toBeCloseTo(89.522);
  });

  test("appends fresh LastLap from boundary frame even when faster", () => {
    const raw = Buffer.concat([
      frameAccTriplet({ currentLapMs: 89522, lastLapMs: 97200 }),
      frameAccTriplet({ currentLapMs: 2, lastLapMs: 89540 }),
    ]);

    const packets = parseRawLapFramesFromBuffer(raw, 0, 1, "acc");

    expect(packets).toHaveLength(2);
    expect(packets[1]!.CurrentLap).toBeCloseTo(89.54);
  });

  test("appends tied LastLap when boundary advances the lap number", () => {
    const raw = Buffer.concat([
      frameAccTriplet({ currentLapMs: 89522, lastLapMs: 89540, completedLaps: 3 }),
      frameAccTriplet({ currentLapMs: 2, lastLapMs: 89540, completedLaps: 4 }),
    ]);

    const packets = parseRawLapFramesFromBuffer(raw, 0, 1, "acc");

    expect(packets).toHaveLength(2);
    expect(packets[1]!.CurrentLap).toBeCloseTo(89.54);
  });
});

describe("ACC parser", () => {
  test("parseAccBuffers returns a valid TelemetryPacket", () => {
    const packet = parseAccBuffers(makePhysicsBuf(), makeGraphicsBuf(), makeStaticBuf());

    expect(packet).not.toBeNull();
    expect(packet!.gameId).toBe("acc");
    expect(packet!.CurrentEngineRpm).toBeCloseTo(7500);
    expect(packet!.Accel).toBeGreaterThan(0);
    expect(packet!.Brake).toBe(0);
    expect(packet!.Gear).toBe(3);
    expect(packet!.LapNumber).toBe(4);
    expect(packet!.RacePosition).toBe(1);
    expect(packet!.Yaw).toBeCloseTo(1.5);
  });

  test.each([[1, 127], [0, 0], [-1, -127]])("maps right-positive ACC steering %d to input %d", (native, expected) => {
    const packet = parseAccBuffers(makePhysicsBuf({ steerAngle: native }), makeGraphicsBuf(), makeStaticBuf())!;
    expect(packet.Steer).toBe(expected);
    expect(packet.nativeInputs).toMatchObject({ steering: native, steeringPositive: "right" });
  });

  test("full and compact parsers agree on known, unknown, and legacy validity", () => {
    const physics = makePhysicsBuf();
    const stat = makeStaticBuf();
    const graphics = makeGraphicsBuf({ session: 1, flag: 2 });
    for (const [raw, expected] of [[0, false], [1, true], [2, null]] as const) {
      graphics.writeInt32LE(raw, GRAPHICS.isValidLap.offset);
      const full = parseAccBuffers(physics, graphics, stat);
      const compact = parseAccLapIndex(physics, graphics, stat, "", "");
      expect(full?.acc?.isValidLap).toBe(expected);
      expect(compact?.acc?.isValidLap).toBe(expected);
      expect(compact?.acc?.sessionType).toBe(full?.acc?.sessionType);
      expect(compact?.acc?.flagStatus).toBe(full?.acc?.flagStatus);
      expect(full?.acc?.sessionType).toBe("qualifying");
      expect(full?.acc?.flagStatus).toBe("yellow");
    }
    const legacy = makeGraphicsBuf().subarray(0, 1320);
    expect(parseAccBuffers(physics, legacy, stat)?.acc?.isValidLap).toBeNull();
    expect(parseAccLapIndex(physics, legacy, stat, "", "")?.acc?.isValidLap).toBeNull();
  });

  test("parses ACC rain forecast fields, preserving zero and omission on legacy captures", () => {
    const physics = makePhysicsBuf();
    const stat = makeStaticBuf();
    const graphics = makeGraphicsBuf();
    graphics.writeInt32LE(0, GRAPHICS.rainIntensityIn10min.offset);
    graphics.writeInt32LE(4, GRAPHICS.rainIntensityIn30min.offset);
    const full = parseAccBuffers(physics, graphics, stat)!;
    expect(full.acc).toMatchObject({ rainIntensityIn10min: 0, rainIntensityIn30min: 4 });

    const legacy = parseAccBuffers(physics, makeGraphicsBuf().subarray(0, 1320), stat)!;
    expect(legacy.acc).not.toHaveProperty("rainIntensityIn10min");
    expect(legacy.acc).not.toHaveProperty("rainIntensityIn30min");

    const partialGraphics = makeGraphicsBuf();
    partialGraphics.writeInt32LE(3, GRAPHICS.rainIntensityIn10min.offset);
    const partial = parseAccBuffers(physics, partialGraphics.subarray(0, GRAPHICS.rainIntensityIn10min.offset + 4), stat)!;
    expect(partial.acc?.rainIntensityIn10min).toBe(3);
    expect(partial.acc).not.toHaveProperty("rainIntensityIn30min");
  });

  test("parseAccBuffers populates ACC extended data", () => {
    const physics = makePhysicsBuf();
    const graphics = makeGraphicsBuf();
    // Write TC/ABS to graphics (integer settings)
    graphics.writeInt32LE(3, GRAPHICS.tcGraphics.offset);
    graphics.writeInt32LE(2, GRAPHICS.absGraphics.offset);

    const packet = parseAccBuffers(physics, graphics, makeStaticBuf());

    expect(packet!.acc).toBeDefined();
    expect(packet!.acc!.tc).toBe(3);
    expect(packet!.acc!.abs).toBe(2);
    expect(packet!.acc!.brakeBias).toBeCloseTo(0.58);
  });

  test("road vibration never impersonates native TC or ABS activity", () => {
    const physics = makePhysicsBuf({ tc: 0, abs: 0, speedKmh: 240, steerAngle: 0 });
    physics.writeFloatLE(0.5, PHYSICS.slipVibrations.offset);
    physics.writeFloatLE(0.5, PHYSICS.absVibrations.offset);
    const graphics = makeGraphicsBuf();
    const staticData = makeStaticBuf();
    const straight = parseAccBuffers(physics, graphics, staticData);
    expect(straight!.acc!.tcIntervention).toBe(0);
    expect(straight!.acc!.absIntervention).toBe(0);

    physics.writeFloatLE(1, PHYSICS.tc.offset);
    physics.writeFloatLE(1, PHYSICS.abs.offset);
    const intervention = parseAccBuffers(physics, graphics, staticData);
    expect(intervention!.acc!.tcIntervention).toBe(1);
    expect(intervention!.acc!.absIntervention).toBe(1);
  });

  test("maps ACC core temperature without relabeling reserved bands", () => {
    const packet = parseAccBuffers(makePhysicsBuf(), makeGraphicsBuf(), makeStaticBuf());

    expect(packet!.TireTempFL).toBeCloseTo(85.0);
    expect(packet!.TireTempFR).toBeCloseTo(86.0);
    expect(packet!.TireTempRL).toBeCloseTo(90.0);
    expect(packet!.TireTempRR).toBeCloseTo(91.0);
    expect(packet!.TireCarcassTempFL).toBeCloseTo(85.0);
  });

  test("parseAccBuffers maps tire pressures correctly", () => {
    const packet = parseAccBuffers(makePhysicsBuf(), makeGraphicsBuf(), makeStaticBuf());

    expect(packet!.TirePressureFrontLeft).toBeCloseTo(27.5);
    expect(packet!.TirePressureFrontRight).toBeCloseTo(27.6);
  });

  test("marks SDK-reserved tire wear as unavailable", () => {
    const physics = makePhysicsBuf();
    physics.writeFloatLE(0.5, PHYSICS.tyreWearFL.offset);
    physics.writeFloatLE(0.6, PHYSICS.tyreWearFR.offset);
    physics.writeFloatLE(0.7, PHYSICS.tyreWearRL.offset);
    physics.writeFloatLE(0.8, PHYSICS.tyreWearRR.offset);

    const packet = parseAccBuffers(physics, makeGraphicsBuf(), makeStaticBuf());

    expect([
      packet!.TireWearFL,
      packet!.TireWearFR,
      packet!.TireWearRL,
      packet!.TireWearRR,
    ]).toEqual([-1, -1, -1, -1]);
  });

  test("parseAccBuffers maps fuel correctly", () => {
    const packet = parseAccBuffers(
      makePhysicsBuf({ fuel: 25.5 }),
      makeGraphicsBuf(),
      makeStaticBuf({ maxFuel: 120 })
    );
    expect(packet!.Fuel).toBeCloseTo(25.5);
    expect(packet!.FuelCapacity).toBeCloseTo(120);
  });

  test("parseAccBuffers maps lap times from ms to seconds", () => {
    const packet = parseAccBuffers(makePhysicsBuf(), makeGraphicsBuf(), makeStaticBuf());

    expect(packet!.CurrentLap).toBeCloseTo(45.0);
    expect(packet!.LastLap).toBeCloseTo(92.345);
    expect(packet!.BestLap).toBeCloseTo(91.234);
  });
});

const ACC_SESSION_BIN = "packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz";

describe("parseRawLapFrames — ACC track coordinates", () => {
  test("keeps native X/Z and converts physics heading to world yaw", async () => {
    const raw = Buffer.from(gunzipSync(readFileSync(ACC_SESSION_BIN)));
    const startOffset = 8 + raw.readUInt32LE(4); // skip meta frame

    const serverGame = getServerGame("acc");
    const rawPackets: ReturnType<typeof serverGame.tryParse>[] = [];
    let off = startOffset;
    const N = 20;
    while (rawPackets.length < N && off + 4 <= raw.length) {
      const frameLen = raw.readUInt32LE(off);
      off += 4;
      if (off + frameLen > raw.length) break;
      const pkt = serverGame.tryParse(raw.subarray(off, off + frameLen), null);
      off += frameLen;
      if (pkt) rawPackets.push(pkt);
    }
    expect(rawPackets.length).toBe(N);

    const normalized = parseRawLapFramesFromBuffer(raw, startOffset, N, "acc", ACC_SESSION_BIN);
    expect(normalized.length).toBe(N);

    for (let i = 0; i < N; i++) {
      const r = rawPackets[i]!;
      const n = normalized[i];
      expect(n.PositionX).toBeCloseTo(r.PositionX, 4);
      expect(n.VelocityX).toBeCloseTo(r.VelocityX, 4);
      expect(n.AccelerationX).toBeCloseTo(r.AccelerationX, 4);
      expect(n.Yaw).toBeCloseTo(-r.Yaw, 4);
      expect(n.PositionY).toBeCloseTo(r.PositionY, 4);
      expect(n.PositionZ).toBeCloseTo(r.PositionZ, 4);
    }
  }, { timeout: 30000 });

  test("ACC recording resolves track/car from the embedded static struct, not a stale packed header", async () => {
    const raw = Buffer.from(gunzipSync(readFileSync(ACC_SESSION_BIN)));
    const startOffset = 8 + raw.readUInt32LE(4);

    const serverGame = getServerGame("acc");
    const off = startOffset;
    const frameLen = raw.readUInt32LE(off);
    const frame = raw.subarray(off + 4, off + 4 + frameLen);
    const packet = serverGame.tryParse(frame, null);

    expect(packet).not.toBeNull();
    // This fixture predates static-data resolution and has carOrdinal=0/
    // trackOrdinal=0 baked into its packed header on every frame (the old
    // "unresolved" sentinel collides with Monza/car#0's real ids — see
    // triplet-pipeline.ts). Its embedded static struct is genuinely
    // "brands_hatch"/"mclaren_720s_gt3_evo" though, so tryParse must
    // re-derive from the static struct rather than trust the header,
    // otherwise every re-import of an old recording mislabels the session.
    expect(getAccTrackName(Number(packet!.trackId))).toBe("Brands Hatch - GP");
    expect(getAccCarName(Number(packet!.carId))).toBe("McLaren 720S GT3 Evo 2023");

    const rawHeader = unpackTriplet(frame);
    expect(rawHeader?.trackOrdinal).toBe(0);
    expect(rawHeader?.carOrdinal).toBe(0);
  });
test("ACC remains without a parser checkpoint codec", () => {
  expect("captureParserCheckpoint" in accServerAdapter).toBe(false);
  expect("restoreParserCheckpoint" in accServerAdapter).toBe(false);
});
});

describe("ACC session time left and total laps", () => {
  test("reads Graphics.sessionTimeLeft and numberOfLaps at documented offsets", () => {
    const graphics = makeGraphicsBuf();
    graphics.writeFloatLE(754321.5, GRAPHICS.sessionTimeLeft.offset);
    graphics.writeInt32LE(27, GRAPHICS.numberOfLaps.offset);
    const stat = makeStaticBuf();
    const physics = makePhysicsBuf();

    const packet = parseAccBuffers(physics, graphics, stat)!;
    expect(packet.acc?.sessionTimeLeftMs).toBeCloseTo(754321.5, 1);
    expect(packet.acc?.totalLaps).toBe(27);

    const indexed = parseAccLapIndex(physics, graphics, stat, "1", "1");
    expect(indexed?.acc?.sessionTimeLeftMs).toBeCloseTo(754321.5, 1);
    expect(indexed?.acc?.totalLaps).toBe(27);
  });

  test("negative, non-finite, or non-positive values are unavailable", () => {
    const graphics = makeGraphicsBuf();
    graphics.writeFloatLE(-1, GRAPHICS.sessionTimeLeft.offset);
    graphics.writeInt32LE(0, GRAPHICS.numberOfLaps.offset);
    const packet = parseAccBuffers(makePhysicsBuf(), graphics, makeStaticBuf())!;
    expect(packet.acc?.sessionTimeLeftMs).toBeNull();
    expect(packet.acc?.totalLaps).toBeNull();

    graphics.writeFloatLE(Number.NaN, GRAPHICS.sessionTimeLeft.offset);
    graphics.writeInt32LE(-5, GRAPHICS.numberOfLaps.offset);
    const bad = parseAccBuffers(makePhysicsBuf(), graphics, makeStaticBuf())!;
    expect(bad.acc?.sessionTimeLeftMs).toBeNull();
    expect(bad.acc?.totalLaps).toBeNull();
  });
});
