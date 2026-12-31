import { expect, test } from "bun:test";
import { DEFAULT_TOGGLES } from "@raceiq/scene-3d/wireframe-data"
import { buildDemoFixture, cutDemoLap } from "@raceiq/tooling-data/telemetry/generate-demo-fixture";
import { buildLoadTrail } from "@raceiq/scene-3d/wireframe/CarScene"
import { canonicalModelYawAlignment } from "@raceiq/scene-3d/wireframe/CarBody"
import type { CarModelEnrichment } from "@raceiq/scene-3d/model-types";
import { DEMO_CAR, F1_CAR } from "@raceiq/client-platform/models/car-models";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
function frame(index: number): SemanticAnalysisFrame {
  return {
    values: {
      "motion.position-x": index,
      "motion.position-z": 0,
      "motion.yaw": 0,
      "timing.current-lap": 1,
      "suspension.norm-suspension-travel": [0.5, 0.5, 0.5, 0.5],
    },
    states: {},
    freshness: {},
  };
}

const invalidConsumerOrientation: CarModelEnrichment = {
  ...DEMO_CAR,
  // @ts-expect-error Vehicle yaw belongs to renderer-owned model alignment, not consumer configuration.
  glbRotationY: Math.PI,
};
void invalidConsumerOrientation;

test("bounds welcome load trail work for long telemetry recordings", () => {
  const telemetry = Array.from({ length: 14_000 }, (_, index) => frame(index));
  const trail = buildLoadTrail(telemetry, telemetry.length - 1, { min: 0, max: 100 }, 1, 1, 1);

  expect(trail.length).toBeLessThanOrEqual(64);
});

test("enables input lines in default wireframe view", () => {
  expect(DEFAULT_TOGGLES.inputs).toBe(true);
});

test("does not expose consumer model yaw overrides", () => {
  expect("glbRotationY" in DEMO_CAR).toBe(false);
  expect("glbRotationY" in F1_CAR).toBe(false);
});

test("owns bundled model alignment outside consumer configuration", () => {
  expect(canonicalModelYawAlignment(DEMO_CAR.modelPath)).toBe(0);
  expect(canonicalModelYawAlignment(F1_CAR.modelPath)).toBe(Math.PI / 2);
});

test("generates canonical pedal and tire channels for demo packets", () => {
  const packet = {
    Accel: 200,
    Brake: 64,
    Speed: 50,
    WheelRotationSpeedFL: 170,
    WheelRotationSpeedFR: 151.5151515,
    WheelRotationSpeedRL: 151.5151515,
    WheelRotationSpeedRR: 151.5151515,
    NormSuspensionTravelFL: 0.25,
    NormSuspensionTravelFR: 0.3,
    NormSuspensionTravelRL: 0.35,
    NormSuspensionTravelRR: 0.4,
    TireSlipRatioFL: 0.4,
    TireSlipRatioFR: 0.3,
    TireSlipRatioRL: 0.2,
    TireSlipRatioRR: 0.1,
    TireSlipAngleFL: 0.2,
    TireSlipAngleFR: 0.1,
    TireSlipAngleRL: 0.05,
    TireSlipAngleRR: 0.02,
    TireTempFL: 180,
    TireTempFR: 181,
    TireTempRL: 182,
    TireTempRR: 183,
  } as TelemetryPacket;
  const values = buildDemoFixture([packet])[0].values;

  expect(values["inputs.accel"]).toBe(200);
  expect(values["inputs.brake"]).toBe(64);
  expect(values["suspension.norm-suspension-travel"]).toEqual([0.25, 0.3, 0.35, 0.4]);
  expect(values["tires.tire-slip-ratio"]).toEqual([expect.closeTo(0.109, 2), 0, 0, 0]);
  expect(values["tires.normalized-tire-slip-angle"]).toEqual([0.2, 0.1, 0.05, 0.02]);
  expect(values["tire.temperature.surface.representative"]).toEqual([180, 181, 182, 183].map((fahrenheit) => expect.closeTo((fahrenheit - 32) * 5 / 9, 6)));
});

test("cuts the demo lap to one full turn of the car at 60 frames a second", () => {
  const seconds = 40, turnSeconds = 20, recordedHz = 100;
  const recorded = Array.from({ length: seconds * recordedHz }, (_, index) => {
    const time = index / recordedHz, heading = (time / turnSeconds) * 2 * Math.PI;
    return { values: { "timing.current-lap": time, "motion.position-x": time * 30, "motion.yaw": Math.atan2(Math.sin(heading), Math.cos(heading)) }, states: {}, freshness: {} };
  });
  const { hz, frames } = cutDemoLap(recorded);
  const read = (index: number, id: string) => frames.at(index)!.values[id] as number;

  expect(hz).toBe(60);
  expect(Math.abs(frames.length - turnSeconds * hz)).toBeLessThanOrEqual(2);
  expect(read(0, "timing.current-lap")).toBeCloseTo(6.5, 3);
  expect(read(1, "motion.position-x") - read(0, "motion.position-x")).toBeCloseTo(30 / hz, 3);
  expect(Math.cos(read(-1, "motion.yaw") - read(0, "motion.yaw"))).toBeCloseTo(1, 3);
});
