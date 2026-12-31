import { expect, test } from "bun:test";
import { measureBatteryUse } from "@raceiq/assistant/mastra/tools/f1-battery-use";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

const frame = (CurrentLap: number, store: number | undefined, mode: number) =>
  ({ CurrentLap, f1: { ersStoreEnergy: store, ersDeployMode: mode } }) as unknown as TelemetryPacket;

const lap = [
  frame(0, 2_000_000, 2),
  frame(1, 1_800_000, 3),
  frame(3, 1_300_000, 3),
  frame(4, 1_400_000, 0),
];

test("measures battery use and time in each mode", () => {
  expect(measureBatteryUse(lap, () => true)).toEqual({
    available: true, seconds: 4, storeStartMJ: 2, storeEndMJ: 1.4, netUsedMJ: 0.6,
    secondsByMode: { hotlap: 1, overtake: 3 },
  });
});

test("does not count what happened between two separate parts of a lap", () => {
  const use = measureBatteryUse(lap, (index) => index !== 1 && index !== 2);
  expect(use).toMatchObject({ available: true, seconds: 0, netUsedMJ: 0 });
});

test("says when a lap has no battery data", () => {
  expect(measureBatteryUse([frame(0, undefined, 2)], () => true).available).toBe(false);
  expect(measureBatteryUse(lap, () => false).available).toBe(false);
});
