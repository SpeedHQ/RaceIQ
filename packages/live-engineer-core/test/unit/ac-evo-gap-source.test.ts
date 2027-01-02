import { describe, expect, test } from "bun:test";
import { AcEvoGapDeriver, type AcEvoGapReading } from "../../src/ac-evo-gap-source";
import { toVehicleOffset } from "@raceiq/shared/telemetry/world-frame";
import { TrackCorridorIndex } from "../../src/track-corridor";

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
  for (let step = 0; step < 80; step += 1) advance(x, z, 50);
  return reading;
}

function frame(x: number, z: number, timeMs: number) {
  return { playerRow: 0, carIndexes: null, xs: [PLAYER.x, x], zs: [PLAYER.z, z], skip: () => false, timeMs, playerLapFraction: null };
}

test.each([[0, 1], [5, 0]])("a car that brakes to a stop after %d s on the pit limiter is %d incidents", (limiterS, incidents) => {
  const deriver = new AcEvoGapDeriver();
  const LIMITER_MPS = 16.7;
  let x = 0;
  let speed = FAST_MPS;
  let reading: AcEvoGapReading | null = null;
  for (let step = 0; step <= 200; step += 1) {
    const seconds = step * 0.1;
    if (seconds > 5) speed = limiterS > 0 && seconds <= 5 + limiterS ? LIMITER_MPS : Math.max(0, speed - 0.8);
    x += speed * 0.1;
    reading = deriver.update({
      playerRow: 0, carIndexes: null, xs: [PLAYER.x, FAST_MPS * seconds + 60, x], zs: [PLAYER.z, 2, 0],
      skip: () => false, timeMs: seconds * 1000, playerLapFraction: null,
    });
  }
  expect(reading!.incidents).toHaveLength(incidents);
});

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

const HALF_WIDTH_M = 6;
const CORRIDOR_STATIONS = Array.from({ length: 151 }, (_, index) => -200 + index * 10);
const BRAKING_STEPS_M = [
  ...Array.from({ length: 20 }, () => 4),
  ...Array.from({ length: 49 }, (_, index) => (40 - 0.8 * (index + 1)) / 10),
];
const BRAKING_LENGTH_M = BRAKING_STEPS_M.reduce((sum, step) => sum + step, 0);

const straightCorridor = (): TrackCorridorIndex =>
  TrackCorridorIndex.build(CORRIDOR_STATIONS.map((x) => ({ x, z: HALF_WIDTH_M })), CORRIDOR_STATIONS.map((x) => ({ x, z: -HALF_WIDTH_M })))!;

type Point = readonly [number, number];

function carPath(stopX: number, z: number, direction: 1 | -1, approach: "aligned" | "sideways"): Point[] {
  const along = approach === "aligned" ? direction : 1;
  let travelled = -BRAKING_LENGTH_M;
  const at = (offset: number): Point => (approach === "aligned" ? [stopX + along * offset, z] : [stopX, z + offset]);
  const path: Point[] = [at(travelled)];
  for (const step of BRAKING_STEPS_M) {
    travelled += step;
    path.push(at(travelled));
  }
  return path;
}

const playerPath = (direction: 1 | -1): Point[] =>
  Array.from({ length: 73 }, (_, step) => [(direction === 1 ? 0 : 600) + direction * 4 * step, 0] as Point);

function observe(player: Point[], cars: Point[][], corridor: TrackCorridorIndex | null): AcEvoGapReading {
  const deriver = new AcEvoGapDeriver();
  deriver.setTrackCorridor(corridor);
  const frames = Math.max(player.length, ...cars.map((car) => car.length));
  const pointAt = (path: Point[], index: number): Point => path[Math.min(index, path.length - 1)]!;
  let timeMs = 0;
  let reading = deriver.update(frame(0, 0, timeMs));
  const push = (index: number, dtMs: number): void => {
    timeMs += dtMs;
    const points = [pointAt(player, index), ...cars.map((car) => pointAt(car, index))];
    reading = deriver.update({ playerRow: 0, carIndexes: null, xs: points.map((p) => p[0]), zs: points.map((p) => p[1]), skip: () => false, timeMs, playerLapFraction: null });
  };
  for (let index = 0; index < frames; index += 1) push(index, 100);
  for (let index = 0; index < 40; index += 1) push(frames - 1, 50);
  return reading;
}

