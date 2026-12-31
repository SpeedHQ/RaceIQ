import { expect, test } from "bun:test";
import type { GeneratedLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { headingAtDistance } from "../../ui/review/track-focus/racing-line-map";

const square = {
  points: [[0, 0], [100, 0], [100, 100], [0, 100]],
  distance: [0, 100, 200, 300],
  speed: [40, 40, 40, 40],
  phase: ["full", "full", "full", "full"],
  length: 400,
} satisfies GeneratedLine;

test.each([
  ["to the right", 50, 0],
  ["down the map", 150, 90],
  ["to the left", 250, 180],
  ["up the map, back to the start line", 350, -90],
  ["round the first corner", 100, 45],
])("corner markers point %s, the way the car drives", (_, distance, degrees) => {
  expect(headingAtDistance(square, distance)).toBeCloseTo(degrees, 5);
});
