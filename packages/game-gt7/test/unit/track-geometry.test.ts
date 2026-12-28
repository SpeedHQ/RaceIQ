import { describe, expect, test } from "bun:test";
import { gt7TrackGeometry } from "../../src/track-geometry";
import { namedGT7Sections } from "../../src/named-reference-sections";
import { identifyGT7Track } from "@raceiq/game-gt7-metadata/tracks";

describe("GT7 captured reference geometry", () => {
  test("Autumn Ring West has a closed reference and estimated zones, not official turns or edges", () => {
    const outline = gt7TrackGeometry.outline("a0b68f")!;
    const reference = gt7TrackGeometry.referenceSegments!("a0b68f")!;
    expect(outline.length).toBeGreaterThan(300);
    expect(outline[0]).toEqual(outline.at(-1)!);
    expect(reference.totalDist).toBeGreaterThan(6100);
    expect(reference.totalDist).toBeLessThan(6400);
    const corners = reference.segments.filter((segment) => segment.type === "corner");
    expect(corners.length).toBeGreaterThan(10);
    expect(corners.every((segment) => segment.estimated && segment.number === undefined && segment.name.startsWith("Estimated zone "))).toBe(true);
    expect(reference.segments.every((segment) => segment.startFrac >= 0 && segment.endFrac <= 1)).toBe(true);
    expect(gt7TrackGeometry.boundaries("a0b68f")).toBeNull();
    expect(gt7TrackGeometry.raceLine("a0b68f")).toBeNull();
  });

  test("Tsukuba uses eight named sections without asserting official turn numbers", () => {
    const result = gt7TrackGeometry.referenceSegments!("f18da2")!;
    const corners = result.segments.filter((segment) => segment.type === "corner");
    expect(corners.map((segment) => segment.name)).toEqual([
      "First Corner", "S-Curve (left)", "S-Curve (right)", "First Hairpin",
      "Dunlop", "80R / 170R", "Second Hairpin", "Final Corner",
    ]);
    expect(corners.every((segment) => segment.estimated === true && segment.number === undefined)).toBe(true);
    expect(result.segments[0]!.startFrac).toBe(0);
    expect(result.segments.at(-1)!.endFrac).toBe(1);
    expect(result.segments.slice(1).every((segment, i) => segment.startFrac === result.segments[i]!.endFrac)).toBe(true);
    expect(result.segments.every((segment) => segment.endFrac > segment.startFrac)).toBe(true);
    expect(namedGT7Sections("f18da2", gt7TrackGeometry.outline("a0b68f")!)).toBeNull();
    expect(namedGT7Sections("f18da2", [...gt7TrackGeometry.outline("f18da2")!].reverse())).toBeNull();
  });

  test("reverse layout preserves lap origin and traverses in reverse", () => {
    const forward = gt7TrackGeometry.outline("a0b68f")!;
    const reverse = gt7TrackGeometry.outline("e6b22a")!;
    expect(reverse[0]).toEqual(forward[0]!);
    expect(reverse.slice(1, -1)).toEqual(forward.slice(1, -1).reverse());
    expect(reverse.at(-1)).toEqual(reverse[0]!);
    expect(gt7TrackGeometry.referenceSegments!("e6b22a")!.segments.length).toBeGreaterThan(0);
  });

  test("refuses missing, unknown and incomplete paths", () => {
    for (const id of ["unknown", "c7e77c", "d84128"]) {
      expect(gt7TrackGeometry.outline(id)).toBeNull();
      expect(gt7TrackGeometry.referenceSegments!(id)).toBeNull();
    }
    // Catalog entries without a path cannot be used for track recognition either.
    expect(identifyGT7Track({ lengthM: 2360, minX: 0, maxX: 1, minZ: 0, maxZ: 1, points: Array.from({ length: 20 }, () => [0, 0] as const) })).toBeNull();
  });
});
