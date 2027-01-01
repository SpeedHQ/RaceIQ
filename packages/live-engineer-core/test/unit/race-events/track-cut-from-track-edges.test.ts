import { expect, test } from "bun:test";
import { RaceEventDetector } from "../../../src/race-events/detector";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";

const INNER_M = 200;
const OUTER_M = 212;
const ring = (radius: number) => Array.from({ length: 180 }, (_, index) => {
  const angle = (index / 180) * 2 * Math.PI;
  return { x: radius * Math.cos(angle), z: radius * Math.sin(angle) };
});

/** Drives round a 12 m wide ring, ten frames a second; each number is the distance from the centre. */
const EDGES = { leftEdge: ring(INNER_M), rightEdge: ring(OUTER_M) };
/** On the far side of the ring, where no test drives. */
const FAR_PIT_LANE = [{ x: -250, z: -20 }, { x: -250, z: 20 }];
function drive(edges: Parameters<RaceEventDetector["setTrackCorridor"]>[0] = { ...EDGES, pitLane: FAR_PIT_LANE }) {
  const detector = new RaceEventDetector();
  detector.setTrackCorridor(edges);
  let sequence = 0;
  return (lap: number, ...radii: number[]) => radii.flatMap((radius) => {
    const angle = sequence * 0.01;
    const values = { "motion.position-x": radius * Math.cos(angle), "motion.position-z": radius * Math.sin(angle), "timing.lap-number": lap, "race.race-position": 5 };
    const frame = {
      simulator: "fm-2023", sessionId: 1, streamId: "stream", sequence, observedAt: { domain: "session", milliseconds: sequence++ * 100 },
      ids: Object.keys(values), values: Object.values(values).map((value) => ({ state: "ok", freshness: "fresh", value })),
    } as unknown as LiveResolvedSemanticFrame;
    return detector.detect(frame).events.filter(({ eventKey }) => eventKey === "track-cut").map(({ payload }) => payload);
  });
}

const ON = 206;
const OFF = OUTER_M + 3;
const held = (radius: number) => Array.from({ length: 6 }, () => radius);

test.each([["outside", OFF], ["inside", INNER_M - 3]])("leaving the track on the %s is called once per lap", (_, off) => {
  const step = drive();
  expect(step(1, ON, ON, ...held(off))).toEqual([{ lap: 1 }]);
  expect(step(1, ON, ...held(off), ON)).toEqual([]);
  expect(step(2, ON, ...held(off))).toEqual([{ lap: 2 }]);
});

test("one excursion across the line is called once", () => {
  const step = drive();
  expect(step(1, ON, ON, ...held(OFF))).toHaveLength(1);
  expect(step(2, ...held(OFF))).toEqual([]);
});

test("a wide line, a single wrong point, a start beside the track and a track without edges are not called", () => {
  expect(drive()(1, ON, ON, ...held(OUTER_M + 1))).toEqual([]);
  expect(drive()(1, ON, ON, OUTER_M + 40, ON, OUTER_M + 40, ON)).toEqual([]);
  expect(drive()(1, ...held(OFF), ...held(OFF))).toEqual([]);
  expect(drive(null)(1, ON, ON, ...held(OFF))).toEqual([]);
});

test("the way into the pits is not a cut, and a cut after it is called", () => {
  const pitLane = [6, 8, 10, 12, 14, 16, 18].map((offset, index) => {
    const angle = index * 0.03;
    return { x: (INNER_M + offset) * Math.cos(angle), z: (INNER_M + offset) * Math.sin(angle) };
  });
  const step = drive({ ...EDGES, pitLane });
  expect(step(1, ON, ON, ON, ON, 208, 209, 210, 211, 212, 213, 214, 215, 216, 217, 218, 218, 218, 218)).toEqual([]);
  expect(step(1, ...Array.from({ length: 20 }, () => 218))).toEqual([]);
  expect(step(1, ...Array.from({ length: 10 }, () => ON), ...held(OFF))).toEqual([{ lap: 1 }]);
});

test("without a known pit lane a cut is called when the car is back within 10 seconds, and a longer stay is not", () => {
  const step = drive(EDGES);
  expect(step(1, ON, ON, ...held(OFF))).toEqual([]);
  expect(step(1, ON)).toEqual([{ lap: 1 }]);
  expect(step(1, ...held(OFF), ON)).toEqual([]);
  expect(step(2, ...held(OFF))).toEqual([]);
  expect(step(3, OFF, ON)).toEqual([{ lap: 2 }]);
  expect(step(4, ...Array.from({ length: 120 }, () => OFF), ON)).toEqual([]);
});
