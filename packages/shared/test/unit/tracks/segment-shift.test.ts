import { describe, expect, test } from "bun:test";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { shiftSegments } from "@raceiq/shared/racing/tracks/segment-shift";

const lap: NamedSegment[] = [
  { type: "straight", name: "Pit Straight", startFrac: 0, endFrac: 0.1 },
  { type: "corner", name: "T1", number: 1, startFrac: 0.1, endFrac: 0.3 },
  { type: "straight", name: "Back", startFrac: 0.3, endFrac: 0.7 },
  { type: "corner", name: "T2", number: 2, startFrac: 0.7, endFrac: 0.9 },
  { type: "straight", name: "Pit Straight", startFrac: 0.9, endFrac: 1 },
];

const summary = (segments: NamedSegment[]) => segments.map(({ name, startFrac, endFrac }) => [name, Number(startFrac.toFixed(4)), Number(endFrac.toFixed(4))]);

describe("shiftSegments", () => {
  test("moves the start along the pit straight and rejoins its old halves", () => {
    expect(summary(shiftSegments(lap, 0.05))).toEqual([
      ["Pit Straight", 0, 0.15], ["T1", 0.15, 0.35], ["Back", 0.35, 0.75], ["T2", 0.75, 0.95], ["Pit Straight", 0.95, 1],
    ]);
    expect(summary(shiftSegments(lap, -0.05))[0]).toEqual(["Pit Straight", 0, 0.05]);
  });

  test("cuts a named straight at the new start and keeps its halves grouped", () => {
    const shifted = shiftSegments(lap, 0.5);
    expect(summary(shifted)).toEqual([
      ["Back", 0, 0.2], ["T2", 0.2, 0.4], ["Pit Straight", 0.4, 0.6], ["T1", 0.6, 0.8], ["Back", 0.8, 1],
    ]);
    expect(shifted[0]!.group).toBe("Back");
    expect(shifted.at(-1)!.group).toBe("Back");
  });

  test("lists a corner under the new start once, on its longer side", () => {
    const shifted = shiftSegments(lap, -0.15);
    expect(shifted.filter((segment) => segment.number === 1)).toHaveLength(1);
    expect(summary(shifted)[0]).toEqual(["T1", 0, 0.15]);
    expect(summary(shifted).at(-1)).toEqual(["", 0.95, 1]);
  });

  test.each([0.05, 0.15, 0.5, -0.05, -0.15, -0.9])("covers the whole lap without gaps at offset %p", (offset) => {
    const shifted = shiftSegments(lap, offset);
    expect(shifted[0]!.startFrac).toBeCloseTo(0);
    expect(shifted.at(-1)!.endFrac).toBeCloseTo(1);
    for (let index = 1; index < shifted.length; index++) {
      expect(shifted[index]!.startFrac).toBeCloseTo(shifted[index - 1]!.endFrac);
    }
  });
});
