import { describe, expect, test } from "bun:test";
import { compileSource, readSource } from "@raceiq/telemetry-core/telemetry/resolver/value";

const read = (frame: Record<string, unknown>, source: string) => readSource(frame, compileSource(source));

describe("compiled source paths", () => {
  test("TelemetryPacket sources read the packet only", () => {
    expect(read({ packet: { f1: { speed: 3 } } }, "TelemetryPacket.f1.speed")).toBe(3);
    expect(read({ f1: { speed: 4 } }, "TelemetryPacket.f1.speed")).toBe(4);
    expect(read({ packet: {}, nativeValues: { speed: 5, f1: { speed: 5 } } }, "TelemetryPacket.f1.speed")).toBeUndefined();
  });

  test("packet value wins, then flat native key, then nested native path", () => {
    const nativeValues = { "car.speed": 2, car: { speed: 3 } };
    expect(read({ packet: { sim: { car: { speed: 1 } } }, nativeValues }, "sim.car.speed")).toBe(1);
    expect(read({ packet: { sim: { car: { speed: null } } }, nativeValues }, "sim.car.speed")).toBeNull();
    expect(read({ packet: {}, nativeValues }, "sim.car.speed")).toBe(2);
    expect(read({ packet: {}, nativeValues: { car: { speed: 3 } } }, "sim.car.speed")).toBe(3);
    expect(read({ packet: {}, nativeValues: { "car.speed": undefined, car: { speed: 3 } } }, "sim.car.speed")).toBeUndefined();
  });

  test("collections map each entry, including nested collections and missing leaves", () => {
    const cars = [{ tyres: [{ psi: 1 }, {}] }, null, { tyres: 4 }];
    expect(read({ packet: { sim: { cars } } }, "sim.cars[].tyres[].psi")).toEqual([[1, undefined], undefined, undefined]);
    expect(read({ packet: {}, nativeValues: { cars: [{ id: 7 }] } }, "sim.cars[].id")).toEqual([7]);
    expect(read({ packet: { sim: { cars: [5, 6] } } }, "sim.cars[]")).toEqual([5, 6]);
    expect(read({ packet: { sim: { cars: { id: 7 } } } }, "sim.cars[].id")).toBeUndefined();
  });
});
