import { describe, expect, test } from "bun:test";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { cornerMatchesId } from "@raceiq/assistant/mastra/tools/corner-metrics";
import { lapCornersFromSegments } from "../../../src/tracks/corner-resolution";
import { packet } from "../../support/corner-packet";

describe("cornerMatchesId", () => {
  test("matches official zero-indexed T labels instead of ordinal indices", () => {
    const official = [{ index: 0, label: "T1" }, { index: 1, label: "T2" }];
    expect(official.filter((corner) => cornerMatchesId(corner, 1))).toEqual([official[0]]);
    expect(official.filter((corner) => cornerMatchesId(corner, 2))).toEqual([official[1]]);
  });

  test("matches grouped labels and one-indexed unlabeled stored or detected corners", () => {
    expect(cornerMatchesId({ index: 0, label: "T2,4" }, 4)).toBe(true);
    expect(cornerMatchesId({ index: 0, label: "T10-11" }, 11)).toBe(true);
    expect(cornerMatchesId({ index: 2, label: "Corner" }, 2)).toBe(true);
    expect(cornerMatchesId({ index: 1, label: "Turn One" }, 1)).toBe(true);
    expect(cornerMatchesId({ index: 3, label: "T2/4" }, 4)).toBe(true);
    expect(cornerMatchesId({ index: 1, label: "T1" }, 2)).toBe(false);
    expect(cornerMatchesId({ index: 1, label: "T1" }, 1)).toBe(true);
  });
});

describe("lapCornersFromSegments", () => {
  test("keeps separate official iRacing turn labels and scales fractions to lap metres", () => {
    const segments: NamedSegment[] = [
      { type: "straight", name: "S1", startFrac: 0, endFrac: 0.2 },
      { type: "corner", name: "T1", number: 1, startFrac: 0.2, endFrac: 0.3 },
      { type: "corner", name: "T2", number: 2, startFrac: 0.3, endFrac: 0.5 },
      { type: "straight", name: "S2", startFrac: 0.5, endFrac: 0.6 },
      { type: "corner", name: "T3", number: 3, startFrac: 0.6, endFrac: 0.75 },
      { type: "corner", name: "T4", number: 4, startFrac: 0.75, endFrac: 0.9 },
    ];

    expect(lapCornersFromSegments(segments, "iracing", [packet(2_000), packet(3_000)])).toEqual([
      { index: 0, label: "T1", distanceStart: 200, distanceEnd: 300 },
      { index: 1, label: "T2", distanceStart: 300, distanceEnd: 500 },
      { index: 2, label: "T3", distanceStart: 600, distanceEnd: 750 },
      { index: 3, label: "T4", distanceStart: 750, distanceEnd: 900 },
    ]);
  });

  test("uses detector-style numbering when segments have no official numbers", () => {
    const segments: NamedSegment[] = [
      { type: "corner", name: "Hairpin", startFrac: 0.1, endFrac: 0.2 },
      { type: "corner", name: "Esses", startFrac: 0.4, endFrac: 0.6 },
    ];

    expect(lapCornersFromSegments(segments, "iracing", [packet(0), packet(500)]).map((corner) => corner.label)).toEqual(["T1", "T2"]);
  });

  test("returns no segment corners without a usable lap distance", () => {
    const segments: NamedSegment[] = [
      { type: "corner", name: "T1", number: 1, startFrac: 0.1, endFrac: 0.2 },
    ];

    expect(lapCornersFromSegments(segments, "iracing", [packet(100), packet(100)])).toEqual([]);
  });

  describe("laps recorded only in part", () => {
    const segments: NamedSegment[] = [
      { type: "corner", name: "One", startFrac: 0.05, endFrac: 0.15 },
      { type: "corner", name: "Two", startFrac: 0.3, endFrac: 0.4 },
      { type: "corner", name: "Three", startFrac: 0.85, endFrac: 0.95 },
    ];
    const f1 = (from: number, to: number) => Array.from({ length: (to - from) / 10 + 1 }, (_, index): TelemetryPacket =>
      ({ ...packet(from + index * 10), gameId: "f1-2025", f1: { trackLength: 1_000 } as TelemetryPacket["f1"] }));
    const placed = (from: number, to: number) => lapCornersFromSegments(segments, "f1-2025", f1(from, to)).map(({ index, label, distanceStart, distanceEnd }) => [index, label, Math.round(distanceStart), Math.round(distanceEnd)]);

    test("a late start keeps corner numbers, counts from the first packet and drops the corner it missed", () => {
      expect(placed(100, 1_000)).toEqual([[1, "T2", 200, 300], [2, "T3", 750, 850]]);
    });

    test("an early end drops the corner that was not reached", () => {
      expect(placed(0, 900)).toEqual([[0, "T1", 50, 150], [1, "T2", 300, 400]]);
    });

    test("a complete lap is unchanged", () => {
      expect(placed(0, 1_000)).toEqual([[0, "T1", 50, 150], [1, "T2", 300, 400], [2, "T3", 850, 950]]);
    });

    test("a game without its own lap fraction still uses the recorded distance", () => {
      const corners = lapCornersFromSegments(segments, "acc", [packet(100), packet(1_100)]);
      expect(corners[1]).toMatchObject({ label: "T2", distanceStart: 300, distanceEnd: 400 });
    });
  });
});
