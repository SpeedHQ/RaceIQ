import { expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { BEEP_FAR_M, BEEP_FULL_RANGE_SPEED_MPS, beepFarM, radarRangeM } from "@raceiq/shared/telemetry/live/radar";
import { ProximityRadar, semanticFrameTimeMs } from "../../src/proximity-radar";

const ok = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as never, schemaVersion: "v7", limitations: [],
});

interface Car { x: number; z: number; speed?: number; pace?: boolean; yaw?: number }
const makeFrame = (sequence: number, player: Car, others: readonly Car[], extra: Record<string, unknown> = {}, simulator: GameId = "acc"): LiveResolvedSemanticFrame => {
  const cars = [player, ...others];
  const values: Record<string, unknown> = {
    "identity.player-car-index": 0,
    "session.session-state": 5,
    "motion.speed": 20,
    "race.pit-status": "out",
    "race.competitor.car-index": cars.map((_, i) => i),
    "race.competitor.connected": cars.map(() => true),
    "race.competitor.pit-status": cars.map(() => "out"),
    "race.competitor.is-pace-car": cars.map((car) => car.pace === true),
    "motion.competitor.position-x": cars.map((car) => car.x),
    "motion.competitor.position-z": cars.map((car) => car.z),
    "motion.competitor.speed": cars.map((car) => car.speed ?? 20),
    "motion.competitor.yaw": cars.map((car) => car.yaw ?? 0),
    ...extra,
  };
  const ids = Object.keys(values);
  return { simulator, sessionId: 1, streamId: "stream", sequence, observedAt: { domain: "session", milliseconds: sequence * 1000 }, ids, values: ids.map((id) => ok(id, values[id])) };
};
const feed = (radar: ProximityRadar, frame: LiveResolvedSemanticFrame) => radar.feed(frame, semanticFrameTimeMs(frame));

const DIRECTIONS = [
  { name: "+x", x: 1, z: 0 },
  { name: "-x", x: -1, z: 0 },
  { name: "+z", x: 0, z: 1 },
  { name: "-z", x: 0, z: -1 },
] as const;

const movingRadar = (dir: { x: number; z: number }, others: (at: Car) => Car[], extra: Record<string, unknown> = {}) => {
  const radar = new ProximityRadar();
  feed(radar, makeFrame(0, { x: 100, z: 100 }, [], extra));
  const player = { x: 100 + dir.x * 10, z: 100 + dir.z * 10 };
  return { radar, result: feed(radar, makeFrame(1, player, others(player), extra)) };
};

for (const dir of DIRECTIONS) {
  test(`B-1 travel ${dir.name}: ahead is +forward, physical left is -right`, () => {
    const leftOf = { x: dir.z, z: -dir.x };
    const { result } = movingRadar(dir, (p) => [
      { x: p.x + dir.x * 3, z: p.z + dir.z * 3 },
      { x: p.x + leftOf.x * 2.5, z: p.z + leftOf.z * 2.5 },
      { x: p.x - leftOf.x * 2.5, z: p.z - leftOf.z * 2.5 },
    ]);
    expect(result.radar?.state).toBe("live");
    const byId = new Map(result.radar!.cars.map((car) => [car.id, car]));
    expect(byId.get("1")!.forwardM).toBeCloseTo(3, 6);
    expect(byId.get("1")!.rightM).toBeCloseTo(0, 6);
    expect(byId.get("2")!.rightM).toBeCloseTo(-2.5, 6);
    expect(byId.get("2")!.forwardM).toBeCloseTo(0, 6);
    expect(byId.get("3")!.rightM).toBeCloseTo(2.5, 6);
    expect(result.radar).toMatchObject({ left: 1, right: 1, source: "positions" });
  });
}

test("B-2 excludes out-of-range, pace car, non-finite; nearest first", () => {
  const { result } = movingRadar({ x: 0, z: -1 }, (p) => [
    { x: p.x + 1, z: p.z - 15 },
    { x: p.x + 5, z: p.z - 2 },
    { x: p.x, z: p.z - 25 },
    { x: p.x, z: p.z - 3, pace: true },
    { x: Number.NaN, z: p.z },
    { x: p.x - 1, z: p.z + 1 },
  ]);
  expect(result.radar!.cars.map((car) => car.id)).toEqual(["6", "2", "1"]);
  expect(result.radar!.cars.some((car) => car.id === "0")).toBe(false);
});

