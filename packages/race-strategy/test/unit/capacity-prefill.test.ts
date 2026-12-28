import { expect, test } from "bun:test";
import { clearsCapacity } from "../../ui/RaceStrategiesPage";

const clears = (patch: Parameters<typeof clearsCapacity>[0]) => clearsCapacity(patch, "639", "5");

test("only another car or track empties the fuel capacity", () => {
  expect(clears({ carId: "642" })).toBe(true);
  expect(clears({ trackId: "6" })).toBe(true);
  expect(clears({ carId: "639", trackId: "5" })).toBe(false);
  expect(clears({ weather: "dry" })).toBe(false);
});