const stoppedCar = (z: number, direction: 1 | -1 = 1, approach: "aligned" | "sideways" = "aligned", stopX = 300) => carPath(stopX, z, direction, approach);
const driverSide = (z: number, direction: 1 | -1 = 1): "left" | "right" =>
  toVehicleOffset(0, z, { x: direction, z: 0 }).rightM > 0 ? "right" : "left";
const nearestHazard = (reading: AcEvoGapReading) => reading.traffic[0]!;

describe("stopped car beyond a bend", () => {
  const CORNER_X = 400;
  const leg1 = Array.from({ length: 61 }, (_, index) => -200 + index * 10);
  const leg2 = Array.from({ length: 60 }, (_, index) => 10 + index * 10);
  const bendCorridor = (): TrackCorridorIndex => TrackCorridorIndex.build(
    [...leg1.map((x) => ({ x: Math.min(x, CORNER_X - HALF_WIDTH_M), z: HALF_WIDTH_M })), ...leg2.map((z) => ({ x: CORNER_X - HALF_WIDTH_M, z }))],
    [...leg1.map((x) => ({ x: Math.min(x, CORNER_X + HALF_WIDTH_M), z: -HALF_WIDTH_M })), ...leg2.map((z) => ({ x: CORNER_X + HALF_WIDTH_M, z }))],
  )!;
  const stopZ = 150;
  const carAroundBend = (): Point[] => {
    let travelled = -BRAKING_LENGTH_M;
    const path: Point[] = [[CORNER_X, stopZ + travelled]];
    for (const step of BRAKING_STEPS_M) {
      travelled += step;
      path.push([CORNER_X, stopZ + travelled]);
    }
    return path;
  };

  const fastCarThroughBend = (): Point[] => Array.from({ length: 120 }, (_, step) => [CORNER_X, 4 * step] as Point);

  test("is reported by distance along the track before the player turns towards it", () => {
    const hazard = nearestHazard(observe(playerPath(1), [carAroundBend(), fastCarThroughBend()], bendCorridor()));
    expect(hazard.kind).toBe("stopped");
    expect(hazard.distanceM).toBeGreaterThan(240);
    expect(hazard.distanceM).toBeLessThan(290);
  });

  test("is not reported from heading alone without the track corridor", () => {
    expect(observe(playerPath(1), [carAroundBend(), fastCarThroughBend()], null).traffic).toEqual([]);
  });
});

