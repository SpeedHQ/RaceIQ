import { describe, expect, test } from "bun:test";
import { canonicalValue, compileSource, INVALID_VALUE, readSource } from "@raceiq/telemetry-core/telemetry/resolver/value";
import type { TelemetryVariableDefinition } from "@raceiq/shared/telemetry/catalog/contracts";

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

describe("canonical values", () => {
  const variable = (fields: Partial<TelemetryVariableDefinition>) =>
    ({ id: "test.value", shape: "scalar", valueType: "number", cardinality: { kind: "scalar" }, ...fields }) as TelemetryVariableDefinition;
  const pair = { shape: "vector", cardinality: { kind: "fixed", count: 2 }, ordering: ["x", "y"] } as const;

  test("collections convert booleans and enums in place", () => {
    const flags = [2, false];
    expect(canonicalValue(variable({ ...pair, valueType: "boolean" }), flags)).toBe(flags);
    expect(flags as unknown[]).toEqual([true, false]);
    expect(canonicalValue(variable({ ...pair, valueType: "enum", enumDomain: ["1", "wet"] }), [1, "wet"])).toEqual(["1", "wet"]);
  });

  test("collections reject a bad entry, length or shape", () => {
    expect(canonicalValue(variable(pair), [1, 2])).toEqual([1, 2]);
    for (const input of [[1, NaN], [1, "2"], [1], [1, 2, 3], 1, null]) expect(canonicalValue(variable(pair), input)).toBe(INVALID_VALUE);
    expect(canonicalValue(variable({ ...pair, cardinality: { kind: "variable", min: 0 } }), [1, 2, 3])).toBe(INVALID_VALUE);
    expect(canonicalValue(variable({ ...pair, valueType: "enum", enumDomain: ["dry"] }), ["dry", "wet"])).toBe(INVALID_VALUE);
  });

  test("scalars accept only their own type", () => {
    expect(canonicalValue(variable({}), 0)).toBe(0);
    expect(canonicalValue(variable({ valueType: "boolean" }), 0)).toBe(false);
    expect(canonicalValue(variable({ valueType: "string" }), "")).toBe("");
    expect(canonicalValue(variable({ valueType: "enum" }), 3)).toBe("3");
    expect(canonicalValue(variable({}), Infinity)).toBe(INVALID_VALUE);
    expect(canonicalValue(variable({}), [1])).toBe(INVALID_VALUE);
    expect(canonicalValue(variable({ valueType: "string" }), 1)).toBe(INVALID_VALUE);
    expect(canonicalValue(variable({ valueType: "boolean" }), NaN)).toBe(INVALID_VALUE);
  });
});