test("B-2 keeps the nearest 16 cars", () => {
  const { result } = movingRadar({ x: 1, z: 0 }, (p) => Array.from({ length: 20 }, (_, i) => ({ x: p.x + 5 + i * 0.5, z: p.z + 6 })));
  const cars = result.radar!.cars;
  expect(cars).toHaveLength(16);
  const distances = cars.map((car) => Math.hypot(car.forwardM, car.rightM));
  expect(distances).toEqual([...distances].sort((a, b) => a - b));
  expect(cars[0]!.id).toBe("1");
});

test("B-2 excludes opponents whose speed differs by more than 20 m/s", () => {
  const { result } = movingRadar({ x: 1, z: 0 }, (p) => [{ x: p.x + 5, z: p.z + 3, speed: 60 }, { x: p.x + 6, z: p.z + 3 }]);
  expect(result.radar!.cars.map((car) => car.id)).toEqual(["2"]);
});

test("radar range, beep range and car filter follow sensitivity", () => {
  const run = (sensitivity?: number) => {
    const radar = new ProximityRadar();
    const player = { x: 100, z: 90 };
    const others = [{ x: 100, z: 80.5 }, { x: 100, z: 79.5 }];
    feed(radar, makeFrame(0, { x: 100, z: 100 }, []));
    const frame = makeFrame(1, player, others);
    return (sensitivity === undefined ? radar.feed(frame, semanticFrameTimeMs(frame)) : radar.feed(frame, semanticFrameTimeMs(frame), sensitivity)).radar!;
  };
  const defaults = run();
  expect(defaults.rangeM).toBeCloseTo(radarRangeM(), 6);
  expect(defaults.beepFarM).toBeCloseTo(beepFarM(BEEP_FULL_RANGE_SPEED_MPS), 6);
  expect(defaults.cars.map((car) => car.id)).toEqual(["1", "2"]);
  const half = run(0.5);
  expect(half.rangeM).toBe(10);
  expect(half.beepFarM).toBeCloseTo(BEEP_FAR_M * 0.5, 6);
  expect(half.cars.map((car) => car.id)).toEqual(["1"]);
});

test("B-3 waits until the player has moved", () => {
  const radar = new ProximityRadar();
  const first = feed(radar, makeFrame(0, { x: 10, z: 10 }, [{ x: 12, z: 10 }]));
  expect(first.radar).toMatchObject({ state: "waiting", cars: [], left: 0, right: 0 });
  expect(first.spotter?.kind).toBe("none");
  const stationary = feed(radar, makeFrame(1, { x: 10.1, z: 10 }, [{ x: 12, z: 10 }]));
  expect(stationary.radar?.state).toBe("waiting");
});

test("B-3 heading is held while the player stops", () => {
  const radar = new ProximityRadar();
  feed(radar, makeFrame(0, { x: 0, z: 0 }, []));
  feed(radar, makeFrame(1, { x: 0, z: 10 }, []));
  const stopped = feed(radar, makeFrame(2, { x: 0, z: 10.1 }, [{ x: 0, z: 14 }]));
  expect(stopped.radar?.state).toBe("live");
  expect(stopped.radar!.cars[0]!.forwardM).toBeCloseTo(3.9, 6);
});

test("opponent heading comes from its motion when the game reports no yaw", () => {
  const radar = new ProximityRadar();
  const noYaw = { "motion.competitor.yaw": undefined };
  feed(radar, makeFrame(0, { x: 0, z: 0 }, [{ x: -3, z: 5 }], noYaw, "ac-evo"));
  const first = feed(radar, makeFrame(1, { x: 0, z: 2 }, [{ x: -1, z: 5 }], noYaw, "ac-evo"));
  expect(first.radar!.cars[0]!.headingRad).toBeCloseTo(-Math.PI / 2, 6);
  const turned = feed(radar, makeFrame(2, { x: 0, z: 4 }, [{ x: -1, z: 7 }], noYaw, "ac-evo"));
  expect(turned.radar!.cars[0]!.headingRad).toBeCloseTo(0, 6);
});