describe("stopped car against the track corridor", () => {
  test("a car on the driver's left reports left and blocking", () => {
    const z = -4;
    expect(driverSide(z)).toBe("left");
    const hazard = nearestHazard(observe(playerPath(1), [stoppedCar(z)], straightCorridor()));
    expect([hazard.kind, hazard.side, hazard.blocking]).toEqual(["stopped", "left", true]);
  });

  test("a car on the driver's right reports right", () => {
    const z = 4;
    expect(driverSide(z)).toBe("right");
    const hazard = nearestHazard(observe(playerPath(1), [stoppedCar(z)], straightCorridor()));
    expect([hazard.side, hazard.blocking]).toEqual(["right", true]);
  });

  test("a car beyond the edge is not blocking", () => {
    const hazard = nearestHazard(observe(playerPath(1), [stoppedCar(-9)], straightCorridor()));
    expect([hazard.side, hazard.blocking, hazard.coverage]).toEqual([driverSide(-9), false, 0]);
  });

  test("a moving car coming back from run-off is reported as a slow hazard ahead", () => {
    const deriver = new AcEvoGapDeriver();
    deriver.setTrackCorridor(straightCorridor());
    let reading: AcEvoGapReading = deriver.update(frame(0, 0, 0));
    for (let step = 1; step <= 9; step += 1) {
      const timeMs = step * 100;
      reading = deriver.update({
        playerRow: 0, carIndexes: null,
        xs: [step * 4, 150 + step * 3],
        zs: [0, 18 - step * 0.8],
        skip: () => false, timeMs, playerLapFraction: null,
      });
    }
    expect(reading.traffic).toHaveLength(1);
    expect(reading.traffic[0]!.kind).toBe("slow");
    expect(reading.traffic[0]!.distanceM).toBeGreaterThan(0);
  });

  test("driving against the corridor's index direction swaps the sides", () => {
    const hazard = nearestHazard(observe(playerPath(-1), [stoppedCar(4, -1)], straightCorridor()));
    expect(driverSide(4, -1)).toBe("left");
    expect([hazard.side, hazard.blocking]).toEqual([driverSide(4, -1), true]);
  });

  test("without a corridor the hazard carries no location", () => {
    const hazard = nearestHazard(observe(playerPath(1), [stoppedCar(4)], null));
    expect([hazard.side, hazard.blocking, hazard.coverage, hazard.clearSide]).toEqual([null, null, null, null]);
  });

  test("a stopped car on the racing surface remains the next car ahead and a hazard", () => {
    const reading = observe(playerPath(1), [stoppedCar(0)], straightCorridor());
    expect(reading.ahead.map((car) => car.carId)).toEqual(["1"]);
    expect(nearestHazard(reading)).toMatchObject({ carId: "1", kind: "stopped" });
  });

  test("a car sitting on track from the start is reported stopped before anyone drives past it", () => {
    const deriver = new AcEvoGapDeriver();
    deriver.setTrackCorridor(straightCorridor());
    let reading = deriver.update({
      playerRow: 0, carIndexes: null, xs: [0, 180], zs: [0, 0],
      skip: () => false, timeMs: 0, playerLapFraction: null,
    });
    for (let step = 1; step <= 20; step += 1) {
      reading = deriver.update({
        playerRow: 0, carIndexes: null, xs: [4 * step, 180], zs: [0, 0],
        skip: () => false, timeMs: step * 100, playerLapFraction: null,
      });
    }
    expect(reading.traffic).toHaveLength(1);
    expect(reading.traffic[0]).toMatchObject({ carId: "1", kind: "stopped", side: "centre", blocking: true, clearSide: "left" });
    expect(reading.traffic[0]!.distanceM).toBeCloseTo(100, 1);
  });

  test("a stationary car well outside the boundary, such as in the pit lane, is not reported", () => {
    const deriver = new AcEvoGapDeriver();
    deriver.setTrackCorridor(straightCorridor());
    let reading = deriver.update({
      playerRow: 0, carIndexes: null, xs: [0, 180], zs: [0, -(HALF_WIDTH_M + 8)],
      skip: () => false, timeMs: 0, playerLapFraction: null,
    });
    for (let step = 1; step <= 20; step += 1) {
      reading = deriver.update({
        playerRow: 0, carIndexes: null, xs: [4 * step, 180], zs: [0, -(HALF_WIDTH_M + 8)],
        skip: () => false, timeMs: step * 100, playerLapFraction: null,
      });
    }
    expect(reading.traffic).toEqual([]);
  });

  test("a car that leaves the racing surface drops out of the gap neighbours", () => {
    const deriver = new AcEvoGapDeriver();
    deriver.setTrackCorridor(straightCorridor());
    let reading = deriver.update({
      playerRow: 0, carIndexes: null, xs: [0, 40], zs: [0, 0],
      skip: () => false, timeMs: 0, playerLapFraction: null,
    });
    for (let step = 1; step <= 15; step += 1) {
      reading = deriver.update({
        playerRow: 0, carIndexes: null, xs: [4 * step, 40 + 4 * step], zs: [0, 0],
        skip: () => false, timeMs: step * 100, playerLapFraction: null,
      });
    }
    expect(reading.ahead.map((car) => car.carId)).toEqual(["1"]);
    for (let step = 16; step <= 26; step += 1) {
      reading = deriver.update({
        playerRow: 0, carIndexes: null, xs: [4 * step, 40 + 4 * step], zs: [0, -(HALF_WIDTH_M + 8)],
        skip: () => false, timeMs: step * 100, playerLapFraction: null,
      });
    }
    expect(reading.ahead).toEqual([]);
    expect(reading.behind).toBeNull();
  });

  test("a sideways car covers more of the track than an aligned one", () => {
    const aligned = nearestHazard(observe(playerPath(1), [stoppedCar(0)], straightCorridor()));
    const sideways = nearestHazard(observe(playerPath(1), [stoppedCar(0, 1, "sideways")], straightCorridor()));
    expect(sideways.coverage!).toBeGreaterThan(aligned.coverage!);
  });

  test("cars on both sides leave a clear gap in the middle", () => {
    const reading = observe(playerPath(1), [stoppedCar(4.5), stoppedCar(-4.5, 1, "aligned", 310)], straightCorridor());
    expect(nearestHazard(reading).clearSide).toBe("centre");
  });

  test("cars across the whole width leave no clear side", () => {
    const reading = observe(playerPath(1), [stoppedCar(4), stoppedCar(0, 1, "aligned", 306), stoppedCar(-4, 1, "aligned", 312)], straightCorridor());
    expect(reading.traffic.map((hazard) => hazard.clearSide)).toEqual(["none", "none", "none"]);
  });

  test("an incident on the track reports where the gap is; one off the track is not on the track", () => {
    const onTrack = observe(playerPath(1), [stoppedCar(-4.5)], straightCorridor()).incidents[0]!;
    expect([onTrack.onTrack, onTrack.side, onTrack.clearSide]).toEqual([true, driverSide(-4.5), "centre"]);
    const offTrack = observe(playerPath(1), [stoppedCar(10)], straightCorridor()).incidents[0]!;
    expect(offTrack.onTrack).toBe(false);
  });

  test("a crash on track the player has not driven yet is placed by the corridor, aligned to the player's lap", () => {
    const deriver = new AcEvoGapDeriver();
    deriver.setTrackCorridor(straightCorridor());
    const car = stoppedCar(0);
    let reading = deriver.update(frame(0, 0, 0));
    for (let index = 1; index < car.length + 40; index += 1) {
      const [x, z] = car[Math.min(index, car.length - 1)]!;
      reading = deriver.update({ playerRow: 0, carIndexes: null, xs: [-50, x], zs: [0, z], skip: () => false, timeMs: index * 100, playerLapFraction: 0.3 });
    }
    expect(reading.incidents[0]?.fraction).toBeCloseTo(0.3 + 350 / 1500, 3);
    expect(reading.incidents[0]?.distanceM).toBeCloseTo(350, 1);
  });
});

