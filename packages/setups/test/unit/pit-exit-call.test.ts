import { expect, test } from "bun:test";
import type { LiveCompetitorView } from "@raceiq/frontend-pure/live-telemetry-view";
import { pitExitCall, pitExitFraction, trackFractionFinder } from "../../ui/tunes/run/pit-exit-call";

const SQUARE = [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }, { x: 0, z: 100 }];
const findFraction = trackFractionFinder(SQUARE)!;
const car = (position: number, x: number | undefined, extra: Partial<LiveCompetitorView> = {}): LiveCompetitorView => ({ carIndex: position, position, worldX: x, worldZ: 0, lastLapS: 100, ...extra });
/** The pit lane joins the track a quarter of the way round, so a car at x is (100 - x) / 4 seconds away. */
const call = (cars: LiveCompetitorView[], playerLapS?: number) => pitExitCall(cars, findFraction, 0.25, playerLapS);

test("the exit is found whichever way the pit lane is drawn", () => {
  const lane = [{ x: 10, z: 100 }, { x: 0, z: 90 }, { x: 0, z: 0 }, { x: 40, z: 0 }];
  expect(pitExitFraction(findFraction, lane)).toBeCloseTo(0.1);
  expect(pitExitFraction(findFraction, lane.toReversed())).toBeCloseTo(0.1);
  expect(pitExitFraction(findFraction, null)).toBeNull();
});

test("the track is clear only when no car arrives within eight seconds", () => {
  expect(call([car(3, 60)])).toMatchObject({ clear: true, car: "P3", seconds: expect.closeTo(10) });
  expect(call([car(3, 88), car(4, 72), car(5, 20)])).toMatchObject({ clear: false, car: "P3", seconds: expect.closeTo(3), carsBeforeGap: 2, clearInSeconds: expect.closeTo(7) });
});

test("cars in the pits do not count, and a car without a position or pace leaves the call out", () => {
  expect(call([car(1, 96, { pitStatus: "in_pit" }), car(2, 60)])).toMatchObject({ clear: true, car: "P2" });
  expect(call([car(1, undefined), car(2, 60)])).toBeNull();
  expect(call([car(1, 60, { lastLapS: undefined })])).toBeNull();
  expect(call([car(1, 60, { lastLapS: undefined })], 80)).toMatchObject({ seconds: expect.closeTo(8), clear: true });
  expect(call([])).toBeNull();
});
