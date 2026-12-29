import { describe, expect, test } from "bun:test";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { analysisSession, buildSessionEvents, type SessionEvent } from "../../ui/events";

const ready = { state: "ready", stage: null, error: null } as const;
const start = Date.UTC(2026, 11, 23, 1, 0);
const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();

type LapInput = { n: number; time?: number; valid?: boolean; cut?: boolean };
type Input = { id: number; minute: number; type?: string; laps?: LapInput[]; lastLapMinute?: number } & Partial<SessionMeta>;

function build(inputs: Input[]): SessionEvent[] {
  const laps = new Map<number, LapMeta[]>();
  const sessions = inputs.map(({ minute, type, laps: lapInputs = [{ n: 1 }], lastLapMinute = minute, ...session }): SessionMeta => {
    laps.set(session.id, lapInputs.map((lap, index): LapMeta => ({
      id: session.id * 100 + index, sessionId: session.id, lapNumber: lap.n, lapTime: lap.time ?? 100, isValid: lap.valid ?? !lap.cut,
      invalidReason: lap.cut ? "incomplete" : undefined, classification: lap.cut ? null : "pace",
      createdAt: at(lastLapMinute), carId: "car", trackId: "track", processing: ready,
    })));
    return { carId: "car", trackId: "track", processing: ready, createdAt: at(minute), sessionType: type, ...session };
  });
  return buildSessionEvents(sessions, laps);
}
const shape = (events: SessionEvent[]) => events.map((event) => event.stages.map((stage) => [stage.kind, stage.runs.map((run) => run.sessions.map((session) => session.id))]));
const race = (count: number): LapInput[] => Array.from({ length: count }, (_, index) => ({ n: index + 1 }));

describe("buildSessionEvents", () => {
  test("joins practice, qualifying, warm-up and race", () => {
    expect(shape(build([
      { id: 1, minute: 0, type: "practice-1" }, { id: 2, minute: 10, type: "qualifying-1" },
      { id: 3, minute: 20, type: "warmup" }, { id: 4, minute: 30, type: "race" },
    ]))).toEqual([[["practice", [[1], [3]]], ["qualifying", [[2]]], ["race", [[4]]]]]);
  });

  test("starts a new event after a race with three completed laps, not two", () => {
    expect(build([{ id: 1, minute: 0, type: "race", laps: race(3) }, { id: 2, minute: 10, type: "race" }])).toHaveLength(2);
    expect(shape(build([{ id: 1, minute: 0, type: "race", laps: [...race(2), { n: 3, cut: true }] }, { id: 2, minute: 10, type: "race" }])))
      .toEqual([[["race", [[1], [2]]]]]);
  });

  test("joins reconnects into one run however long the race is", () => {
    expect(shape(build([
      { id: 1, minute: 0, type: "race", laps: race(4) }, { id: 2, minute: 5, type: "race", laps: [{ n: 4 }] },
      { id: 3, minute: 6, type: "race", laps: [{ n: 4 }, { n: 5 }] }, { id: 4, minute: 9, type: "race", laps: [{ n: 7 }] },
    ]))).toEqual([[["race", [[1, 2, 3, 4]]]]]);
  });

  test("measures the 30 minute gap from the last lap", () => {
    const second = (minute: number) => build([{ id: 1, minute: 0, lastLapMinute: 20, type: "practice" }, { id: 2, minute, type: "qualifying" }]);
    expect(second(50)).toHaveLength(1);
    expect(second(50.1)).toHaveLength(2);
  });

  test("splits on another car, another track or an earlier stage", () => {
    const first: Input = { id: 1, minute: 0, type: "qualifying" };
    expect(build([first, { id: 2, minute: 5, type: "race", carId: "other" }])).toHaveLength(2);
    expect(build([first, { id: 2, minute: 5, type: "race", trackId: "other" }])).toHaveLength(2);
    expect(build([first, { id: 2, minute: 5, type: "practice" }])).toHaveLength(2);
  });

  test("game event IDs override the time and stage rules", () => {
    expect(build([{ id: 1, minute: 0, type: "race", laps: race(5), sourceEventId: "a" }, { id: 2, minute: 300, type: "race", sourceEventId: "a" }])).toHaveLength(1);
    expect(build([{ id: 1, minute: 0, type: "practice", sourceEventId: "a" }, { id: 2, minute: 1, type: "race", sourceEventId: "b" }])).toHaveLength(2);
  });

  test("a recording without an event ID does not bridge two game events", () => {
    expect(build([
      { id: 1, minute: 0, type: "short-practice", sourceEventId: "a" }, { id: 2, minute: 1, type: "one-shot-qualifying" }, { id: 3, minute: 2, type: "race", sourceEventId: "b" },
    ]).map((event) => event.sessions.length)).toEqual([2, 1]);
  });

  test("does not treat a warm-up as a qualifying reconnect", () => {
    expect(shape(build([{ id: 1, minute: 0, type: "qualifying", laps: race(2) }, { id: 2, minute: 5, type: "warmup", laps: [{ n: 2 }] }])))
      .toEqual([[["practice", [[2]]], ["qualifying", [[1]]]]]);
  });

  test("driver corrections win, but a join never crosses tracks", () => {
    expect(build([{ id: 1, minute: 0, type: "practice" }, { id: 2, minute: 1, type: "race", eventBoundary: "start" }])).toHaveLength(2);
    const merged = build([{ id: 1, minute: 0, type: "race", laps: race(9), sourceEventId: "a" }, { id: 2, minute: 500, type: "practice", sourceEventId: "b", eventBoundary: "join" }]);
    expect(merged).toHaveLength(1);
    expect(build([{ id: 1, minute: 0, type: "race" }, { id: 2, minute: 1, type: "race", trackId: "other", eventBoundary: "join" }])).toHaveLength(2);
  });

  test("standalone sessions do not interrupt an event", () => {
    const events = build([
      { id: 1, minute: 0, type: "practice" }, { id: 2, minute: 1, type: "race", source: "motec" }, { id: 3, minute: 2 },
      { id: 4, minute: 3, type: "race", laps: [], lapCount: 0 }, { id: 5, minute: 4, type: "race", ownership: "others" }, { id: 6, minute: 5, type: "race" },
    ]);
    expect(events.map((event) => event.sessions.map((session) => session.id))).toEqual([[1, 6], [2], [3], [4], [5]]);
  });

  test("offers a merge only when the previous event is at the same track", () => {
    expect(build([{ id: 1, minute: 0, type: "race" }, { id: 2, minute: 90, type: "race" }, { id: 3, minute: 200, type: "race", trackId: "other" }])
      .map((event) => event.canMergeWithPrevious)).toEqual([false, true, false]);
  });

  test("orders equal timestamps by ID and shows the fastest run first", () => {
    const [event] = build([
      { id: 2, minute: 0, type: "qualifying", laps: [{ n: 1, time: 90 }] },
      { id: 1, minute: 0, type: "qualifying", laps: [{ n: 1, time: 95 }, { n: 2, time: 80, valid: false }] },
    ]);
    expect(event!.id).toBe(1);
    expect(event!.stages[0]!.bestRun.bestLapTime).toBe(90);
    expect(analysisSession(event!.stages[0]!.bestRun).id).toBe(2);
  });
});
