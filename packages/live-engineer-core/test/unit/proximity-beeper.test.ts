import { expect, test } from "bun:test";
import { BEEP_AHEAD_FAR_M, BEEP_FAR_M, BEEP_FULL_RANGE_SPEED_MPS, BEEP_NEAR_M, BEEP_STATIONARY_FAR_M, DEFAULT_RADAR_SENSITIVITY, beepFarM, type LiveRadarCar } from "@raceiq/shared/telemetry/live/radar";
import { BEEP_NATIVE_SIDE_MS, BEEP_SLOWEST_MS, ProximityBeeper, beepFastestMs, proximityBeep } from "../../src/proximity-beeper";

const player = { lengthM: 4.8, widthM: 1.8 };
const FASTEST_MS = beepFastestMs();
const car = (forwardM: number, rightM: number, alongside: LiveRadarCar["alongside"] = "none"): LiveRadarCar => ({ id: "1", forwardM, rightM, headingRad: null, alongside });
const behind = (gapM: number) => car(-(player.lengthM + gapM), 0);
const ahead = (gapM: number) => car(player.lengthM + gapM, 0);
const beside = (gapM: number, side: 1 | -1) => car(0, side * (player.widthM + gapM), "near");
const positions = (cars: LiveRadarCar[], farM = BEEP_FAR_M) => ({ source: "positions", state: "live", player, beepFarM: farM, cars, left: 0, right: 0 }) as const;
const native = (left: 0 | 1 | 2, right: 0 | 1 | 2) => ({ source: "native-side", state: "live", player, beepFarM: BEEP_FAR_M, cars: [], left, right }) as const;

test("cadence follows the body gap, not the centre distance", () => {
  expect(proximityBeep(positions([behind(BEEP_FAR_M - 1e-6)]))?.intervalMs).toBeCloseTo(BEEP_SLOWEST_MS, 0);
  expect(proximityBeep(positions([ahead(BEEP_AHEAD_FAR_M - 1e-6)]))?.intervalMs).toBeCloseTo(BEEP_SLOWEST_MS, 0);
  expect(proximityBeep(positions([beside(BEEP_NEAR_M, 1)]))?.intervalMs).toBe(FASTEST_MS);
  expect(proximityBeep(positions([behind(BEEP_NEAR_M)]))?.intervalMs).toBe(FASTEST_MS);
  const mid = proximityBeep(positions([behind(6)]))!.intervalMs;
  expect(mid).toBeGreaterThan(FASTEST_MS);
  expect(mid).toBeLessThan(BEEP_SLOWEST_MS);
});

test("cars beyond range are silent; nearest car decides cadence and side", () => {
  expect(proximityBeep(positions([behind(BEEP_FAR_M + 1)]))).toBeNull();
  expect(proximityBeep(positions([ahead(BEEP_AHEAD_FAR_M + 1)]))).toBeNull();
  expect(proximityBeep(positions([behind(BEEP_AHEAD_FAR_M + 1)]))).not.toBeNull();
  expect(proximityBeep(positions([ahead(1), beside(0.3, -1)]))).toEqual(proximityBeep(positions([beside(0.3, -1)])));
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
  expect(proximityBeep(native(0, 1))).toEqual({ intervalMs: BEEP_NATIVE_SIDE_MS, pan: 1 });
  expect(proximityBeep(native(2, 0))?.pan).toBe(-1);
  expect(proximityBeep(native(1, 1))?.pan).toBe(0);
  expect(proximityBeep(native(0, 0))).toBeNull();
  expect(proximityBeep({ ...positions([car(0, 1, "close")]), state: "waiting" })).toBeNull();
  expect(proximityBeep(null)).toBeNull();
});

test("beeper beeps at once when a car closes in instead of waiting out the slow interval", () => {
  let now = 0;
  const pans: number[] = [];
  const beeper = new ProximityBeeper((pan) => pans.push(pan), () => now);
  try {
    beeper.update(positions([behind(BEEP_FAR_M - 1e-6)]));
    expect(pans).toEqual([0]);
    now = FASTEST_MS + 1;
    beeper.update(positions([behind(BEEP_FAR_M - 1)]));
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
    await Bun.sleep(FASTEST_MS * 2);
    expect(pans).toHaveLength(1);
  } finally {
    beeper.reset();
  }
});

test("range shrinks with speed so stationary traffic only beeps when close", () => {
  expect(beepFarM(0, 1)).toBe(BEEP_STATIONARY_FAR_M);
  expect(beepFarM(BEEP_FULL_RANGE_SPEED_MPS * 2, 1)).toBe(BEEP_FAR_M);
  const stopped = beepFarM(0);
  expect(stopped).toBeCloseTo(BEEP_STATIONARY_FAR_M * DEFAULT_RADAR_SENSITIVITY, 6);
  expect(proximityBeep(positions([behind(BEEP_STATIONARY_FAR_M + 1)], stopped))).toBeNull();
  expect(proximityBeep(positions([behind(stopped - 1e-6)], stopped))?.intervalMs).toBeCloseTo(BEEP_SLOWEST_MS, 0);
  expect(proximityBeep(positions([behind(stopped + 1)], beepFarM(BEEP_FULL_RANGE_SPEED_MPS / 2)))).not.toBeNull();
});

test("sensitivity scales beep range and ahead zone", () => {
  const farM = beepFarM(BEEP_FULL_RANGE_SPEED_MPS, 0.5);
  expect(farM).toBeCloseTo(BEEP_FAR_M * 0.5, 6);
  expect(proximityBeep(positions([behind(farM + 1)], farM))).toBeNull();
  expect(proximityBeep(positions([behind(farM - 1e-6)], farM))).not.toBeNull();
  expect(proximityBeep(positions([ahead(BEEP_AHEAD_FAR_M * 0.5 - 1e-6)], farM))).not.toBeNull();
  expect(proximityBeep(positions([ahead(BEEP_AHEAD_FAR_M * 0.5 + 0.01)], farM))).toBeNull();
});

test("maximum beep frequency changes fastest cadence and caps native-side beeps", () => {
  expect(proximityBeep(positions([beside(BEEP_NEAR_M, 1)]), 5)?.intervalMs).toBe(200);
  expect(proximityBeep(native(0, 1), 5)?.intervalMs).toBe(200);
  expect(proximityBeep(native(0, 1), 20)?.intervalMs).toBe(BEEP_NATIVE_SIDE_MS);
});
