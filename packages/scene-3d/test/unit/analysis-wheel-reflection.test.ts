import { ams2Adapter } from "@raceiq/game-ams2-metadata/index";
import { accAdapter } from "@raceiq/game-acc-metadata/index";
import { forzaAdapter } from "@raceiq/game-fm-2023-metadata/index";
import { iracingAdapter } from "@raceiq/game-iracing-metadata/index";
import { lmuAdapter } from "@raceiq/game-lmu-metadata/index";
import { KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import { steeringAngleRadians } from "../../src/wireframe-utils";
import { expect, test } from "bun:test";
import { Group } from "three";
import { acEvoAdapter } from "@raceiq/game-ac-evo-metadata/index";
import { f1Adapter } from "@raceiq/game-f1-2025-metadata/index";
import { registerGame } from "@raceiq/shared/games/registry";
import { createAnalysisWheels, updateAnalysisWheels, type AnalysisWheelConfig } from "../../src/wireframe/AnalysisWheels";
import { disposeWheelResource } from "../../src/wireframe/Wheel";

test.each([-127, 0, 127])("F1 steering input %i turns only the front wheels without swapping corners", (steer) => {
  registerGame(f1Adapter);
  const carModel = { tireRadius: 0.34, halfWheelbase: 1, halfFrontTrack: 0.75, halfRearTrack: 0.75 } as AnalysisWheelConfig["carModel"];
  const wheels = createAnalysisWheels(new Group(), carModel);
  const speeds = [10, 20, 30, 40];
  const frame = { values: { "inputs.steer": steer, "tires.wheel-rotation-speed": speeds }, states: {}, freshness: {} };
  try {
    updateAnalysisWheels(wheels, frame, { gameId: "f1-2025", carModel, temperatureSemanticId: "tire.temperature.core", temperatureThresholds: { cold: 60, warm: 90, hot: 110 } }, 0.1, 1, true);
    for (const wheel of wheels) {
      const corner = (wheel.root.position.x > 0 ? 0 : 2) + (wheel.root.position.z < 0 ? 0 : 1);
      expect(wheel.spin.rotation.z).toBeCloseTo(-speeds[corner]! * 0.1);
      // Car-local +X is forward and +Z is driver's right.
      const heading = wheel.root.position.clone().set(1, 0, 0).applyQuaternion(wheel.pivot.quaternion);
      expect(Math.sign(Math.abs(heading.z))).toBe(corner < 2 ? Math.abs(Math.sign(steer)) : 0);
    }
  } finally { wheels.forEach(disposeWheelResource); }
});

test.each([[-127, -1], [0, 0], [127, 1]])("AC EVO steering input %i turns the front wheels toward side %i", (steer, side) => {
  registerGame(acEvoAdapter);
  const carModel = { tireRadius: 0.34, halfWheelbase: 1, halfFrontTrack: 0.75, halfRearTrack: 0.75 } as AnalysisWheelConfig["carModel"];
  const wheels = createAnalysisWheels(new Group(), carModel);
  const frame = { values: { "inputs.steer": steer }, states: {}, freshness: {} };
  try {
    updateAnalysisWheels(wheels, frame, { gameId: "ac-evo", carModel, temperatureSemanticId: "tire.temperature.core", temperatureThresholds: { cold: 60, warm: 90, hot: 110 } }, 0, 1, false);
    for (const wheel of wheels) {
      // Positive lateral heading points to the driver's right.
      const heading = wheel.root.position.clone().set(1, 0, 0).applyQuaternion(wheel.pivot.quaternion);
      expect(Math.sign(heading.z)).toBe(wheel.root.position.x > 0 ? side : 0);
    }
  } finally { wheels.forEach(disposeWheelResource); }
});

// GT7 uses the same steering center and range as F1. Avoid a new workspace dependency for this renderer test.
const gt7Adapter = { ...f1Adapter, id: "gt7" as const, steeringCenter: 0, steeringRange: 127 };
const raceroomAdapter = { ...f1Adapter, id: "raceroom" as const, steeringCenter: 0, steeringRange: 254 };
const replayAdapters = [ams2Adapter, accAdapter, acEvoAdapter, forzaAdapter, f1Adapter, iracingAdapter, lmuAdapter, gt7Adapter, raceroomAdapter];

test("replay steering coverage includes every supported simulator", () => {
  expect(replayAdapters.map(adapter => adapter.id).sort()).toEqual([...KNOWN_GAME_IDS].sort());
});

for (const adapter of replayAdapters) {
  registerGame(adapter);
  for (const steer of [-40, 0, 40]) {
    for (const mirroredWorld of [false, true]) {
      test(`${adapter.id} replay steer ${steer}, mirrored ${mirroredWorld} preserves the expected pivot`, () => {
        const carModel = { tireRadius: 0.34, halfWheelbase: 1, halfFrontTrack: 0.75, halfRearTrack: 0.75 } as AnalysisWheelConfig["carModel"];
        const wheels = createAnalysisWheels(new Group(), carModel);
        const frame = { values: { "inputs.steer": steer }, states: {}, freshness: {} };
        const config = { gameId: adapter.id, carModel, temperatureSemanticId: "tire.temperature.core", temperatureThresholds: { cold: 60, warm: 90, hot: 110 }, mirroredWorld } satisfies AnalysisWheelConfig;
        const angle = steeringAngleRadians(steer, adapter);
        const expected = mirroredWorld ? angle : -angle;
        try {
          updateAnalysisWheels(wheels, frame, config, 0, 1, false);
          for (const [index, wheel] of wheels.entries()) {
            expect(wheel.pivot.rotation.y).toBeCloseTo(index < 2 ? expected : 0);
            // Local +X is forward and +Z is the driver's right.
            const heading = wheel.root.position.clone().set(1, 0, 0).applyQuaternion(wheel.pivot.quaternion);
            const side = index < 2 ? Math.sign(steer) * (mirroredWorld ? -1 : 1) : 0;
            expect(Math.sign(heading.z) || 0).toBe(side || 0);
          }
        } finally { wheels.forEach(disposeWheelResource); }
      });
    }
  }
}
