import { expect, test } from "bun:test";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { createExperimentCallouts, type ExperimentCalloutEvent } from "../../src/experiment-callouts";

const run: ExperimentRunView = {
  id: 12, revision: 7, experimentId: 4, experimentName: "M4 GT3", gameId: "ac-evo",
  version: { id: 31, label: "v2", kind: "setup", setupFileName: null, bestLapSec: null },
  comparedVersion: null, state: "recording", pauseReason: null, endReason: null,
  targetLaps: 5, cleanLaps: 2, outing: 1, inPits: null, outings: [], unassignedLapIds: [], lastLap: null, changes: [],
  verdict: null, verdictDeltaSec: null, startedAt: "2026-12-23T10:00:00.000Z", endedAt: null,
};

function spoken(event: ExperimentCalloutEvent, lapCounted = false): string[] {
  const lines: string[] = [];
  createExperimentCallouts({
    emit: (line) => lines.push(line.text),
    settings: () => ({ raceEngineer: true, lapCounted }),
    language: () => "en",
  })(event);
  return lines;
}

test("counted laps are silent unless the driver turns them on", () => {
  expect(spoken({ kind: "lap-counted", run })).toEqual([]);
  expect(spoken({ kind: "lap-counted", run }, true)).toEqual(["Lap counted. Two of five."]);
});

test("spoken counts are the ones carried by the event", () => {
  expect(spoken({ kind: "started", run })).toEqual(["Version 2. Five clean laps."]);
  expect(spoken({ kind: "target-reached", run: { ...run, cleanLaps: 7, targetLaps: 7 } })).toEqual(["That's seven. Box when you're ready."]);
});

test("an unexplained rejection is generic and other games stay silent", () => {
  expect(spoken({ kind: "lap-rejected", run })).toEqual(["That lap doesn't count."]);
  expect(spoken({ kind: "started", run: { ...run, gameId: "acc" } })).toEqual([]);
});
