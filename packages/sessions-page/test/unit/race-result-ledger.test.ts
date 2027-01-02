import { describe, expect, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { buildRaceResultTimeline, formatService, lapPenalties } from "../../ui/RaceResultLedger";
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
    expect(timeline[1]).toMatchObject({ kind: "start", position: 5 });
    expect(timeline[2]).toMatchObject({ lapNumber: 12, service: "tyres" });
    expect(timeline[3]).not.toHaveProperty("qualifyingPosition");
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
    expect(timeline[3]).toMatchObject({ kind: "penalty", sequence: 2, lapNumber: 8, penaltyType: "drive-through", penaltyTime: 30 });
  });

  const penalties = (...sources: Array<{ lapNumber: number } & Record<string, unknown>>) => lapPenalties({
    ...result,
    events: sources.map(({ lapNumber, ...source }, index) => ({ ...result.events[0], eventType: "penalty" as const, sequence: index + 1, lapNumber, service: "unknown" as const, source })),
  });
  const accTotal = { channel: "acc.penalty", penaltyType: "post-race-time" };

  test("an ACC running total counts once on a lap, with or without the added seconds", () => {
    expect(penalties({ ...accTotal, lapNumber: 3, penaltyTime: 10 }, { ...accTotal, lapNumber: 3, penaltyTime: 20 }).get(3)).toBe("+20s");
    expect(penalties({ ...accTotal, lapNumber: 3, penaltyTime: 10, penaltyAdded: 10 }, { ...accTotal, lapNumber: 3, penaltyTime: 20, penaltyAdded: 10 }).get(3)).toBe("+20s");
  });

  test("an ACC running total shows on each lap only what that lap added", () => {
    expect([...penalties({ ...accTotal, lapNumber: 3, penaltyTime: 10, penaltyAdded: 10 }, { ...accTotal, lapNumber: 4, penaltyTime: 20, penaltyAdded: 10 })]).toEqual([[3, "+10s"], [4, "+10s"]]);
  });

  test("penalties read from the screen add up on a lap", () => {
    const screenTime = { channel: "screen.penalty", penaltyType: "time", lapNumber: 3 };
    expect(penalties({ ...screenTime, penaltyTime: 10 }, { ...screenTime, penaltyTime: 20 }).get(3)).toBe("+30s");
  });

  test("a penalty without an amount shows its translated type, or the general name when the type is unknown", () => {
    const labels = penalties(
      { lapNumber: 1, penaltyType: "drive-through-pit-speeding" },
      { lapNumber: 2, penaltyType: "stop-and-go-20-cutting" },
      { lapNumber: 3, penaltyType: "some-new-type" },
      { lapNumber: 4 },
    );
    expect([...labels.values()]).toEqual([
      m.race_result_penalty_type_drive_through_pit_speeding(), m.race_result_penalty_type_stop_go_cutting({ seconds: 20 }), m.race_result_penalty(), m.race_result_penalty(),
    ]);
  });


  test("keeps start and finish when no pit events exist", () => {
    expect(buildRaceResultTimeline({ ...result, events: [] }).map((node) => node.kind)).toEqual(["qualifying", "start", "finish"]);
  });

  test("omits qualifying when starting position is unknown", () => {
    const timeline = buildRaceResultTimeline({ ...result, qualifyingPosition: null, events: [] });
    expect(timeline.map((node) => node.kind)).toEqual(["start", "finish"]);
    expect(timeline[0]).toMatchObject({ kind: "start", position: null });
  });

  test("renders position-change events as position nodes", () => {
    const timeline = buildRaceResultTimeline({
      ...result,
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

  test("does not show a false transition back to grid position", () => {
    const timeline = buildRaceResultTimeline({
      ...result,
      qualifyingPosition: 3,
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
    expect(timeline.map((node) => node.kind)).toEqual(["qualifying", "start", "finish"]);
  });
  test("omits null optional event values", () => {
    const [pit] = buildRaceResultTimeline({ ...result, events: [{ ...result.events[0], lapNumber: null, durationSeconds: null, tyreChange: null }] }).filter((node) => node.kind === "pit");
    expect(pit).toMatchObject({ lapNumber: null, durationSeconds: null, tyreChange: null });
  });
  test("labels unknown pit service as Pit", () => {
    expect(formatService("unknown")).toBe("Pit");
  });
});