test("a car the corridor places ahead is not reported behind after the player revisits its cells", () => {
  const deriver = new AcEvoGapDeriver();
  deriver.setTrackCorridor(straightCorridor());
  const at = (playerX: number, carX: number, timeMs: number) => ({
    playerRow: 0, carIndexes: null, xs: [playerX, carX], zs: [0, 0], skip: () => false, timeMs, playerLapFraction: null,
  });
  let reading = deriver.update(at(600, 600, 0));
  for (let step = 1; step <= 100; step += 1) reading = deriver.update(at(600, 600 + 3 * step, step * 100));
  for (let step = 1; step <= 100; step += 1) reading = deriver.update(at(600 + 6 * step, 900, 10_000 + step * 100));
  reading = deriver.update(at(600, 900, 20_400));
  expect(reading.behind).toBeNull();
  expect(reading.ahead.map((car) => car.carId)).toContain("1");
});

test("the gap ahead stays steady when the car ahead takes a different line than on the previous lap", () => {
  const deriver = new AcEvoGapDeriver();
  const RADIUS_M = 400;
  const SPEED_MPS = 40;
  const GAP_S = 8;
  const lapS = (2 * Math.PI * RADIUS_M) / SPEED_MPS;
  const at = (timeS: number, radius: number): Point => {
    const angle = (timeS * SPEED_MPS) / RADIUS_M;
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  };
  const gaps: (number | undefined)[] = [];
  for (let step = 0; step <= lapS * 25; step += 1) {
    const timeS = step / 10;
    const [playerX, playerZ] = at(timeS, RADIUS_M);
    const [carX, carZ] = at(timeS + GAP_S, RADIUS_M + (timeS + GAP_S < lapS ? 0 : 5));
    const reading = deriver.update({ playerRow: 0, carIndexes: null, xs: [playerX, carX], zs: [playerZ, carZ], skip: () => false, timeMs: step * 100, playerLapFraction: null });
    if (timeS > GAP_S * 2) gaps.push(reading.ahead[0]?.gapS);
  }
  expect(gaps.filter((gap) => gap === undefined || Math.abs(gap - GAP_S) > 0.5)).toEqual([]);
});

