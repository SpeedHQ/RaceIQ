import { expect, test } from "bun:test";
import { withClockTimes } from "../../src/mastra/tools/race-engineer-live";

test("times of a minute or longer reach the model as minutes and seconds", () => {
  const sent = JSON.parse(JSON.stringify({ lastLapS: 141.183, bestLapS: 119.98, gapS: 2.1, lapsOfFuelLeft: 62, note: null, values: [{ name: "timing.last-lap", unit: "s", value: 141.183 }, { name: "tire", unit: "C", value: 87 }] }, withClockTimes));
  expect(sent).toEqual({ lastLapS: "2:21.2", bestLapS: "2:00.0", gapS: 2.1, lapsOfFuelLeft: 62, note: null, values: [{ name: "timing.last-lap", unit: "s", value: "2:21.2" }, { name: "tire", unit: "C", value: 87 }] });
});
