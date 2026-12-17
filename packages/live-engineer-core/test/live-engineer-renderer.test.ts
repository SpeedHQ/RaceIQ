import { expect, test } from "bun:test";
import { renderRaceEngineerEvent, renderLapTime, renderOpponentLapPace, renderOpponentPace, renderOpponentPaceText, renderPreviewLine } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { raceEngineerSource } from "@raceiq/live-engineer-core/race-engineer-triggers/contracts";

test("renders compound v3 pace and lap recipes", () => {
  const base = { relation: "within-class-pace" as const, scope: "class" as const, playerLapNumber: 1, playerLapTimeMs: 60_400, benchmarkLapTimeMs: 60_000, deltaMs: 400, benchmarkKind: "session-best" as const };
  expect(renderOpponentPaceText(base)).toBe("You are point four seconds from class pace.");
  expect(renderOpponentPace(base).segmentIds).toEqual(["pace.lead.you-are", "number.tenth.4", "pace.tail.seconds-from-class"]);
  expect(renderOpponentPaceText({ ...base, relation: "off-class-pace", scope: "overall", deltaMs: 900 })).toBe("Your lap was point nine seconds off overall pace.");
  expect(renderOpponentPace({ ...base, relation: "off-class-pace", scope: "overall", deltaMs: 900 }).segmentIds).toEqual(["lap.lead.your-lap-was", "number.tenth.9", "pace.tail.seconds-off-overall"]);
  expect(renderOpponentPace({ ...base, relation: "off-class-pace", scope: "overall", deltaMs: 900 }, { continuation: true }).segmentIds).toEqual(["number.tenth.9", "pace.tail.seconds-off-overall"]);
  expect(renderOpponentPaceText({ ...base, relation: "fastest-in-class", scope: "overall", deltaMs: -100 })).toBe("Fastest overall.");
  expect(renderOpponentPace({ ...base, deltaMs: 1000 }, { voiceMode: "exact-response" }).segmentIds).toEqual(["pace.lead.you-are", "number.integer.1", "pace.tail.second-from-class"]);
  expect(renderOpponentLapPace({ ...base, deltaMs: 0 })).toMatchObject({ text: "Same pace as opponent last lap.", segmentIds: ["opponent-lap.same-pace"] });
  expect(renderLapTime(92_417)).toMatchObject({ text: "Your lap was one thirty two point four.", segmentIds: ["lap.lead.your-lap-was", "lap.body.1-32", "lap.tenth.4"] });
  expect(renderLapTime(59_950)).toMatchObject({ text: "Your lap was one minute flat.", segmentIds: ["lap.lead.your-lap-was", "lap.body.1-00", "lap.tail.flat"] });
  expect(renderLapTime(0).segmentIds).toEqual([]);
  expect(renderRaceEngineerEvent({
    eventKey: "lap-completed",
    family: "LapTimes",
    severity: "info",
    triggerId: "test/lap-completed",
    sessionId: "test",
    timelineEpoch: 1,
    sourceSequence: 2,
    sessionTimeMs: 92_417,
    source: raceEngineerSource("LapTimes"),
    payload: { lap: 2, time: 92.417 },
    evidenceSemanticIds: [],
  })).toMatchObject({
    text: "Your lap was one thirty two point four.",
    segmentIds: ["lap.lead.your-lap-was", "lap.body.1-32", "lap.tenth.4"],
  });
});

test("does not voice pit entry or pit exit", () => {
  for (const eventKey of ["pit-entry", "pit-exit"]) {
    expect(renderRaceEngineerEvent({
      eventKey,
      family: "PitStops",
      severity: "info",
      triggerId: `test/${eventKey}`,
      sessionId: "test",
      timelineEpoch: 1,
      sourceSequence: 1,
      sessionTimeMs: 10_000,
      source: raceEngineerSource("PitStops"),
      payload: { status: eventKey === "pit-entry" ? "in-pit" : "out-of-pit" },
      evidenceSemanticIds: [],
    })).toBeNull();
  }
});

test("skips flags cleared after green but announces it after other flags", () => {
  const flagChange = (previous: string) => renderRaceEngineerEvent({
    eventKey: "flag-change",
    family: "FlagsMonitor",
    severity: "warning",
    triggerId: "test/flag-change",
    sessionId: "test-session",
    timelineEpoch: 1,
    sourceSequence: 1,
    sessionTimeMs: 10_000,
    source: raceEngineerSource("FlagsMonitor"),
    payload: { previous, current: "none" },
    evidenceSemanticIds: [],
  });
  expect(flagChange("green")).toBeNull();
  expect(flagChange("yellow")?.segmentIds).toEqual(["race-engineer.flags-cleared"]);
});

test("preserves fixed developer preview lines", () => {
  expect(renderPreviewLine("tires-cold")).toEqual({ lineId: "tires-cold", text: "Tires are cold. Be careful." });
  expect(renderPreviewLine("tires-optimal")).toEqual({ lineId: "tires-optimal", text: "Tires are optimal." });
  expect(renderPreviewLine("pit-this-lap")).toEqual({ lineId: "pit-this-lap", text: "Pit this lap." });
  expect(renderPreviewLine("pit-pit-pit")).toEqual({ lineId: "pit-pit-pit", text: "Pit pit pit." });
});
