import { describe, expect, test } from "bun:test";
import { registerGame } from "@raceiq/shared/games/registry";
import { acEvoAdapter } from "@raceiq/game-ac-evo-metadata/index";
import { processLap, restoreFrameIndices } from "@raceiq/analysis-core/racing/analysis/laps/insights/process";
import { runInsightScanWithCoverage } from "@raceiq/analysis-core/racing/analysis/laps/insights/scan";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

registerGame(acEvoAdapter);

function samples(hz: number, seconds: number, values: (time: number) => Partial<TelemetryPacket>): TelemetryPacket[] {
  return Array.from({ length: Math.round(hz * seconds) }, (_, index) => ({
    TimestampMS: index * 1000 / hz,
    Speed: 30,
    Accel: 0,
    Brake: 0,
    Steer: 80,
    AccelerationX: 0,
    AngularVelocityY: 0,
    EngineMaxRpm: 8000,
    CurrentEngineRpm: 5000,
    Gear: 4,
    TireSlipAngleFL: 0,
    TireSlipAngleFR: 0,
    TireSlipAngleRL: 0,
    TireSlipAngleRR: 0,
    NormSuspensionTravelFL: 0.1,
    NormSuspensionTravelFR: 0.1,
    NormSuspensionTravelRL: 0.1,
    NormSuspensionTravelRR: 0.1,
    SuspensionTravelMFL: 0.005,
    SuspensionTravelMFR: 0.005,
    SuspensionTravelMRL: 0.005,
    SuspensionTravelMRR: 0.005,
    WheelOnRumbleStripFL: 0,
    WheelOnRumbleStripFR: 0,
    WheelOnRumbleStripRL: 0,
    WheelOnRumbleStripRR: 0,
    ...values(index / hz),
  } as TelemetryPacket));
}

describe("AC Evo advanced insight elapsed-time contracts", () => {
  test("repeated simulator ticks retain sustained balance evidence and replay indices", () => {
    const telemetry = samples(60, 3, (time) => ({
      CurrentLap: Math.floor(time * 40) / 40,
      TireSlipAngleFL: time < 1 ? 0.3 : 0,
      TireSlipAngleFR: time < 1 ? 0.3 : 0,
      TireSlipAngleRL: time >= 1 && time < 2 ? 0.3 : 0,
      TireSlipAngleRR: time >= 1 && time < 2 ? 0.3 : 0,
    }));
    const processed = processLap(telemetry, "ac-evo");
    const result = runInsightScanWithCoverage(processed.packets, "ac-evo");
    restoreFrameIndices(result.insights, processed.sourceIndices);
    for (const id of ["driving-understeer-scrub", "driving-oversteer-slide"]) {
      const insight = result.insights.find((item) => item.id === id);
      expect(insight?.frameIndices.length).toBeGreaterThan(0);
      expect(result.detectorCoverage.find((item) => item.id === id)?.status).toBe("finding");
      for (const index of insight!.frameIndices) {
        expect(telemetry[index].CurrentLap).not.toBe(telemetry[index + 1]?.CurrentLap);
      }
    }
  });
});
