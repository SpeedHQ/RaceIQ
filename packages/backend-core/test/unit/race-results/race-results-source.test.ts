import { describe, expect, test } from "bun:test";
import { extractRaceSource } from "@raceiq/backend-core/race-results/source";
import { deriveRaceResult } from "@raceiq/backend-core/race-results/derive";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

const packet = (overrides: Partial<TelemetryPacket> = {}): TelemetryPacket => ({
  gameId: "acc",
  IsRaceOn: 1,
  TimestampMS: 1,
  CurrentRaceTime: 10,
  LapNumber: 4,
  RacePosition: 2,
  BestLap: 90,
  ...overrides,
} as TelemetryPacket);

type Shown = [penalty: TelemetryPacket["screenPenalty"], seconds: number, lap?: number];
const time = (seconds: number) => ({ kind: "time" as const, seconds });
/** Ten frames a second with what the screen showed for so many seconds. */
function screen(...shown: Shown[]): TelemetryPacket[] {
  let frames = 0;
  return shown.flatMap(([screenPenalty, seconds, LapNumber = 4]) => Array.from({ length: seconds * 10 }, () =>
    packet({ gameId: "fm-2023", LapNumber, screenPenalty, screenTireCompound: "hard", TimestampMS: frames++ * 100 })));
}
const added = (...shown: Shown[]) => deriveRaceResult(extractRaceSource("fm-2023", screen(...shown))).events.map(({ lapNumber, source }) => [lapNumber, source.penaltyTime]);

