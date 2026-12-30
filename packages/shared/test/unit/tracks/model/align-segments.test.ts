import { describe, expect, test } from "bun:test";
import type { CornerRegion } from "@raceiq/shared/racing/tracks/curation/segment-align-detect";
import { alignSegments } from "@raceiq/shared/racing/tracks/curation/segment-align-match";
import type { TrackFacts } from "@raceiq/shared/racing/tracks/facts";

function region(startFrac: number, endFrac: number, direction: "left" | "right"): CornerRegion {
  return {
    startFrac,
    endFrac,
    apexFrac: (startFrac + endFrac) / 2,
    direction,
    peakKappa: 0.02,
    lengthM: 100,
    turnRad: 0.5,
  };
}

function facts(corners: TrackFacts["corners"], straights?: TrackFacts["straights"]): TrackFacts {
  return { slug: "test", track: "test", layout: "full", layoutName: "Full", name: "Test", corners, straights };
}

describe("alignSegments lap building", () => {
  test("a centerline without corners cannot be aligned", () => {
    expect(alignSegments([], facts([{ number: 1, name: "One" }]))).toEqual({
      ok: false,
      cost: Number.POSITIVE_INFINITY,
      issues: [{ severity: "error", message: "nothing to align: 1 units vs 0 detected corners" }],
      segments: [],
      corners: [],
    });
  });

  test("a mid-lap start uses the earliest rotation that fits and keeps lap order", () => {
    const detected = [
      region(0.1, 0.15, "left"),
      region(0.25, 0.3, "right"),
      region(0.4, 0.45, "right"),
      region(0.55, 0.6, "left"),
      region(0.7, 0.75, "right"),
      region(0.85, 0.9, "right"),
    ];
    const res = alignSegments(detected, facts([
      { number: 1, name: "", direction: "right" },
      { number: 2, name: "", direction: "right" },
      { number: 3, name: "", direction: "left" },
      { number: 4, name: "", direction: "right" },
      { number: 5, name: "", direction: "right" },
      { number: 6, name: "", direction: "left" },
    ]));
    expect(res.cost).toBe(0.05);
    expect(res.issues).toEqual([
      { severity: "warning", message: "centerline start is mid-lap: matched with rotation offset 1" },
    ]);
    expect(res.corners.map((c) => [c.number, c.regionIndex, c.startFrac])).toEqual([
      [6, 5, 0.1], [1, 0, 0.25], [2, 1, 0.4], [3, 2, 0.55], [4, 3, 0.7], [5, 4, 0.85],
    ]);
  });

  test("a straight after an undetected optional corner follows the corner before it", () => {
    const res = alignSegments(
      [region(0.2, 0.3, "right"), region(0.6, 0.7, "right")],
      facts(
        [
          { number: 1, name: "First", direction: "right" },
          { number: 2, name: "Kink", direction: "left" },
          { number: 3, name: "Last", direction: "right" },
        ],
        [{ after: 2, name: "Back Straight" }, { after: 0, name: "Ghost" }],
      ),
      undefined,
      new Map([[2, { optional: true }]]),
    );
    expect(res.corners.map((c) => c.number)).toEqual([1, 3]);
    expect(res.issues).toEqual([
      { severity: "warning", message: "corner 2 (Kink) not detected on this centerline — omitted" },
      { severity: "warning", message: 'straight "Ghost" anchored after unknown corner 0' },
    ]);
    expect(res.segments[2]).toEqual({ type: "straight", name: "Back Straight", startFrac: 0.3, endFrac: 0.6 });
  });

  test("a complex detected as one arc is shared evenly between its turns", () => {
    const res = alignSegments([region(0.2, 0.4, "right")], facts([
      { number: 1, covers: [3, 2], name: "", direction: "right", group: "Esses" },
      { number: 4, name: "Out", direction: "left", group: "Esses" },
    ]));
    expect(res.corners).toStrictEqual([
      { regionIndex: 0, number: 1, covers: [2, 3], name: "T1", direction: "right", startFrac: 0.2, endFrac: 0.3, group: "Esses" },
      { regionIndex: 0, number: 4, name: "Out", direction: "right", startFrac: 0.3, endFrac: 0.4, group: "Esses" },
    ]);
  });

  test("one turn made of opposing arcs spans both and has no direction", () => {
    const res = alignSegments(
      [region(0.2, 0.3, "right"), region(0.35, 0.45, "left")],
      facts([{ number: 1, name: "Entry", group: "Chicane" }]),
      undefined,
      new Map([[1, { spans: 2 }]]),
    );
    expect(res.corners).toStrictEqual([
      { regionIndex: 1, number: 1, name: "Chicane", direction: null, startFrac: 0.2, endFrac: 0.45, group: "Chicane" },
    ]);
    expect(res.segments[1]).toStrictEqual({
      type: "corner", name: "Chicane", startFrac: 0.2, endFrac: 0.45, number: 1, group: "Chicane",
    });
  });

  test("corner padding is capped so a named short straight keeps its minimum length", () => {
    const res = alignSegments(
      [region(0.2, 0.21, "right"), region(0.214, 0.224, "right")],
      facts(
        [{ number: 1, name: "A", direction: "right" }, { number: 2, name: "B", direction: "right" }],
        [{ after: 1, name: "Dash" }],
      ),
      10000,
    );
    expect(res.segments.map((s) => [s.name, s.startFrac, s.endFrac])).toEqual([
      ["", 0, 0.185],
      ["A", 0.185, 0.2103],
      ["Dash", 0.2103, 0.2137],
      ["B", 0.2137, 0.232],
      ["", 0.232, 1],
    ]);
  });

  test("a straight name rolls past a gap too short to hold it", () => {
    const res = alignSegments(
      [region(0.2, 0.3, "right"), region(0.301, 0.4, "right")],
      facts(
        [{ number: 1, name: "Loop", direction: "right" }, { number: 2, name: "Aintree", direction: "right" }],
        [{ after: 1, name: "Wellington" }],
      ),
    );
    expect(res.segments.map((s) => [s.name, s.startFrac, s.endFrac])).toEqual([
      ["", 0, 0.2],
      ["Loop", 0.2, 0.301],
      ["Aintree", 0.301, 0.4],
      ["Wellington", 0.4, 1],
    ]);
    expect(res.corners[0].endFrac).toBe(0.301);
  });

  test("corners touching the start line extend to the ends of the lap", () => {
    const res = alignSegments(
      [region(0.001, 0.1, "right"), region(0.95, 0.998, "right")],
      facts([{ number: 1, name: "A", direction: "right" }, { number: 2, name: "B", direction: "right" }]),
    );
    expect(res.segments.map((s) => [s.name, s.startFrac, s.endFrac])).toEqual([
      ["A", 0, 0.1],
      ["", 0.1, 0.95],
      ["B", 0.95, 1],
    ]);
    expect(res.corners.map((c) => [c.startFrac, c.endFrac])).toEqual([[0, 0.1], [0.95, 1]]);
  });
});
