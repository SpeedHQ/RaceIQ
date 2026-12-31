import { describe, expect, test } from "bun:test";
import type { LogbookVisit } from "@raceiq/shared/racing/laps/logbook";
import { bestVisit, daysAgo, distanceKm, groupVenues, groupVisits, paceGeometry, paceSeries, similarVenues, undrivenVenues } from "../../src/components/logbook/derive";
import { outlineGeometry, trackCorners } from "../../src/components/logbook/track-geometry";

type Lap = [time: number, valid?: boolean];

function visit(sessionId: number, createdAt: string, trackId: string, carId: string, laps: Lap[]): LogbookVisit {
  return { sessionId, trackId, carId, createdAt, laps: laps.map(([time, valid = true], index) => ({ id: sessionId * 100 + index, time, valid })) };
}

const FIRST = visit(1, "2026-05-01T10:00:00.000Z", "spa", "gt3", [[140], [138.5]]);
const SLOWER = visit(2, "2026-05-02T10:00:00.000Z", "spa", "gt3", [[139]]);
const OTHER_CAR = visit(3, "2026-05-03T10:00:00.000Z", "spa", "lmp2", [[120]]);
const RECORD = visit(4, "2026-05-04T10:00:00.000Z", "spa", "gt3", [[130, false], [137.25], [141]]);
const ELSEWHERE = visit(5, "2026-05-03T18:00:00.000Z", "monza", "gt3", [[100, false]]);
const LEFT_RUNNING = visit(7, "2026-05-05T10:00:00.000Z", "monza", "gt3", [[13_208], [90]]);
const NEWEST_FIRST = [RECORD, ELSEWHERE, OTHER_CAR, SLOWER, FIRST];

describe("logbook visits", () => {
  test("groups by time driven, whatever order the visits arrive in, and leaves out a lap left running", () => {
    const groups = groupVisits([FIRST, OTHER_CAR, RECORD, ELSEWHERE, SLOWER, LEFT_RUNNING], "trackId");
    expect(groups.map(({ id, lapCount, drivenSeconds, visits }) => ({ id, lapCount, drivenSeconds, sessions: visits.map(({ sessionId }) => sessionId) }))).toEqual([
      { id: "spa", lapCount: 7, drivenSeconds: 945.75, sessions: [4, 3, 2, 1] },
      { id: "monza", lapCount: 3, drivenSeconds: 190, sessions: [7, 5] },
    ]);
  });

  test("measures the gain against earlier visits in the same car and ignores invalid laps", () => {
    const best = bestVisit(NEWEST_FIRST, "spa", "gt3");
    expect(best?.lap.id).toBe(401);
    expect(best?.gain).toBeCloseTo(1.25);
  });

  test("a best set on the first visit has no gain, even after slower visits", () => {
    expect(bestVisit([SLOWER, FIRST], "spa", "gt3")).toMatchObject({ visit: { sessionId: 1 }, gain: null });
  });

  test("an equalled best stays with the earlier visit", () => {
    const equalled = visit(6, "2026-05-05T10:00:00.000Z", "spa", "gt3", [[137.25]]);
    expect(bestVisit([equalled, ...NEWEST_FIRST], "spa", "gt3")?.visit.sessionId).toBe(4);
  });

  test("a combination with invalid laps only has no best", () => {
    expect(bestVisit(NEWEST_FIRST, "monza", "gt3")).toBeNull();
  });

  test("distance needs the length of every driven track", () => {
    const lengths: Record<string, number> = { spa: 7 };
    expect(distanceKm([RECORD, SLOWER], (id) => lengths[id])).toBe(28);
    expect(distanceKm(NEWEST_FIRST, (id) => lengths[id])).toBeNull();
  });

  test("counts calendar days, not elapsed hours", () => {
    expect(daysAgo(new Date(2026, 4, 1, 23, 50).toISOString(), new Date(2026, 4, 2, 0, 10))).toBe(1);
    expect(daysAgo(new Date(2026, 4, 2, 0, 10).toISOString(), new Date(2026, 4, 2, 23, 50))).toBe(0);
  });

  test("pace runs oldest to newest and marks the best valid lap", () => {
    const series = paceSeries([RECORD, SLOWER]);
    expect(series).toEqual({ times: [139, 130, 137.25, 141], cuts: [1], bestIndex: 2 });
    const { points, best } = paceGeometry(series, 460, 110);
    expect(points[1].y).toBeGreaterThan(points[3].y);
    expect(best).toEqual(points[2]);
  });

  test("a single lap draws at finite coordinates", () => {
    expect(paceGeometry(paceSeries([SLOWER]), 460, 110).points).toEqual([{ x: 230, y: 55 }]);
  });
});

function layout(id: string, name: string, variant: string, lengthKm: number, cornerCount: number | null) {
  return { id, name, variant, location: "", country: "", lengthKm, cornerCount };
}

describe("logbook venues", () => {
  const spa = layout("spa", "Spa", "GP", 7, 20);
  const venues = groupVenues([
    spa,
    layout("spa-short", "Spa", "Short", 4, 10),
    layout("suzuka-reverse", "Suzuka", "Reverse Full", 6, 18),
    layout("suzuka", "Suzuka", "Full", 5.8, 18),
    layout("suzuka-east", "Suzuka", "East", 2.2, 7),
    layout("unmapped", "Mount Panorama", "Full", 6.9, null),
    layout("oval", "Oval", "Tri-oval", 4, 3),
  ]);

  test("the main layout is the longest one that is not reversed", () => {
    expect(venues.find(({ name }) => name === "Suzuka")?.main.id).toBe("suzuka");
  });

  test("driving any layout makes the venue known", () => {
    const names = undrivenVenues(venues, [visit(1, "2026-05-01T10:00:00.000Z", "spa-short", "gt3", [[100]])]).map(({ name }) => name);
    expect(names).toEqual(["Mount Panorama", "Oval", "Suzuka"]);
  });

  test("similar venues need mapped corners and rank by length and corner density", () => {
    const candidates = venues.filter(({ name }) => name !== "Spa");
    expect(similarVenues(spa, candidates).map(({ name }) => name)).toEqual(["Suzuka", "Oval"]);
    expect(similarVenues({ ...spa, cornerCount: null }, candidates)).toEqual([]);
  });
});

test("a square lap driven clockwise on screen turns right and labels its corners outside", () => {
  const side = Array.from({ length: 21 }, (_, step) => step / 20);
  const outline = [
    ...side.map((at) => ({ x: at, z: 0 })),
    ...side.map((at) => ({ x: 1, z: at })),
    ...side.map((at) => ({ x: 1 - at, z: 1 })),
    ...side.map((at) => ({ x: 0, z: 1 - at })),
  ];
  const [corner] = trackCorners(outlineGeometry(outline)!, [
    { type: "straight", name: "S1", startFrac: 0, endFrac: 0.2 },
    { type: "corner", name: "Turn", number: 3, startFrac: 0.2, endFrac: 0.29 },
  ]);
  expect(corner).toMatchObject({ label: "3", right: true });
  expect(corner.outY).toBeCloseTo(-1);
  const [reversed] = trackCorners(outlineGeometry(outline.toReversed())!, [{ type: "corner", name: "Turn", startFrac: 0.2, endFrac: 0.29 }]);
  expect(reversed.right).toBe(false);
});
