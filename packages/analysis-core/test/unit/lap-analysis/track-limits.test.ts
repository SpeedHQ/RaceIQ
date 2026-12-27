import { expect, test } from "bun:test";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { createTrackLimitsScan } from "../../../src/racing/analysis/laps/insights/track-limits";
import { TRACK_BOUNDARY_SEMANTIC_ID } from "../../../src/racing/analysis/laps/insights/types";

const FRAMES = 200;
const edge = (x: number) => Array.from({ length: FRAMES }, (_, z) => ({ x, z }));
const boundaries = { semanticId: TRACK_BOUNDARY_SEMANTIC_ID, source: "track-data", corridor: { leftEdge: edge(-6), rightEdge: edge(6) } } as const;
const segments = [
  { type: "straight", name: "Brabham Straight", startFrac: 0, endFrac: 0.4 },
  { type: "corner", name: "Paddock Hill Bend", startFrac: 0.4, endFrac: 0.6 },
] as NamedSegment[];

/** Findings of a lap up a straight 12 m wide road, `x` metres from its middle. */
function findings(x: (frame: number) => number) {
  const lap = Array.from({ length: FRAMES }, (_, frame) => ({ PositionX: x(frame), PositionZ: frame, Yaw: 0, DistanceTraveled: frame }) as TelemetryPacket);
  const scan = createTrackLimitsScan(lap, boundaries, segments);
  lap.forEach((_, frame) => scan.observe(frame, 0.1, 0.1));
  return scan.finish().map(({ insight }) => insight);
}

test("a lap that leaves the track names the corner, or how far into the lap it was", () => {
  const [finding, ...others] = findings((frame) => frame >= 90 && frame < 110 || frame >= 160 && frame < 170 ? 10 : 0);
  expect(others).toEqual([]);
  expect(finding).toMatchObject({ label: "Wheels Off Track", frameIndices: [100, 165] });
  expect(finding!.detail).toBe("The car left the track 2 times: Paddock Hill Bend (2.0s), 80% into the lap (1.0s). Most games invalidate the lap for this.");
});

test("two wheels over the edge are told apart from leaving the track, and a clean lap has no finding", () => {
  expect(findings((frame) => frame >= 20 && frame < 40 ? 6 : 0).map(({ label, detail }) => [label, detail])).toEqual([
    ["Wheels Over The Edge", "Two or three wheels went beyond the track edge 1 time: Brabham Straight (2.0s). Legal, but grass and kerbs cost grip."],
  ]);
  expect(findings(() => 0)).toEqual([]);
});
