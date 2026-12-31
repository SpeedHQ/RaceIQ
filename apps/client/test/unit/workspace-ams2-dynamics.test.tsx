import { fireEvent, render, screen, within } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { AnalyseDynamicsPanel } from "../../src/components/analyse/AnalyseDynamicsPanel";

initGameAdapters();

const DISCLOSURE = "Estimated geometry uses road-going Volkswagen Polo proxy dimensions.";
const values = {
  "motion.speed": 40, "motion.acceleration-x": 6, "motion.acceleration-z": 0, "motion.angular-velocity-y": 0.1, "motion.yaw-rate": 0.1,
  "inputs.steer": 20, "inputs.accel": 200, "inputs.brake": 0, "tires.wheel-rotation-speed": [125, 125, 124, 124], "tires.tire-radius": [0.32, 0.32, 0.32, 0.32],
};
const frame = { values, states: Object.fromEntries(Object.keys(values).map((id) => [id, "ok"])), freshness: {}, source: "live" } as unknown as SemanticAnalysisFrame;
const units = { speed: (value: number) => value, speedLabel: "km/h", temp: (value: number) => value, tempLabel: "°C", temperatureUnit: "C" } as never;
const cells = (name: RegExp) => within(screen.getByRole("row", { name })).getAllByRole("cell").slice(1).map((cell) => cell.textContent!.trim());

test("AMS2 dynamics show estimated slip, traction and grip for every wheel and say what is estimated", () => {
  render(<AnalyseDynamicsPanel frame={frame} gameId="ams2" units={units} estimatedSlipAngles={[0.03, 0.03, 0.02, 0.02]} angleDisclosure={DISCLOSURE} />);
  expect(document.body.textContent).toMatch(/Neutral|Understeer|Oversteer/);
  for (const state of cells(/Traction/)) expect(state).toMatch(/^(GRIP|SLIP|SLIDE|SPIN|LOCK|IDLE)$/);
  for (const [row, format] of [[/Grip Ask/, /^\d+%$/], [/Ratio/, /^-?\d+%$/], [/Angle/, /^-?\d+\.\d°$/]] as const) {
    expect(cells(row)).toHaveLength(4);
    for (const text of cells(row)) expect(text).toMatch(format);
  }
  const notesOf = (label: RegExp) => {
    fireEvent.click(screen.getByRole("button", { name: label }));
    return screen.getAllByRole("tooltip").map((note) => note.textContent).join("\n");
  };
  expect(notesOf(/^Ratio/)).toContain("two slowest wheels");
  expect(notesOf(/^Angle/)).toContain(DISCLOSURE);
});
