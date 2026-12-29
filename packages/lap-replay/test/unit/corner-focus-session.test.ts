import { describe, expect, test } from "bun:test";
import {
  cornerTurnsFromSegments,
  distanceScaleForLap,
  replaysSameLaps,
  resolveSessionCornerFocus,
  startCornerFocus,
} from "../../ui/corner-focus";
import { resolveTurnReference } from "@raceiq/lap-replay-contracts";
import type { ReplaySession, SpectateLap, SpectateSegment } from "@raceiq/lap-replay-contracts";
import { fakeController } from "../support/corner-focus-session";

const segments: SpectateSegment[] = [
  { name: "TGR Corner", type: "corner", startFrac: 0.1, endFrac: 0.2, number: 1 },
  { name: "Hairpin", type: "corner", startFrac: 0.6, endFrac: 0.7, number: 10 },
  { name: "Pouhon", type: "corner", startFrac: 0.8, endFrac: 0.9, number: 12, covers: [13] },
];

function scales() {
  return {
    a: { maximum: 1000, distanceOrigin: 0 },
    b: { maximum: 1000, distanceOrigin: 0 },
  };
}

describe("corner turns from loaded segments", () => {
  test("keeps exact turn identity for T1 versus T10", () => {
    const turns = cornerTurnsFromSegments(segments);
    expect(turns.some((turn) => turn.key === "t1" && turn.number === 1)).toBe(true);
    expect(turns.some((turn) => turn.key === "t10" && turn.number === 10)).toBe(true);
  });

  test("exposes covered turn numbers and the canonical multi-turn key", () => {
    const turns = cornerTurnsFromSegments(segments);
    expect(turns.some((turn) => turn.key === "t13" && turn.number === 13)).toBe(true);
    expect(turns.some((turn) => turn.key === "t12-13" && turn.number === 12)).toBe(true);
  });
});

describe("session corner focus resolution", () => {
  test("solo and A resolve against the A lap and pause on A", () => {
    const turns = cornerTurnsFromSegments(segments);
    expect(resolveSessionCornerFocus({ cornerKey: "t1", target: "solo" }, turns, segments, scales())).toEqual({
      ranges: [{ start: 100, end: 200 }], rangesBySide: { a: [{ start: 100, end: 200 }], b: [] }, primary: "a", primaryExit: 200,
    });
    expect(resolveSessionCornerFocus({ cornerKey: "t10", target: "A" }, turns, segments, scales())).toEqual({
      ranges: [{ start: 600, end: 700 }], rangesBySide: { a: [{ start: 600, end: 700 }], b: [] }, primary: "a", primaryExit: 700,
    });
  });

  test("a covered turn number or its canonical multi-turn key resolves to the containing corner", () => {
    const turns = cornerTurnsFromSegments(segments);
    expect(resolveSessionCornerFocus({ cornerKey: "t13", target: "solo" }, turns, segments, scales())).toEqual({
      ranges: [{ start: 800, end: 900 }], rangesBySide: { a: [{ start: 800, end: 900 }], b: [] }, primary: "a", primaryExit: 900,
    });
    expect(resolveSessionCornerFocus({ cornerKey: "t12-13", target: "solo" }, turns, segments, scales())).toEqual({
      ranges: [{ start: 800, end: 900 }], rangesBySide: { a: [{ start: 800, end: 900 }], b: [] }, primary: "a", primaryExit: 900,
    });
  });

  test("resolves the prompt label used in prose", () => {
    const turns = cornerTurnsFromSegments(segments);
    expect(resolveSessionCornerFocus({ cornerKey: "Hairpin (10)", target: "solo" }, turns, segments, scales())).toEqual({
      ranges: [{ start: 600, end: 700 }], rangesBySide: { a: [{ start: 600, end: 700 }], b: [] }, primary: "a", primaryExit: 700,
    });
  });

  test("B resolves against the B lap and pauses on B", () => {
    const turns = cornerTurnsFromSegments(segments);
    expect(resolveSessionCornerFocus({ cornerKey: "t10", target: "B" }, turns, segments, scales())).toEqual({
      ranges: [{ start: 600, end: 700 }], rangesBySide: { a: [], b: [{ start: 600, end: 700 }] }, primary: "b", primaryExit: 700,
    });
  });

  test("linked resolves both laps and requires both exits", () => {
    const turns = cornerTurnsFromSegments(segments);
    expect(resolveSessionCornerFocus({ cornerKey: "t10", target: "linked" }, turns, segments, scales())).toEqual({
      ranges: [
        { start: 600, end: 700 },
        { start: 600, end: 700 },
      ],
      rangesBySide: { a: [{ start: 600, end: 700 }], b: [{ start: 600, end: 700 }] },
      primary: "a",
      primaryExit: 700,
      exits: [{ side: "b", distance: 700 }],
    });
  });

  test("refuses B or linked without a B lap and unknown corners", () => {
    const turns = cornerTurnsFromSegments(segments);
    expect(resolveSessionCornerFocus({ cornerKey: "t10", target: "B" }, turns, segments, { a: scales().a, b: null })).toBeNull();
    expect(resolveSessionCornerFocus({ cornerKey: "t10", target: "linked" }, turns, segments, { a: scales().a, b: null })).toBeNull();
    expect(resolveSessionCornerFocus({ cornerKey: "t99", target: "solo" }, turns, segments, scales())).toBeNull();
  });

  test("refuses a range outside the loaded lap coverage", () => {
    const turns = cornerTurnsFromSegments(segments);
    expect(resolveSessionCornerFocus({ cornerKey: "t1", target: "solo" }, turns, segments, {
      ...scales(),
      coverage: { a: { distance: 150, hasProgress: true }, b: null },
    })).toBeNull();
    expect(resolveSessionCornerFocus({ cornerKey: "t1", target: "solo" }, turns, segments, {
      ...scales(),
      coverage: { a: { distance: 1000, hasProgress: false }, b: null },
    })).toBeNull();
    expect(resolveSessionCornerFocus({ cornerKey: "t10", target: "linked" }, turns, segments, {
      ...scales(),
      coverage: { a: { distance: 1000, hasProgress: true }, b: { distance: 650, hasProgress: true } },
    })).toBeNull();
  });
});