test("B-3 waits when the player index is missing or out of range", () => {
  for (const index of [undefined, 9]) {
    const radar = new ProximityRadar();
    const extra = { "identity.player-car-index": index };
    feed(radar, makeFrame(0, { x: 0, z: 0 }, [{ x: 3, z: 0 }], extra));
    const result = feed(radar, makeFrame(1, { x: 0, z: 10 }, [{ x: 3, z: 10 }], extra));
    expect(result.radar).toMatchObject({ state: "waiting", cars: [] });
    expect(result.spotter?.kind).toBe("none");
  }
});

test("unsupported games produce no radar", () => {
  const result = feed(new ProximityRadar(), makeFrame(0, { x: 0, z: 0 }, [], {}, "fm-2023"));
  expect(result).toEqual({ radar: null, spotter: null });
});

test("B-4 iRacing native codes map to side counts with no cars", () => {
  const expected: Record<number, [number, number]> = { 1: [0, 0], 2: [1, 0], 3: [0, 1], 4: [1, 1], 5: [2, 0], 6: [0, 2] };
  for (const [code, [left, right]] of Object.entries(expected)) {
    const frame = makeFrame(0, { x: 0, z: 0 }, [], { "identity.car-left-right": Number(code) }, "iracing");
    const { radar } = feed(new ProximityRadar(), frame);
    expect(radar).toMatchObject({ source: "native-side", state: "live", cars: [], left, right });
  }
  for (const code of [0, 7]) {
    const { radar, spotter } = feed(new ProximityRadar(), makeFrame(0, { x: 0, z: 0 }, [], { "identity.car-left-right": code }, "iracing"));
    expect(radar).toMatchObject({ source: "native-side", state: "waiting", left: 0, right: 0 });
    expect(spotter?.reset).toBe(true);
  }
});

test("a car alongside is observed on its side, and gone once it leaves", () => {
  const radar = new ProximityRadar();
  const run = (sequence: number, playerZ: number, otherZ: number) => feed(radar, makeFrame(sequence, { x: 0, z: playerZ }, [{ x: 2.2, z: otherZ }]));
  run(0, 0, -5);
  run(1, -10, -11);
  const alongside = run(2, -20, -21);
  expect(alongside.radar).toMatchObject({ left: 0, right: 1 });
  expect(alongside.spotter).toMatchObject({ kind: "sides", left: [], right: [expect.any(String)], reset: false });
  const gone = run(4, -40, -80);
  expect(gone.radar).toMatchObject({ left: 0, right: 0 });
  expect(gone.spotter).toMatchObject({ kind: "sides", left: [], right: [], reset: false });
});

test("LMU competitor position, speed and yaw arrays drive the radar", () => {
  const radar = new ProximityRadar();
  feed(radar, makeFrame(0, { x: 0, z: 0, speed: 20, yaw: 0 }, [{ x: 2.2, z: 0, speed: 20, yaw: 0 }], {}, "lmu"));
  const result = feed(radar, makeFrame(1, { x: 0, z: 10, speed: 20, yaw: 0 }, [{ x: 2.2, z: 10, speed: 20, yaw: 0 }], {}, "lmu"));
  expect(result.radar?.state).toBe("live");
  expect(result.radar?.cars[0]?.id).toBe("1");
});

test("muting drops cars and clears the spotter, and unmuting starts again from motion", () => {
  const radar = new ProximityRadar();
  const alongside = (step: number) => makeFrame(step, { x: 0, z: step * 10 }, [{ x: 2.2, z: step * 10 }], {}, "lmu");
  const run = (step: number, muted: boolean) => radar.feed(alongside(step), step * 1000, undefined, muted);
  run(0, false);
  expect(run(1, false).radar?.cars).toHaveLength(1);
  const muted = run(2, true);
  expect(muted.radar).toMatchObject({ state: "waiting", cars: [], left: 0, right: 0 });
  expect(muted.spotter).toEqual({ kind: "none", left: [], right: [], reset: true });
  expect(run(3, false).radar?.state).toBe("waiting");
  expect(run(4, false).radar?.cars).toHaveLength(1);
});

