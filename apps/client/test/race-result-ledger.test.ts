import { describe, expect, test } from "bun:test";
import { buildRaceResultTimeline, formatService } from "../src/components/race-results/RaceResultLedger";
const result = {
  id: 1,
  sessionId: 7,
  gameId: "f1-2025",
  processorVersion: "race-result-v1",
  sessionType: "race",
  classification: "finished",
  finishingPosition: 2,
  isPodium: true,
  isFastestLap: false,
  gridPosition: 1,
  qualifyingPosition: 5,
  tyreStrategy: null,
  fuelStrategy: null,
  provenance: null,
  reasons: [],
  events: [
    {
      sequence: 1,
      lapNumber: 12,
      elapsedSeconds: 900,
      durationSeconds: 22.4,
      service: "tyres",
      tyreChange: { to: "soft" },
      fuelAdded: null,
      fuelBefore: null,
      fuelAfter: null,
      linkage: "linked",
      source: null,
    },
  ],
} as const;

describe("race result timeline", () => {
  test("inserts in-laps as pits in lap order without duplicating recorded stops", () => {
    const timeline = buildRaceResultTimeline(result, [
      { id: 3, lapNumber: 15, classification: "in_lap" },
      { id: 2, lapNumber: 12, classification: "in_lap" },
      { id: 1, lapNumber: 4, classification: "in_lap" },
      { id: 4, lapNumber: 5, classification: "out_lap" },
      { id: 5, lapNumber: 6, classification: "reset" },
    ]);
    expect(timeline.map((node) => node.kind)).toEqual(["qualifying", "start", "pit", "pit", "pit", "finish"]);
    expect(timeline.filter((node) => node.kind === "pit")).toEqual([
      expect.objectContaining({ lapNumber: 4, service: "unknown", durationSeconds: null }),
      expect.objectContaining({ lapNumber: 12, service: "tyres", durationSeconds: 22.4 }),
      expect.objectContaining({ lapNumber: 15, service: "unknown", durationSeconds: null }),
    ]);
  });

  test("shows in-lap pits without a native result, without inventing a finish", () => {
    expect(buildRaceResultTimeline(null, [
      { id: 1, lapNumber: 2, classification: "in_lap" },
    ])).toEqual([
      { kind: "start", position: null },
      { kind: "pit", sequence: -1, lapNumber: 2, service: "unknown", durationSeconds: null, tyreChange: null, fuelAdded: null },
    ]);
    expect(buildRaceResultTimeline(null, [{ id: 1, lapNumber: 1, classification: null }])).toEqual([]);
  });

  test("hides stale LMU practice positions while retaining pit activity", () => {
    const timeline = buildRaceResultTimeline({
      ...result, gameId: "lmu", sessionType: "practice",
      events: [
        { ...result.events[0], eventType: "position-change", sequence: 1, positionAfter: 2 },
        { ...result.events[0], sequence: 2 },
      ],
    });
    expect(timeline.map((node) => node.kind)).toEqual(["start", "pit", "finish"]);
    expect(timeline[0]).toMatchObject({ position: null });
    expect(timeline[2]).toMatchObject({ finishingPosition: null });
  });


  test("places qualifying before start, race events, and finish", () => {
    const timeline = buildRaceResultTimeline(result);
    expect(timeline.map((node) => node.kind)).toEqual(["qualifying", "start", "pit", "finish"]);
    expect(timeline[0]).toMatchObject({ kind: "qualifying", position: 5 });
    expect(timeline[1]).toMatchObject({ kind: "start", position: 1 });
    expect(timeline[2]).toMatchObject({ lapNumber: 12, service: "tyres" });
    expect(timeline[3]).not.toHaveProperty("qualifyingPosition");
  });

  test("shows F1 grid position as start, separate from qualifying result", () => {
    const timeline = buildRaceResultTimeline({ ...result, finishingPosition: 3, qualifyingPosition: 3, gridPosition: 1, events: [] });
    expect(timeline.map((node) => node.kind)).toEqual(["qualifying", "start", "finish"]);
    expect(timeline[0]).toMatchObject({ kind: "qualifying", position: 3 });
    expect(timeline[1]).toMatchObject({ kind: "start", position: 1 });
    expect(timeline[2]).toMatchObject({ kind: "finish", finishingPosition: 3 });
  });

  test("does not call grid position a qualifying result when qualifying rank is unavailable", () => {
    const timeline = buildRaceResultTimeline({ ...result, gridPosition: 1, qualifyingPosition: null, events: [] });
    expect(timeline.map((node) => node.kind)).toEqual(["start", "finish"]);
    expect(timeline[0]).toMatchObject({ kind: "start", position: 1 });
  });

  test("places penalty event in sequence without treating it as a pit stop", () => {
    const timeline = buildRaceResultTimeline({
      ...result,
      events: [
        { ...result.events[0], eventType: "penalty", sequence: 2, lapNumber: 8, service: "unknown", source: { penalty: 2, penaltyType: "drive-through", penaltyTime: 30 } },
        { ...result.events[0], eventType: "position-change", sequence: 1, service: "unknown", positionBefore: 5, positionAfter: 4 },
        { ...result.events[0], sequence: 3 },
      ],
    });
    expect(timeline.map((node) => node.kind)).toEqual(["qualifying", "start", "position", "penalty", "pit", "finish"]);
    expect(timeline[3]).toMatchObject({ kind: "penalty", sequence: 2, lapNumber: 8, penaltyType: "drive through", penaltyTime: 30 });
  });


  test("keeps start and finish when no pit events exist", () => {
    expect(buildRaceResultTimeline({ ...result, events: [] }).map((node) => node.kind)).toEqual(["qualifying", "start", "finish"]);
  });

  test("omits qualifying when starting position is unknown", () => {
    const timeline = buildRaceResultTimeline({ ...result, gridPosition: null, qualifyingPosition: null, events: [] });
    expect(timeline.map((node) => node.kind)).toEqual(["start", "finish"]);
    expect(timeline[0]).toMatchObject({ kind: "start", position: null });
  });

  test("renders position-change events as position nodes", () => {
    const timeline = buildRaceResultTimeline({
      ...result,
      gridPosition: 5,
      events: [
        {
          ...result.events[0],
          eventType: "position-change",
          service: "unknown",
          lapNumber: 4,
          positionBefore: 5,
          positionAfter: 3,
        },
      ],
    });
    expect(timeline[2]).toMatchObject({ kind: "position", lapNumber: 4, direction: "up", position: 3 });
  });

  test("uses the observed previous position when the grid is unknown", () => {
    const timeline = buildRaceResultTimeline({
      ...result, gridPosition: null, qualifyingPosition: 5,
      events: [{ ...result.events[0], eventType: "position-change", positionBefore: 2, positionAfter: 3 }],
    });
    expect(timeline[2]).toMatchObject({ kind: "position", direction: "down", position: 3 });
  });

  test("measures position changes from grid rather than qualifying result", () => {
    const timeline = buildRaceResultTimeline({
      ...result,
      qualifyingPosition: 3,
      gridPosition: 1,
      events: [
        {
          ...result.events[0],
          eventType: "position-change",
          service: "unknown",
          lapNumber: 4,
          positionBefore: 2,
          positionAfter: 3,
        },
      ],
    });
    expect(timeline.map((node) => node.kind)).toEqual(["qualifying", "start", "position", "finish"]);
    expect(timeline[2]).toMatchObject({ kind: "position", direction: "down", position: 3 });
  });
  test("omits null optional event values", () => {
    const [pit] = buildRaceResultTimeline({ ...result, events: [{ ...result.events[0], lapNumber: null, durationSeconds: null, tyreChange: null }] }).filter((node) => node.kind === "pit");
    expect(pit).toMatchObject({ lapNumber: null, durationSeconds: null, tyreChange: null });
  });
  test("labels unknown pit service as Pit", () => {
    expect(formatService("unknown")).toBe("Pit");
  });
});
