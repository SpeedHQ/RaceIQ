import { describe, expect, test } from "bun:test";
import { runSelectedInsightScan } from "@raceiq/analysis-core/racing/analysis/laps/insights/accumulator";
import { createTireScan, detectRapidPressureLoss } from "@raceiq/analysis-core/racing/analysis/laps/insights/tires";
import { INSIGHT_ORDER, insightAt } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

function drive(seconds: number, values: (time: number) => Partial<TelemetryPacket>): TelemetryPacket[] {
  return Array.from({ length: seconds * 60 }, (_, index) => ({
    TimestampMS: index * 1000 / 60,
    IsRaceOn: 1,
    Speed: 40,
    TirePressureFrontLeft: 30,
    TirePressureFrontRight: 30,
    TirePressureRearLeft: 30,
    TirePressureRearRight: 30,
    ...values(index / 60),
  } as TelemetryPacket));
}

function wearImbalance(wear: [number, number, number, number]) {
  const [TireWearFL, TireWearFR, TireWearRL, TireWearRR] = wear;
  const telemetry = drive(1, (time) => time > 0.9 ? { TireWearFL, TireWearFR, TireWearRL, TireWearRR } : {});
  return insightAt(runSelectedInsightScan(telemetry, createTireScan(telemetry, "celsius", {
    primaryTemperature: false, primaryTemperatureUnit: "celsius", surfaceProfile: false, pressureAnalysis: false,
  })), INSIGHT_ORDER.wearImbalance);
}

describe("tire wear imbalance", () => {
  test("compares the most and least worn tires at the end of the lap", () => {
    expect(wearImbalance([0.1, 0.2, 0.05, 0.4])).toMatchObject({
      severity: "critical", detail: "RR most worn, RL least (35% spread)", frameIndices: [59], occurrencePackets: [],
    });
    expect(wearImbalance([0.3, 0.2, 0.1, 0.2])).toMatchObject({ severity: "warning", detail: "FL most worn, RL least (20% spread)" });
  });

  test("small spreads and unknown wear stay quiet", () => {
    expect(wearImbalance([0.1, 0.2, 0.1, 0.1])).toBeNull();
    expect(wearImbalance([-1, 0.2, 0.1, 0.9])).toBeNull();
  });
});

test("a second pressure loss after a reset joins the first finding for that tire", () => {
  const telemetry = drive(24, (time) => {
    if (time === 12) return { TirePressureFrontLeft: 0 };
    return { TirePressureFrontLeft: (time >= 5 && time < 12) || time >= 17 ? 26 : 30 };
  });
  const losses = detectRapidPressureLoss(telemetry);
  expect(losses.map(({ id }) => id)).toEqual(["tire-rapid-pressure-loss-FL"]);
  const [first, second, ...rest] = losses[0].frameIndices.map((index) => telemetry[index].TimestampMS / 1000);
  expect(rest).toEqual([]);
  expect(first).toBeGreaterThan(4.5);
  expect(first).toBeLessThan(8);
  expect(second).toBeGreaterThan(16.5);
  expect(second).toBeLessThan(20);
  expect(losses[0].occurrencePackets).toEqual(losses[0].frameIndices);
});