test("a stream change forgets the heading", () => {
  const radar = new ProximityRadar();
  feed(radar, makeFrame(0, { x: 0, z: 0 }, []));
  expect(feed(radar, makeFrame(1, { x: 0, z: 10 }, [])).radar?.state).toBe("live");
  expect(feed(radar, { ...makeFrame(2, { x: 0, z: 20 }, []), streamId: "other" }).radar?.state).toBe("waiting");
});

const iracingSpotter = (extra: Record<string, unknown>) =>
  feed(new ProximityRadar(), makeFrame(0, { x: 0, z: 0, speed: 30 }, [], { "identity.car-left-right": 2, "session.session-state": 4, "motion.speed": 30, ...extra }, "iracing")).spotter;

test("iRacing spotter calls a car left while racing and stays quiet in warmup and parade laps", () => {
  expect(iracingSpotter({})).toMatchObject({ kind: "sides", left: ["native-left"] });
  for (const state of [2, 3]) expect(iracingSpotter({ "session.session-state": state })!.kind).toBe("suppressed");
});

test("iRacing blue and local yellow flags keep the spotter live, full-course caution and red mute it", () => {
  for (const flags of [0x20, 0x40, 0x8, 0x100]) expect(iracingSpotter({ "session.session-flags": flags })!.left).toEqual(["native-left"]);
  for (const flags of [0x10, 0x4000, 0x8000, 0x200, 0x4020]) expect(iracingSpotter({ "session.session-flags": flags })!.kind).toBe("suppressed");
});

const crossover = (opponentY: number | null | undefined, extra: Record<string, unknown> = {}) => {
  const radar = new ProximityRadar();
  const at = (sequence: number) => makeFrame(sequence, { x: 0, z: sequence }, [{ x: 1.5, z: sequence }], {
    "motion.competitor.position-y": [10, opponentY],
    ...extra,
  });
  feed(radar, at(0));
  return feed(radar, at(1));
};

test("a car on another level is neither shown, counted, nor spotted", () => {
  for (const opponentY of [16, 4]) {
    const { radar, spotter } = crossover(opponentY);
    expect(radar).toMatchObject({ state: "live", cars: [], left: 0, right: 0 });
    expect(spotter).toMatchObject({ left: [], right: [] });
  }
});

test("a car within the level limit or without a usable height is kept", () => {
  const unusable = [
    crossover(11),
    crossover(13),
    crossover(null),
    crossover(16, { "motion.competitor.position-y": [16] }),
    crossover(16, { "motion.competitor.position-y": "bad" }),
    crossover(16, { "motion.competitor.position-y": [null, 16] }),
  ];
  for (const { radar } of unusable) {
    expect(radar).toMatchObject({ state: "live", cars: [{ id: "1" }] });
    expect(radar!.left + radar!.right).toBe(1);
  }
});

test("a car with a missing position is absent without shifting the others", () => {
  const radar = new ProximityRadar();
  feed(radar, makeFrame(0, { x: 100, z: 100 }, []));
  const result = feed(radar, makeFrame(1, { x: 100, z: 110 }, [{ x: 100, z: 116 }, { x: 100, z: 119 }], { "motion.competitor.position-x": [100, null, 100] }));
  expect(result.radar).toMatchObject({ state: "live", cars: [{ id: "2" }] });
});

test("a competitor column that does not match the roster stops the radar", () => {
  const { result } = movingRadar({ x: 0, z: -1 }, (p) => [{ x: p.x + 5, z: p.z }], { "race.competitor.pit-status": ["out"] });
  expect(result.radar).toMatchObject({ state: "waiting", cars: [], left: 0, right: 0 });
  expect(result.spotter?.reset).toBe(true);
});

test("a car leaving the session resets the spotter once", () => {
  const radar = new ProximityRadar();
  feed(radar, makeFrame(0, { x: 100, z: 100 }, [{ x: 105, z: 100 }]));
  feed(radar, makeFrame(1, { x: 100, z: 90 }, [{ x: 105, z: 90 }]));
  expect(feed(radar, makeFrame(2, { x: 100, z: 80 }, [])).spotter?.reset).toBe(true);
  expect(feed(radar, makeFrame(3, { x: 100, z: 70 }, [])).spotter?.reset).toBe(false);
});
