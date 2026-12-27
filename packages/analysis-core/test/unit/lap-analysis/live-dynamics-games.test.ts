import { describe, expect, test } from "bun:test";
import { suspensionCompressionBias } from "@raceiq/analysis-core/racing/analysis/laps/physics/vehicle";
import { frameDynamics, summariseCornerDynamics } from "@raceiq/analysis-core/racing/analysis/live-dynamics";
import { resolveBalance, resolveGripDemand, resolveWheelMetric, resolveWheelStates } from "@raceiq/analysis-core/racing/analysis/metric-values";
import { acEvoAdapter } from "@raceiq/game-ac-evo-metadata/index";
import { accAdapter } from "@raceiq/game-acc-metadata/index";
import { ams2Adapter } from "@raceiq/game-ams2-metadata/index";
import { f1Adapter } from "@raceiq/game-f1-2025-metadata/index";
import { forzaAdapter } from "@raceiq/game-fm-2023-metadata/index";
import { gt7Adapter } from "@raceiq/game-gt7-metadata/index";
import { iracingAdapter } from "@raceiq/game-iracing-metadata/index";
import { lmuAdapter } from "@raceiq/game-lmu-metadata/index";
import { registerGame } from "@raceiq/shared/games/registry";
import type { AnalysisTelemetryMetric } from "@raceiq/shared/games/types";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { readTestFrame, testLap, testPacket, type TestFrame } from "../../support/live-dynamics";

const adapters = [acEvoAdapter, accAdapter, ams2Adapter, f1Adapter, forzaAdapter, gt7Adapter, iracingAdapter, lmuAdapter];
for (const adapter of adapters) registerGame(adapter);

const NO_WHEELS = [null, null, null, null];
const SEGMENTS: NamedSegment[] = [{ type: "corner", name: "Rivage", startFrac: 0.2, endFrac: 0.4 }];
const slide: Omit<TestFrame, "fraction" | "count"> = { lateralG: 1.4, extraYaw: 0.2, slipAngles: [0.05, 0.06, 0.15, 0.14], rotation: [89, 90, 120, 100] };

const panelOnlyTraction: AnalysisTelemetryMetric = {
  source: "derived", confidence: "exact",
  binding: { kind: "derived", derivation: "traction-v1", requires: ["motion.speed", "inputs.steer", "tires.wheel-rotation-speed"] },
};
const panelOnlyBalance: AnalysisTelemetryMetric = {
  source: "derived", confidence: "high",
  binding: { kind: "derived", derivation: "physical-balance-v1", requires: ["motion.speed", "motion.acceleration-x"] },
};

describe("frameDynamics matches the data panel", () => {
  for (const adapter of adapters) {
    test(adapter.id, () => {
      const frame = readTestFrame(testPacket(slide), adapter.id === "ams2" ? ["tires.tire-slip-angle"] : []);
      const model = resolveAnalysisTelemetry(adapter);
      const ams2 = adapter.id === "ams2";
      const wheels = (metric: AnalysisTelemetryMetric) =>
        metric.source !== "unavailable" && metric.binding?.kind === "value" ? resolveWheelMetric(frame, metric.binding) : NO_WHEELS;
      const states = resolveWheelStates(frame, ams2 ? panelOnlyTraction : model.traction);
      const actual = frameDynamics(frame, adapter.id);

      expect(actual.balance).toEqual(resolveBalance(frame, ams2 ? panelOnlyBalance : model.balance));
      expect(actual.wheelStates).toEqual(states);
      expect([...actual.gripUse]).toEqual([...resolveGripDemand(frame, model.gripDemand)]);
      expect([...actual.slipRatio]).toEqual(ams2 || model.slipRatio.source !== "unavailable" ? states.map((state) => state?.slipRatio ?? null) : NO_WHEELS);
      expect([...actual.slipAngle]).toEqual([...wheels(model.slipAngle)]);
      expect([...actual.lateralSlip]).toEqual([...wheels(model.lateralSlip)]);
      expect(actual.suspensionBias).toEqual(model.suspensionCompressionBias.source === "unavailable" ? null : suspensionCompressionBias([0.6, 0.5, 0.4, 0.3]));
      if (model.gForce.source === "unavailable") expect(actual.lateralG).toBeNull();
      else {
        expect(actual.lateralG).toBeCloseTo(1.4, 9);
        expect(actual.longitudinalG).toBeCloseTo(-0.5, 9);
      }
    });
  }
});

describe("game-specific corner summaries", () => {
  const frames: TestFrame[] = [{ ...slide, fraction: 0.3, count: 20 }, { fraction: 0.5, count: 5 }];

  test("AMS2 reports yaw-only balance and no slip angle", () => {
    const result = summariseCornerDynamics({
      gameId: "ams2", segments: SEGMENTS, laps: [testLap(1, frames)],
      readFrame: (packet) => readTestFrame(packet, ["tires.tire-slip-angle"]),
    });
    if (result.status !== "ok") throw new Error("Expected AMS2 dynamics");
    expect(result.data.corners[0]).toMatchObject({ oversteerShare: 1, wheelspins: 1, metrics: { slipAngle: null, gripUse: null } });
    expect(result.limitations.some((text) => text.includes("yaw rate only"))).toBe(true);
  });

  test("GT7 is unavailable", () => {
    expect(summariseCornerDynamics({ gameId: "gt7", segments: SEGMENTS, laps: [testLap(1, frames)], readFrame: (packet) => readTestFrame(packet) }).status)
      .toBe("unavailable");
  });

  test("iRacing off-track moments become events", () => {
    const surface = (playerTrackSurface: number): Partial<TelemetryPacket> => ({ iracing: { playerTrackSurface } as TelemetryPacket["iracing"] });
    const result = summariseCornerDynamics({
      gameId: "iracing", segments: SEGMENTS, readFrame: (packet) => readTestFrame(packet),
      laps: [testLap(2, [
        { fraction: 0.3, count: 10, packet: () => surface(3) },
        { fraction: 0.35, count: 10, packet: () => surface(0) },
        { fraction: 0.5, count: 5, packet: () => surface(3) },
      ])],
    });
    if (result.status !== "ok") throw new Error("Expected iRacing dynamics");
    expect(result.data).toEqual({ corners: [], events: [{ lap: 2, section: "Rivage", kind: "off-track" }] });
  });
});
