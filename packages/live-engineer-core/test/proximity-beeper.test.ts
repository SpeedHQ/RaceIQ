import { expect, test } from "bun:test";
import type { LiveRadarCar } from "@raceiq/shared/telemetry/live/radar";
import { BEEP_AHEAD_FAR_M, BEEP_FAR_M, BEEP_FASTEST_MS, BEEP_NATIVE_SIDE_MS, BEEP_SLOWEST_MS, ProximityBeeper, proximityBeep } from "../src/proximity-beeper";

const car = (forwardM: number, rightM: number, alongside: LiveRadarCar["alongside"] = "none"): LiveRadarCar => ({ id: "1", forwardM, rightM, headingRad: null, alongside });
const positions = (cars: LiveRadarCar[]) => ({ source: "positions", state: "live", cars, left: 0, right: 0 }) as const;

test("interval shrinks as the nearest car closes in", () => {
  expect(proximityBeep(positions([car(-BEEP_FAR_M, 0)]))?.intervalMs).toBe(BEEP_SLOWEST_MS);
  expect(proximityBeep(positions([car(BEEP_AHEAD_FAR_M, 0)]))?.intervalMs).toBe(BEEP_SLOWEST_MS);
  expect(proximityBeep(positions([car(0, 1, "close")]))?.intervalMs).toBe(BEEP_FASTEST_MS);
  const mid = proximityBeep(positions([car(-6, 2)]))!.intervalMs;
  expect(mid).toBeGreaterThan(BEEP_FASTEST_MS);
  expect(mid).toBeLessThan(BEEP_SLOWEST_MS);
});

test("cars beyond range are silent; nearest car decides cadence and side", () => {
  expect(proximityBeep(positions([car(-(BEEP_FAR_M + 1), 0)]))).toBeNull();
  expect(proximityBeep(positions([car(BEEP_AHEAD_FAR_M + 1, 0)]))).toBeNull();
  expect(proximityBeep(positions([car(-(BEEP_AHEAD_FAR_M + 1), 0)]))).not.toBeNull();
  expect(proximityBeep(positions([car(10, 0), car(0, -2, "near")]))).toEqual(proximityBeep(positions([car(0, -2, "near")])));
});

test("beep pans toward the nearest car's side", () => {
  expect(proximityBeep(positions([car(0, -2.5, "near")]))?.pan).toBe(-1);
  expect(proximityBeep(positions([car(0, 3, "near")]))?.pan).toBe(1);
  expect(proximityBeep(positions([car(-8, 0)]))?.pan).toBe(0);
  const slightlyRight = proximityBeep(positions([car(-4, 1)]))!.pan;
  expect(slightlyRight).toBeGreaterThan(0);
  expect(slightlyRight).toBeLessThan(1);
});

test("native-side pans by occupied side; waiting and null are silent", () => {
  expect(proximityBeep({ source: "native-side", state: "live", cars: [], left: 0, right: 1 })).toEqual({ intervalMs: BEEP_NATIVE_SIDE_MS, pan: 1 });
  expect(proximityBeep({ source: "native-side", state: "live", cars: [], left: 2, right: 0 })?.pan).toBe(-1);
  expect(proximityBeep({ source: "native-side", state: "live", cars: [], left: 1, right: 1 })?.pan).toBe(0);
  expect(proximityBeep({ source: "native-side", state: "live", cars: [], left: 0, right: 0 })).toBeNull();
  expect(proximityBeep({ ...positions([car(0, 1, "close")]), state: "waiting" })).toBeNull();
  expect(proximityBeep(null)).toBeNull();
});

test("beeper beeps at once when a car closes in instead of waiting out the slow interval", () => {
  let now = 0;
  const pans: number[] = [];
  const beeper = new ProximityBeeper((pan) => pans.push(pan), () => now);
  try {
    beeper.update(positions([car(-BEEP_FAR_M, 0)]));
    expect(pans).toEqual([0]);
    now = BEEP_FASTEST_MS + 1;
    beeper.update(positions([car(-BEEP_FAR_M + 1, 0)]));
    expect(pans).toHaveLength(1);
    beeper.update(positions([car(0, 1, "close")]));
    expect(pans).toEqual([0, 0.5]);
    beeper.update(null);
    now += BEEP_SLOWEST_MS;
    beeper.update(null);
    expect(pans).toHaveLength(2);
  } finally {
    beeper.reset();
  }
});

test("beeper stops when radar frames stop arriving", async () => {
  let now = 0;
  const pans: number[] = [];
  const beeper = new ProximityBeeper((pan) => pans.push(pan), () => now);
  try {
    beeper.update(positions([car(0, 1, "close")]));
    now = 10_000;
    await Bun.sleep(BEEP_FASTEST_MS * 2);
    expect(pans).toHaveLength(1);
  } finally {
    beeper.reset();
  }
});
