import { expect, test } from "bun:test";
import { AcEvoGapDeriver, type AcEvoGapReading } from "../src/ac-evo-gap-source";

const PLAYER = { x: -500, z: 200 };
const FAST_MPS = 40;
const SLIDE_STEP_M = 2.9;

function scenario(enabled: boolean, slideSteps: number): AcEvoGapReading {
  const deriver = new AcEvoGapDeriver();
  deriver.setStationaryCallouts(enabled);
  let timeMs = 0;
  let reading: AcEvoGapReading = deriver.update(frame(0, 0, timeMs));
  const advance = (x: number, z: number, dtMs: number): void => {
    timeMs += dtMs;
    reading = deriver.update(frame(x, z, timeMs));
  };
  for (let step = 1; step <= 100; step += 1) advance(FAST_MPS * step * 0.1, 0, 100);
  const x = FAST_MPS * 10;
  let z = 0;
  for (let step = 1; step <= slideSteps; step += 1) {
    z = SLIDE_STEP_M * step;
    advance(x, z, 100);
  }
  for (let step = 0; step < 40; step += 1) advance(x, z, 50);
  return reading;
}

function frame(x: number, z: number, timeMs: number) {
  return { playerRow: 0, carIndexes: null, xs: [PLAYER.x, x], zs: [PLAYER.z, z], skip: () => false, timeMs, playerLapFraction: null };
}

test("a car stopping on track is an incident while the player is stationary", () => {
  expect(scenario(true, 0).incidents).toHaveLength(1);
});

test("with stationary callouts off nothing is tracked until the player has moved", () => {
  const reading = scenario(false, 0);
  expect(reading.incidents).toEqual([]);
  expect(reading.ahead).toEqual([]);
});

test("a car sliding off and stopping in the run-off is an incident", () => {
  expect(scenario(true, 17).incidents).toHaveLength(1);
});

test("a stop far beyond the last fast on-track point is not an incident", () => {
  expect(scenario(true, 38).incidents).toEqual([]);
});
