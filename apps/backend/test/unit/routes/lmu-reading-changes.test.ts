import { expect, test } from "bun:test";
import type { LmuSupplementalObservation } from "@raceiq/shared/telemetry/lmu-supplemental";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { lmuReadingChanges } from "../../../src/routes/laps/lmu-reading-changes";

function reading(semanticId: string, value: unknown, polledAt: number, vehicleId = 7): LmuSupplementalObservation {
  const time = { domain: "wall-clock", milliseconds: polledAt } as const;
  return {
    semanticId, endpoint: "/rest", method: "GET", sessionKey: "session:1", vehicleId, applicability: "player-vehicle", acquiredAt: time, responseVersion: null,
    observation: {
      semanticId, value, unit: null, mappingStatus: "direct", state: "available", confidence: 1, freshness: "fresh",
      confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 }, schemaVersion: "1", limitations: [],
      provenance: {
        simulator: "lmu", parserId: "lmu", parserVersion: "1", resolverVersion: "1", catalogVersion: "1", catalogHash: "x", observedAt: time,
        sourceObservation: { timestamp: { domain: "monotonic", nanoseconds: BigInt(polledAt) }, updateSequence: BigInt(polledAt) },
      },
    },
  } as unknown as LmuSupplementalObservation;
}
const packet = (...supplemental: LmuSupplementalObservation[]) => ({ lmuContext: { supplemental } }) as unknown as TelemetryPacket;
const summary = (packets: TelemetryPacket[]) => lmuReadingChanges(packets).map(({ packetIndex, semanticId, reading: entry }) => [packetIndex, semanticId, entry && entry.observation.value]);

test("a reading appears once until its value changes, however often LMU is polled", () => {
  expect(summary([
    packet(reading("brakes", [1, 1], 1), reading("aero", 0, 1)),
    packet(reading("brakes", [1, 1], 2), reading("aero", 0, 2)),
    packet(reading("brakes", [0.9, 1], 3), reading("aero", 0, 3)),
  ])).toEqual([[0, "brakes", [1, 1]], [0, "aero", 0], [2, "brakes", [0.9, 1]]]);
});

test("a reading that stops and returns is marked at both moments", () => {
  expect(summary([packet(reading("aero", 0, 1)), packet(), packet(), packet(reading("aero", 0, 4))])).toEqual([[0, "aero", 0], [1, "aero", null], [3, "aero", 0]]);
});

test("the same value for another car is a change", () => {
  expect(summary([packet(reading("aero", 0, 1)), packet(reading("aero", 0, 2, 8))])).toHaveLength(2);
});

test("changes serialize to JSON and packets without LMU context give none", () => {
  expect(() => JSON.stringify(lmuReadingChanges([packet(reading("aero", 0, 1))]))).not.toThrow();
  expect(lmuReadingChanges([{} as TelemetryPacket])).toEqual([]);
});
