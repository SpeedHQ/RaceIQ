import { describe, expect, test } from "bun:test";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { buildSessionRows, filterSessionRows, sortSessionRows, type SessionRow } from "@raceiq/sessions-page/ui";
import { validateSessionsSearch } from "@raceiq/sessions-page/contracts";
import { lapRecordKey, trackRecords } from "../../ui/events";

const names = { trackNames: { 1: "Silverstone", eifel: "Eifel Freeroam" }, carNames: { 2: "Porsche" } };
const ready = { state: "ready", stage: null, error: null } as const;

const sessions: SessionMeta[] = [
  { id: 1, trackId: "1", carId: "2", createdAt: "2026-01-01", ownership: "mine", source: "motec", isFavorite: true, processing: ready },
  { id: 2, trackId: "1", carId: "2", createdAt: "2026-01-02", ownership: "others", source: undefined, processing: ready },
];
const ids = (rows: SessionRow[]) => rows.map((row) => row.kind === "session" ? `session-${row.session.id}` : `run-${row.lap.id}`);
const sessionRows = buildSessionRows(sessions, new Map());

describe("sessions ownership tabs", () => {
  test("filters by persisted ownership rather than source", () => {
    expect(ids(filterSessionRows(sessionRows, "", "mine", names))).toEqual(["session-1"]);
    expect(ids(filterSessionRows(sessionRows, "", "others", names))).toEqual(["session-2"]);
  });

  test("keeps search filtering within ownership tab", () => {
    expect(ids(filterSessionRows(sessionRows, "silverstone", "others", names))).toEqual(["session-2"]);
  });
});

test("filters favourite sessions within ownership tab", () => {
  expect(ids(filterSessionRows(sessionRows, "", "mine", names, true))).toEqual(["session-1"]);
  expect(filterSessionRows(sessionRows, "", "others", names, true)).toEqual([]);
});

describe("AC EVO free-roam runs", () => {
  const freeRoam: SessionMeta = { id: 3, trackId: "eifel", carId: "2", createdAt: "2026-01-03 10:00:00", sessionType: "cruise", freeRoam: true, processing: ready };
  const lap = (id: number, minute: number, overrides: Partial<LapMeta>): LapMeta => ({
    id, sessionId: 3, lapNumber: id, lapTime: 120 + id, isValid: true, classification: null, createdAt: `2026-01-03 10:${minute}:00`,
    carId: "2", trackId: "eifel", processing: ready, ...overrides,
  });
  const timeAttack = lap(31, 10, { freeRoamRun: { kind: "time-attack", map: "eifel", routeId: "ta_adenau_downhill", routeName: "Adenau Bergab", checkpointsMs: [] }, isFavorite: true });
  const sprint = lap(32, 20, { freeRoamRun: { kind: "sprint-race", map: "eifel", routeId: "sr_adenau", routeName: "Adenau Rennen", checkpointsMs: [] }, isValid: false, invalidReason: "car reset" });
  const attempt = lap(33, 30, { isValid: false, invalidReason: "car reset" });
  const rows = buildSessionRows([...sessions, freeRoam], new Map([[3, [timeAttack, sprint, attempt]]]));

  test("a free-roam visit lists each of its laps as its own run row, not one session", () => {
    expect(ids(filterSessionRows(rows, "", "mine", names))).toEqual(["session-1", "run-31", "run-32", "run-33"]);
  });

  test("a visit whose laps are not loaded stays one session row", () => {
    expect(ids(buildSessionRows([freeRoam], new Map()))).toEqual(["session-3"]);
  });

  test("the activity filter keeps circuits, Time Attack runs or sprint runs; an attempt with no route shows under All only", () => {
    expect(ids(filterSessionRows(rows, "", "mine", names, false, "circuits"))).toEqual(["session-1"]);
    expect(ids(filterSessionRows(rows, "", "mine", names, false, "time-attack"))).toEqual(["run-31"]);
    expect(ids(filterSessionRows(rows, "", "mine", names, false, "sprint-race"))).toEqual(["run-32"]);
  });

  test("records are kept per route, and an attempt with no route is compared with none", () => {
    const other = lap(34, 40, { lapTime: 60, freeRoamRun: { ...timeAttack.freeRoamRun!, routeId: "ta_other" } });
    const records = trackRecords([timeAttack, other, attempt]);
    expect(records.get(lapRecordKey(timeAttack, freeRoam)!)).toBe(151);
    expect(records.get(lapRecordKey(other, freeRoam)!)).toBe(60);
    expect(lapRecordKey(attempt, freeRoam)).toBeUndefined();
  });

  test("search matches a run's route name, and the favourite filter uses the run's own lap flag", () => {
    expect(ids(filterSessionRows(rows, "rennen", "mine", names))).toEqual(["run-32"]);
    expect(ids(filterSessionRows(rows, "", "mine", names, true))).toEqual(["session-1", "run-31"]);
  });

  test("runs sort by their own date and time; an invalid run sorts after every timed one by best", () => {
    expect(ids(sortSessionRows(rows, "date", "desc", names)).slice(0, 3)).toEqual(["run-33", "run-32", "run-31"]);
    expect(ids(sortSessionRows(rows.filter((row) => row.kind === "run"), "best", "asc", names))).toEqual(["run-31", "run-32", "run-33"]);
  });
});

describe("sessions route search", () => {
  test("uses mine by default and maps legacy tabs to mine", () => {
    expect(validateSessionsSearch({})).toEqual({ tab: undefined });
    expect(validateSessionsSearch({ tab: "recorded" })).toEqual({ tab: "mine" });
    expect(validateSessionsSearch({ tab: "imported" })).toEqual({ tab: "mine" });
    expect(validateSessionsSearch({ tab: "others" })).toEqual({ tab: "others" });
  });

  test("keeps a known activity filter and drops anything else", () => {
    expect(validateSessionsSearch({ activity: "sprint-race" })).toEqual({ tab: undefined, activity: "sprint-race" });
    expect(validateSessionsSearch({ activity: "drift" })).toEqual({ tab: undefined });
  });

  const searchTexts: [string, unknown, string | undefined][] = [
    ["loses the spaces around it", "  silver stone ", "silver stone"],
    ["with only spaces is dropped", "   ", undefined],
    ["that is empty is dropped", "", undefined],
    ["that the router read as a number is kept", 42, "42"],
    ["that is neither text nor a number is dropped", { a: 1 }, undefined],
    ["that is huge is cut to 200 characters", "x".repeat(100_000), "x".repeat(200)],
    ["cut after a space has no trailing space", `${"x".repeat(199)}  y`, "x".repeat(199)],
    ["cut inside an emoji loses the whole emoji", `${"x".repeat(199)}🏁`, "x".repeat(199)],
  ];
  test.each(searchTexts)("search text %s", (_, q, expected) => {
    expect(validateSessionsSearch({ q }).q).toBe(expected);
    expect(validateSessionsSearch({ q: expected }).q).toBe(expected);
  });

  const favoriteValues: [unknown, true | undefined][] = [[true, true], ["true", true], [false, undefined], ["false", undefined], [1, undefined], ["1", undefined], ["yes", undefined]];
  test.each(favoriteValues)("favorites %p", (favorites, expected) => {
    expect(validateSessionsSearch({ favorites }).favorites).toBe(expected);
  });
});
