import { expect, test } from "bun:test";
import { Group } from "three";
import { acEvoAdapter } from "@raceiq/game-ac-evo-metadata/index";
import { f1Adapter } from "@raceiq/game-f1-2025-metadata/index";
import { registerGame } from "@raceiq/shared/games/registry";
import { createAnalysisWheels, updateAnalysisWheels, type AnalysisWheelConfig } from "../src/wireframe/AnalysisWheels";
import { disposeWheelResource } from "../src/wireframe/Wheel";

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
