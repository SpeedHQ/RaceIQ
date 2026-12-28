import { registerGame } from "@raceiq/shared/games/registry";
import { accServerAdapter } from "../../src/index";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { describe, test, expect } from "bun:test";
import { parseAccBuffers } from "../../src/parser";
import { parseAccLapIndex } from "../../src/lap-index";
import { PHYSICS, GRAPHICS } from "@raceiq/capture-formats/acc/structs";
import { makePhysicsBuf, makeGraphicsBuf, makeStaticBuf } from "../support/acc-buffers";

registerGame(accServerAdapter);
registerServerGame(accServerAdapter);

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