test("a car ahead beyond 90 s remains the next car ahead", () => {
  const deriver = new AcEvoGapDeriver();
  const at = (playerX: number, carX: number, timeMs: number) => ({
    playerRow: 0, carIndexes: null, xs: [playerX, carX], zs: [0, 0], skip: () => false, timeMs, playerLapFraction: null,
  });
  deriver.update(at(0, -10, 0));
  deriver.update(at(0, 0, 100));
  deriver.update(at(0, 100, 200));
  const reading = deriver.update(at(0, 100, 100_000));
  expect(reading.ahead.map((car) => car.carId)).toEqual(["1"]);
  expect(reading.ahead[0]!.gapS).toBeGreaterThan(90);
});

describe("track cuts against the track corridor", () => {
  const EXCURSIONS = [50, 150, 250];
  const run = (offZ: number, excursionFrames: number, stopAfter = false, excursions: readonly number[] = EXCURSIONS) => {
    const deriver = new AcEvoGapDeriver();
    deriver.setTrackCorridor(straightCorridor());
    let reading = deriver.update(frame(0, 0, 0));
    let carX = 100;
    for (let index = 1; index <= 300; index += 1) {
      const start = excursions.find((at) => index >= at && index < at + excursionFrames);
      const out = start !== undefined;
      if (!(stopAfter && index >= EXCURSIONS[0]! + excursionFrames)) carX += 4;
      reading = deriver.update({ playerRow: 0, carIndexes: null, xs: [4 * index - 150, carX], zs: [0, out || (stopAfter && index >= EXCURSIONS[0]!) ? offZ : 0], skip: () => false, timeMs: index * 100, playerLapFraction: null });
    }
    return { cuts: deriver.trackCutCountOf("1"), risky: reading.riskyCarIds };
  };

  test("three fast excursions fully past the edge make a car risky", () => {
    expect(run(HALF_WIDTH_M + 3, 8)).toEqual({ cuts: 3, risky: ["1"] });
  });

  test("a single cut already lists the car so low risk can be shown", () => {
    expect(run(HALF_WIDTH_M + 3, 8, false, [50])).toEqual({ cuts: 1, risky: ["1"] });
  });

  test("wheels over the line without the whole car past the edge are not cuts", () => {
    expect(run(HALF_WIDTH_M + 1, 8)).toEqual({ cuts: 0, risky: [] });
  });

  test("a long excursion is not a cut", () => {
    expect(run(HALF_WIDTH_M + 3, 50).cuts).toBe(0);
  });

  test("a car that stops past the edge has not cut the track", () => {
    expect(run(HALF_WIDTH_M + 3, 8, true).cuts).toBe(0);
  });
});