describe("race result source extraction", () => {
  test("a penalty is stored when the game's clock starts again while it is new", () => {
    const frames = screen([null, 10], [time(5), 20], [null, 20]).map((frame) => ({ ...frame, TimestampMS: (frame.TimestampMS + 2 ** 32 - 13_000) % 2 ** 32 }));
    expect(extractRaceSource("fm-2023", frames).penalties?.map(({ source }) => source.penaltyTime)).toEqual([5]);
  });

  test("a penalty on Forza's first lap, which is number 0, comes before the laps after it", () => {
    const frame = (LapNumber: number, seconds: number) => packet({ gameId: "fm-2023", LapNumber, screenPenalty: { kind: "time", seconds } });
    const { events } = deriveRaceResult(extractRaceSource("fm-2023", [frame(0, 0.5), frame(0, 2.5), frame(1, 3)]));
    expect(events.map(({ lapNumber, source }) => [lapNumber, source.penaltyTime])).toEqual([[0, 0.5], [0, 2], [1, 0.5]]);
  });

  test("a penalty on Forza's screen counts only when it goes up, not when it is served or unreadable in between, as in a pause", () => {
    const distance = (value: number) => ({ kind: "distance" as const, value, unit: "mi" as const });
    const { events, tyreStrategy } = deriveRaceResult(extractRaceSource("fm-2023", screen(
      [undefined, 10], [null, 10], [time(2), 10], [undefined, 10], [time(2), 10], [time(1), 10], [time(3), 10, 5], [null, 10],
      [distance(0.25), 10, 6], [distance(0.1), 10, 6], [undefined, 10, 7], [distance(0.1), 10, 7], [distance(0.6), 10, 7], [distance(0.5), 10, 8],
    )));
    expect(events.map(({ eventType, lapNumber, source: from }) => [eventType, lapNumber, from.penaltyType, from.penaltyDistance ?? from.penaltyTime])).toEqual([
      ["penalty", 4, "time", 2], ["penalty", 5, "time", 2], ["penalty", 6, "distance", 0.25], ["penalty", 7, "distance", 0.5],
    ]);
    expect(tyreStrategy).toBe("hard");
    expect(extractRaceSource("fm-2023", screen([undefined, 10], [null, 10])).penalties).toEqual([]);
  });

  test.each<[string, Shown[], [number, number][]]>([
    ["a low misread", [[time(10), 20], [time(1), 5], [time(10), 20]], [[4, 10]]],
    ["a high misread", [[time(10), 20], [time(70), 5], [time(10), 20]], [[4, 10]]],
    ["a misread without a penalty before it", [[null, 20], [time(20), 5], [null, 20]], []],
    ["a missed penalty text", [[time(2), 20], [null, 5], [time(2), 20]], [[4, 2]]],
    ["a misread followed by the right value", [[null, 20], [time(20), 5], [time(2), 20]], [[4, 2]]],
  ])("one read of the screen does not change the stored penalties: %s", (_, shown, stored) => {
    expect(added(...shown)).toEqual(stored);
  });

  test("a screen penalty is stored with the lap where it first appeared, also when it grows at every read", () => {
    expect(added([null, 20, 2], [time(2), 3, 2], [time(2), 20, 3])).toEqual([[2, 2]]);
    expect(added([null, 20, 2], [time(2), 5, 2], [time(5), 5, 3], [time(7), 20, 4])).toEqual([[2, 2], [3, 3], [4, 2]]);
  });

  test("a screen penalty from just before the end of the session is kept", () => {
    expect(added([time(2), 20, 8], [time(5), 2, 9])).toEqual([[8, 2], [9, 3]]);
    expect(added([time(5), 20, 8], [time(1), 2, 9])).toEqual([[8, 5]]);
  });

  test("records ACC penalty changes once, resets after clearing, and preserves pit ordering", () => {
    const frame = (penalty: number, penaltyTime: number, pitStatus = "out") => packet({
      acc: { sessionType: "race", penalty, penaltyType: "stop-and-go-speeding", penaltyTime, pitStatus } as never,
    });
    const source = extractRaceSource("acc", [
      frame(0, 0), frame(7, 10), frame(7, 10), frame(7, 8),
      frame(7, 8, "in_pit"), frame(7, 10, "in_pit"),
      frame(0, 0), frame(7, 10), frame(7, 20),
    ]);
    const result = deriveRaceResult(source);
    expect(result.sessionType).toBe("race");
    expect(result.pitCount).toBe(1);
    expect(result.events.map((event) => event.eventType ?? "pit")).toEqual(["penalty", "pit", "penalty", "penalty"]);
    expect(result.events.filter((event) => event.eventType === "penalty").map(({ source: { penaltyTime, penaltyAdded } }) => [penaltyTime, penaltyAdded])).toEqual([[10, 10], [10, 10], [20, 10]]);
    expect(result.events[0]).toMatchObject({ lapNumber: 4, elapsedSeconds: 10, durationSeconds: null });
  });

  test("does not infer ACC penalties from flags or expose ACC-only penalties on AC Evo", () => {
    expect(extractRaceSource("acc", [packet({ acc: { flagStatus: "penalty" } as never })]).penalties).toEqual([]);
    expect(extractRaceSource("ac-evo", [packet({ gameId: "ac-evo", acc: { penalty: 7, penaltyTime: 10 } as never })]).penalties).toEqual([]);
  });

  test("extracts ACC pit transitions and explicit strategy values", () => {
    const result = extractRaceSource("acc", [
      packet({ acc: { pitStatus: "out", tireCompound: "dry", fuelPerLap: 2 } as never }),
      packet({ acc: { pitStatus: "pitlane", tireCompound: "dry", fuelPerLap: 2 } as never }),
      packet({ acc: { pitStatus: "out", tireCompound: "dry", fuelPerLap: 2 } as never }),
    ]);
    expect(result.pitEvents).toHaveLength(1);
    expect(result.pitEvents?.[0]?.service).toBe("unknown");
    expect(result.tyreStrategy).toBe("dry");
  });
  test("does not count a capture that starts in the pits as a pit stop", () => {
    const lmu = (inPits: boolean, LapNumber: number) => packet({ gameId: "lmu", LapNumber, lmu: { inPits } as never });
    const result = extractRaceSource("lmu", [lmu(true, 1), lmu(true, 1), lmu(false, 1), lmu(false, 2), lmu(true, 2), lmu(false, 3)]);
    expect(result.pitEvents?.map((event) => event.lapNumber)).toEqual([2]);
  });
  test("derives DNF and retired classifications from F1 result status", () => {
    const dnf = extractRaceSource("f1-2025", [
      packet({ gameId: "f1-2025", f1: { sessionType: "race", resultStatus: 4 } as never }),
    ]);
    const retired = extractRaceSource("f1-2025", [
      packet({ gameId: "f1-2025", f1: { sessionType: "race", resultStatus: 7 } as never }),
    ]);
    expect(dnf.classification).toBe("dnf");
    expect(retired.classification).toBe("retired");
  });

  test("preserves disqualified and not-classified F1 statuses", () => {
    const disqualified = extractRaceSource("f1-2025", [
      packet({ gameId: "f1-2025", f1: { sessionType: "race", resultStatus: 5, resultSource: "final-classification" } as never }),
    ]);
    const notClassified = extractRaceSource("f1-2025", [
      packet({ gameId: "f1-2025", f1: { sessionType: "race", resultStatus: 6, resultSource: "final-classification" } as never }),
    ]);
    expect(disqualified.classification).toBe("disqualified");
    expect(disqualified.evidence.fieldStatus.classification).toBe("direct");
    expect(notClassified.classification).toBe("not-classified");
  });

  test("authoritative final classification supersedes provisional lap status", () => {
    const result = extractRaceSource("f1-2025", [
      packet({
        gameId: "f1-2025",
        f1: { sessionType: "race", resultStatus: 4, resultSource: "lap-data" } as never,
      }),
      packet({
        gameId: "f1-2025",
        RacePosition: 1,
        f1: { sessionType: "race", resultStatus: 3, resultSource: "final-classification" } as never,
      }),
    ]);

    expect(result.classification).toBe("finished");
    expect(result.finishingPosition).toBe(1);
    expect(result.evidence.fieldStatus.classification).toBe("direct");
    expect(result.evidence.conflicts).toEqual([]);
    expect(result.claims?.map((claim) => [claim.authority, claim.value])).toEqual([
      ["simulator-live", "dnf"],
      ["simulator-final", "finished"],
    ]);
    expect(result.claims?.every((claim) =>
      claim.claimId === "race-result.classification" &&
      claim.entityId === "f1-2025:player" &&
      claim.kind === "deterministic" &&
      claim.valid &&
      claim.applicable &&
      claim.validated &&
      claim.provenance === result.provenance
    )).toBe(true);
    expect(result.provenance.authorityPolicyId).toBe("race-result-outcome-authority");
    const derived = deriveRaceResult(result);
    expect(derived.classification).toBe("finished");
    expect(derived.outcomeStatus).toBe("confirmed");
    expect(derived.evidence.decisions?.classification.alternatives.map((alternative) => alternative.value)).toEqual(["finished", "dnf"]);
  });

  test("later lap data does not replace the final position, grid slot or classification", () => {
    const f1Packet = (RacePosition: number, f1: Record<string, unknown>) =>
      packet({ gameId: "f1-2025", RacePosition, f1: { sessionType: "race", ...f1 } as never });
    const result = extractRaceSource("f1-2025", [
      f1Packet(5, { gridPosition: 7 }),
      f1Packet(2, { gridPosition: 3, resultStatus: 3, resultSource: "final-classification", resultReason: 0 }),
      f1Packet(4, { gridPosition: 6, resultStatus: 4, resultSource: "lap-data" }),
    ]);
    expect(result).toMatchObject({ classification: "finished", finishingPosition: 2, qualifyingPosition: 3 });
    expect(result.evidence.fieldStatus).toMatchObject({
      classification: "direct", finishingPosition: "direct", qualifyingPosition: "direct",
    });
  });

  test("keeps the last known grid slot when F1 stops reporting it", () => {
    const result = extractRaceSource("f1-2025", [
      packet({ gameId: "f1-2025", f1: { sessionType: "race", gridPosition: 7 } as never }),
      packet({ gameId: "f1-2025", f1: { sessionType: "race", gridPosition: 0 } as never }),
      packet({ gameId: "f1-2025" }),
    ]);
    expect(result.qualifyingPosition).toBe(7);
    expect(result.evidence.fieldStatus.qualifyingPosition).toBe("simplified");
  });

  test.each([
    { name: "faster than the grid", bestLaps: [0, 92, 91], expected: true },
    { name: "slower than the grid", bestLaps: [91, 89, 0], expected: false },
    { name: "no timed grid laps", bestLaps: [0, 0], expected: null },
  ])("compares the player's best lap with the F1 grid: $name", ({ bestLaps, expected }) => {
    const grid = bestLaps.map((bestLapTime) => ({ bestLapTime }));
    const result = extractRaceSource("f1-2025", [
      packet({ gameId: "f1-2025", BestLap: 90, f1: { sessionType: "race", grid } as never }),
    ]);
    expect(result.isFastestLap).toBe(expected);
  });

  test.each([
    { name: "ACC over the AC Evo channel", gameId: "acc", channels: { acc: { sessionType: "race", acEvo: { sessionType: "cruise" } } }, expected: "race" },
    { name: "AC Evo channel when ACC is unknown", gameId: "acc", channels: { acc: { sessionType: "unknown", acEvo: { sessionType: "cruise" } } }, expected: "cruise" },
    { name: "AC Evo ignores the ACC field", gameId: "ac-evo", channels: { acc: { sessionType: "race", acEvo: { sessionType: "hot_stint" } } }, expected: "hot_stint" },
    { name: "LMU", gameId: "lmu", channels: { lmu: { sessionType: "practice" } }, expected: "practice" },
  ] as const)("reads the session type from its game: $name", ({ gameId, channels, expected }) => {
    const result = extractRaceSource(gameId, [
      packet({ gameId, ...channels } as never),
      packet({ gameId, acc: { sessionType: "unknown" }, lmu: { sessionType: "unknown" } } as never),
    ]);
    expect(result.sessionType).toBe(expected);
  });

  test("reports conflicting F1 session types once, ignoring case", () => {
    const result = extractRaceSource("f1-2025", ["race", "Race", "unknown", "qualifying"].map((sessionType) =>
      packet({ gameId: "f1-2025", f1: { sessionType } as never })));
    expect(result.sessionType).toBe("qualifying");
    expect(result.evidence.conflicts).toEqual(["session-type:Race|qualifying"]);
  });

  test("keeps the first valid tyre and fuel strategy values", () => {
    const frame = (tireCompound: string, fuelPerLap: number) => packet({ acc: { tireCompound, fuelPerLap } as never });
    const result = extractRaceSource("acc", [frame("", 0), frame("dry", Number.NaN), frame("wet", 2.5), frame("wet", 3)]);
    expect(result.tyreStrategy).toBe("dry");
    expect(result.fuelStrategy).toEqual({ fuelPerLap: 2.5 });
  });

  test("consolidates position changes at lap boundaries", () => {
    const result = extractRaceSource("f1-2025", [
      packet({ gameId: "f1-2025", LapNumber: 1, RacePosition: 5 }),
      packet({ gameId: "f1-2025", LapNumber: 1, RacePosition: 4 }),
      packet({ gameId: "f1-2025", LapNumber: 2, RacePosition: 4 }),
      packet({ gameId: "f1-2025", LapNumber: 2, RacePosition: 2 }),
      packet({ gameId: "f1-2025", LapNumber: 3, RacePosition: 3 }),
    ]);
    expect(result.positionChanges).toMatchObject([
      { lapNumber: 2, positionBefore: 4, positionAfter: 2 },
      { lapNumber: 3, positionBefore: 2, positionAfter: 3 },
    ]);
  });

  test("does not invent pit ledger for Forza", () => {
    expect(extractRaceSource("fm-2023", [packet({ gameId: "fm-2023" })]).pitEvents).toBeUndefined();
  });
});