describe("distance scale for a replay lap", () => {
  test("uses authoritative track length and converts the recording origin", () => {
    const lap = {
      trackLengthM: 1000,
      distance: 500,
      samples: [{ distance: 50, values: { "timing.distance-traveled": 150 } }],
    } as unknown as SpectateLap;
    expect(distanceScaleForLap(lap, 900)).toEqual({ maximum: 1000, distanceOrigin: 100 });
  });

  test("falls back to the comparison distance and zero origin", () => {
    const lap = { distance: 500, samples: [] } as unknown as SpectateLap;
    expect(distanceScaleForLap(lap, 900)).toEqual({ maximum: 900, distanceOrigin: 0 });
    expect(distanceScaleForLap(lap)).toEqual({ maximum: 500, distanceOrigin: 0 });
  });
});

describe("a running focus while the laps change", () => {
  const motion = () => ({ samples: [] }) as unknown as SpectateLap;
  const inParts = (list: object) => ({ samples: [], parts: { source: { list } } }) as unknown as SpectateLap;
  const session = (a: SpectateLap, b: SpectateLap | null, ids: [number, number | null] = [3, 2]) => ({
    gameId: "fm-2023", a, b, comparison: { lapA: { id: ids[0] }, lapB: ids[1] === null ? null : { id: ids[1] } },
  }) as unknown as ReplaySession;

  test("goes on when the details of the same two laps replace their motion", () => {
    expect(replaysSameLaps(session(motion(), motion()), session(inParts({}), inParts({})))).toBe(true);
  });

  test("goes on when another part of the same recording arrives", () => {
    const list = {};
    expect(replaysSameLaps(session(inParts(list), null, [3, null]), session(inParts(list), null, [3, null]))).toBe(true);
  });

  test("ends when either lap is another lap", () => {
    const before = session(motion(), motion());
    expect(replaysSameLaps(before, session(motion(), motion(), [4, 2]))).toBe(false);
    expect(replaysSameLaps(before, session(motion(), motion(), [3, 5]))).toBe(false);
    expect(replaysSameLaps(before, session(motion(), null, [3, null]))).toBe(false);
    expect(replaysSameLaps(before, null)).toBe(false);
  });

  test("ends when either lap was recorded anew", () => {
    const list = {};
    const before = session(inParts(list), inParts(list));
    expect(replaysSameLaps(before, session(inParts({}), inParts(list)))).toBe(false);
    expect(replaysSameLaps(before, session(inParts(list), inParts({})))).toBe(false);
  });
});

describe("linked focus entry", () => {
  test("seeks to the supplied primary entry, not the minimum across laps", () => {
    const fake = fakeController();
    const handle = startCornerFocus(fake.controller, {
      ranges: [{ start: 300, end: 400 }, { start: 280, end: 390 }],
      entry: 300,
      loop: false,
      primary: "a",
      primaryExit: 400,
      exits: [{ side: "b", distance: 390 }],
    });
    expect(handle?.entry).toBe(300);
    expect(fake.calls[0]).toBe("seek:300");
  });
});

describe("multi-turn named corner references", () => {
  const esses: SpectateSegment[] = [{ name: "Esses", type: "corner", startFrac: 0.4, endFrac: 0.5, number: 12, covers: [13] }];

  test("Turn 12, T13, the name and T12-13 each resolve to the one segment", () => {
    const turns = cornerTurnsFromSegments(esses);
    for (const reference of ["Turn 12", "T13", "Esses", "T12-13"]) {
      const turn = resolveTurnReference(reference, turns);
      expect(turn).not.toBeNull();
      const resolved = resolveSessionCornerFocus({ cornerKey: turn!.key, target: "solo" }, turns, esses, scales());
      expect(resolved?.ranges).toEqual([{ start: 400, end: 500 }]);
    }
  });
});