describe("slow car against a slow corner", () => {
  const TRACK_START_X = -200;
  const TRACK_LENGTH_M = 1500;
  const fractionAtX = (x: number): number => (x - TRACK_START_X) / TRACK_LENGTH_M;

  const run = (corner: { startFrac: number; endFrac: number }): AcEvoGapReading => {
    const deriver = new AcEvoGapDeriver();
    deriver.setTrackCorridor(straightCorridor());
    deriver.setTrackSegments([{ type: "corner", name: "T1", ...corner }]);
    let reading = deriver.update({
      playerRow: 0, carIndexes: null, xs: [0, 150, 100], zs: [0, 0, 0],
      skip: () => false, timeMs: 0, playerLapFraction: fractionAtX(0),
    });
    for (let step = 1; step <= 25; step += 1) {
      const playerX = 5 * step;
      reading = deriver.update({
        playerRow: 0, carIndexes: null, xs: [playerX, 150 + 2 * step, 100 + 4.5 * step], zs: [0, 0, 0],
        skip: () => false, timeMs: step * 100, playerLapFraction: fractionAtX(playerX),
      });
    }
    return reading;
  };

  test("a car taking a known slow corner at normal speed is not called slow", () => {
    expect(run({ startFrac: 0.24, endFrac: 0.3 }).traffic.filter((hazard) => hazard.kind === "slow")).toEqual([]);
  });

  test("the same speed on a straight is a slow car", () => {
    const reading = run({ startFrac: 0.8, endFrac: 0.9 });
    expect(reading.traffic.map((hazard) => [hazard.carId, hazard.kind])).toEqual([["1", "slow"]]);
    expect(reading.ahead.map((car) => car.carId)).toEqual(["2"]);
  });
});

test("a gap is the time since the other car passed the same point", () => {
  const deriver = new AcEvoGapDeriver();
  deriver.setTrackCorridor(TrackCorridorIndex.build(
    [{ x: -1000, z: 6 }, { x: 10000, z: 6 }],
    [{ x: -1000, z: -6 }, { x: 10000, z: -6 }],
  )!);
  const update = (seconds: number): AcEvoGapReading => deriver.update({
    playerRow: 0, carIndexes: [1001, 1002, 1003],
    xs: [50 * seconds, 300 + 49.5 * seconds, 50.5 * seconds - 100],
    zs: [0, 0, 0], skip: () => false, timeMs: seconds * 1000, playerLapFraction: null,
  });
  update(0);
  let reading = update(0);
  for (let seconds = 1; seconds <= 30; seconds += 1) reading = update(seconds);
  expect(reading.ahead[0]?.carId).toBe("1002");
  const cellCrossingS = 8 / 50;
  expect(Math.abs(reading.ahead[0]!.gapS - (30 - (50 * 30 - 300) / 49.5))).toBeLessThan(cellCrossingS);
  expect(reading.behind?.carId).toBe("1003");
  expect(Math.abs(reading.behind!.gapS - (30 - (50.5 * 30 - 100) / 50))).toBeLessThan(cellCrossingS);
});

test("a car leaving the session does not hand its track history to the cars listed after it", () => {
  const deriver = new AcEvoGapDeriver();
  const PLAYER = 20;
  const FAR_BEHIND = 30;
  const startX = new Map([[10, 20], [PLAYER, 600], [FAR_BEHIND, 0]]);
  const update = (cars: readonly number[], step: number): AcEvoGapReading => deriver.update({
    playerRow: cars.indexOf(PLAYER), carIndexes: cars,
    xs: cars.map((car) => startX.get(car)! + 5 * step), zs: cars.map(() => 0),
    skip: () => false, timeMs: step * 100, playerLapFraction: null,
  });
  for (let step = 0; step <= 300; step += 1) update([10, PLAYER, FAR_BEHIND], step);
  for (let step = 301; step <= 310; step += 1) {
    const { behind } = update([PLAYER, FAR_BEHIND], step);
    expect(behind?.carId).toBe(String(FAR_BEHIND));
    expect(behind!.gapS).toBeCloseTo(12, 0);
  }
});

test("a car that joins a full session starts without the history of the car whose place it takes", () => {
  const deriver = new AcEvoGapDeriver();
  const update = (cars: readonly number[], step: number): AcEvoGapReading => deriver.update({
    playerRow: 0, carIndexes: cars,
    xs: cars.map((car) => (car === 0 ? 0 : car === 999 ? 5000 : 20 * car) + 5 * step), zs: cars.map(() => 0),
    skip: () => false, timeMs: step * 100, playerLapFraction: null,
  });
  const field = Array.from({ length: 64 }, (_, car) => car);
  for (let step = 0; step <= 100; step += 1) update(field, step);
  const reading = update([...field.filter((car) => car !== 1), 999], 101);
  expect(reading.ahead.map((car) => car.carId)).toEqual(["2", "3", "4"]);
});
