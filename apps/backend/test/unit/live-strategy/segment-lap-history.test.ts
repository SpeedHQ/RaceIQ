import { expect, test } from "bun:test";
import { SectorTracker } from "@raceiq/backend-core/live-strategy/sector-tracker";
import { SegmentLapHistory, sectionTimesFromTrace, type LapSection, type SectionLapReport } from "@raceiq/backend-core/live-strategy/segment-lap-history";
import { SegmentTracker } from "@raceiq/backend-core/live-strategy/segment-tracker";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

const SEGMENTS: NamedSegment[] = [
  { type: "corner", name: "Alpha", number: 1, startFrac: 0.1, endFrac: 0.2 },
  { type: "straight", name: "Back Straight", startFrac: 0.2, endFrac: 0.5 },
  { type: "corner", name: "Esses", number: 2, startFrac: 0.5, endFrac: 0.6 },
  { type: "corner", name: "Esses", number: 3, startFrac: 0.6, endFrac: 0.7 },
];

function historyWithSegments(): SegmentLapHistory {
  const history = new SegmentLapHistory();
  history.reset(SEGMENTS);
  return history;
}

function addLap(history: SegmentLapHistory, lap: number, lapTimeS: number, segmentTimes: (number | null)[], over: Partial<SectionLapReport> = {}): void {
  history.onLapReport({ lap, lapTimeS, isValid: true, classification: "pace", sectors: [30, 30, lapTimeS - 60], ...over });
  history.observe({ lap, confirmed: true, segmentTimes });
}

function section(history: SegmentLapHistory, query: string, fraction: number | null = null): LapSection {
  const found = history.lookup(query, fraction);
  if (found.status !== "ok") throw new Error(`expected a section, got ${JSON.stringify(found)}`);
  return found.section;
}

test("averages the recent laps against the session best", () => {
  const history = historyWithSegments();
  addLap(history, 1, 90, [10, 20, 8, 9]);
  expect(history.lossIn(section(history, "Alpha"))).toBeNull();
  addLap(history, 2, 91, [10.4, 20.6, 8, 9]);
  addLap(history, 3, 92, [10.3, 20.9, 8.3, 9]);
  const loss = history.lossIn(section(history, "Alpha"))!;
  // Mean of 10, 10.4 and 10.3 is 10.23333; squared deviations add up to 0.0866667.
  expect(loss.lapsMeasured).toBe(3);
  expect(loss.lastS).toBe(10.3);
  expect(loss.referenceS).toBe(10);
  expect(loss.averageS).toBeCloseTo(10.233333, 6);
  expect(loss.lossS).toBeCloseTo(0.233333, 6);
  expect(loss.spreadS).toBeCloseTo(0.208167, 6);
  expect(history.rankLosses().map(({ section: { label } }) => label)).toEqual(["Back Straight", "Alpha", "Esses (turn 2)", "Esses (turn 3)"]);
  expect(history.lossIn(section(history, "sector 3"))!.lossS).toBeCloseTo(1, 9);
});

test("invalid, pit, out and partial laps never count", () => {
  const history = historyWithSegments();
  addLap(history, 1, 80, [1, 1, 1, 1], { isValid: false });
  addLap(history, 2, 80, [1, 1, 1, 1], { classification: "pit_lap" });
  addLap(history, 3, 80, [1, 1, 1, 1], { classification: "out_lap" });
  addLap(history, 4, 80, [1, 1, 1, 1], { isPartial: true });
  expect(history.laps).toEqual([]);
  expect(history.sessionBest).toBeNull();
});

test("keeps five laps but the best of the whole session", () => {
  const history = historyWithSegments();
  for (let lap = 1; lap <= 7; lap++) addLap(history, lap, 88 + lap, [10, 20, 8, 9]);
  expect(history.laps.map(({ lap }) => lap)).toEqual([3, 4, 5, 6, 7]);
  expect(history.sessionBest?.lap).toBe(1);
  history.reset(SEGMENTS);
  expect(history.laps).toEqual([]);
  expect(history.sessionBest).toBeNull();
});

test("section times wait for the lap detector, whichever comes first", () => {
  const packet = (lap: number, currentLap: number, lastLap: number) => ({ LapNumber: lap, CurrentLap: currentLap, LastLap: lastLap }) as TelemetryPacket;
  const tracker = new SegmentTracker();
  tracker.resetWithSegments(SEGMENTS);
  const history = historyWithSegments();
  const drive = (lap: number): void => {
    for (let step = 0; step < 1000; step++) {
      tracker.feed(packet(lap, step / 10, lap === 1 ? 0 : 100), step * 5, 5000);
      history.observe(tracker.completedLap);
    }
  };
  const report = (lap: number): void => {
    tracker.onLapComplete(100);
    history.onLapReport({ lap, lapTimeS: 100, isValid: true, classification: null, sectors: null });
  };

  drive(1);
  tracker.feed(packet(2, 0, 100), 0, 5000);
  history.observe(tracker.completedLap);
  expect(history.laps).toEqual([]);
  report(1);
  history.observe(tracker.completedLap);
  expect(history.laps).toHaveLength(1);
  expect(history.laps[0]!.segmentTimes[0]).toBeCloseTo(10, 1);

  drive(2);
  report(2);
  expect(history.laps).toHaveLength(1);
  tracker.feed(packet(3, 0, 100), 0, 5000);
  history.observe(tracker.completedLap);
  expect(history.laps.map(({ lap }) => lap)).toEqual([1, 2]);
});

test("finds sections by name, turn number, sector and last corner", () => {
  const history = historyWithSegments();
  expect(section(history, "alpha").index).toBe(0);
  expect(section(history, "Turn 3").label).toBe("Esses (turn 3)");
  expect(section(history, "2").label).toBe("Esses (turn 2)");
  expect(section(history, "Sector 2")).toMatchObject({ kind: "sector", index: 1 });
  expect(section(history, "last-corner", 0.65).label).toBe("Esses (turn 2)");
  expect(section(history, "last-corner", 0.05).label).toBe("Esses (turn 3)");
  expect(history.lookup("last-corner", null).status).toBe("unavailable");
});

test("asks when a section is ambiguous or unknown", () => {
  const history = historyWithSegments();
  expect(history.lookup("Esses", null)).toEqual({ status: "ambiguous", options: ["Esses (turn 2)", "Esses (turn 3)"] });
  const unknown = history.lookup("Alfa", null);
  expect(unknown.status === "ambiguous" && unknown.options[0]).toBe("Alpha");
  expect(history.lookup("sector 4", null).status).toBe("ambiguous");
});

test("a track without named sections still compares sectors", () => {
  const history = new SegmentLapHistory();
  history.reset([]);
  for (const [lap, lapTimeS] of [[1, 90], [2, 92]] as const) history.onLapReport({ lap, lapTimeS, isValid: true, classification: null, sectors: [30, 30, lapTimeS - 60] });
  expect(history.sections.map(({ label }) => label)).toEqual(["Sector 1", "Sector 2", "Sector 3"]);
  const [worst] = history.rankLosses();
  expect(worst).toMatchObject({ lapsMeasured: 2, averageS: 31, referenceS: 30, lossS: 1 });
});

test("the sector tracker names the lap its trace comes from", () => {
  const tracker = new SectorTracker();
  expect(tracker.referenceTrace()).toBeNull();
  const lap = (durationS: number) => Array.from({ length: 11 }, (_, index) => ({ DistanceTraveled: 1000 + index * 500, CurrentLap: index * durationS / 10 }) as TelemetryPacket);
  tracker.recordLap(lap(110), 110);
  expect(tracker.referenceTrace()).toMatchObject({ source: "last", lapTimeS: 110 });
  tracker.recordLap(lap(100), 100, null, true);
  const trace = tracker.referenceTrace()!;
  expect(trace).toMatchObject({ source: "session-best", lapTimeS: 100 });
  const times = sectionTimesFromTrace(trace, SEGMENTS, 5000);
  [10, 30, 10, 10].forEach((expected, index) => expect(times[index]).toBeCloseTo(expected, 9));
});

test("laps outside track limits count, but a valid lap stays the reference", () => {
  const history = new SegmentLapHistory();
  history.reset([]);
  const report = (lap: number, lapTimeS: number, over: Partial<SectionLapReport>) => history.onLapReport({ lap, lapTimeS, isValid: false, classification: null, sectors: [30, 30, lapTimeS - 60], ...over });
  report(1, 91, { invalidReason: "track limits" });
  report(2, 92, { isValid: true });
  report(3, 90, { invalidReason: "track limits" });
  report(4, 80, { invalidReason: "incomplete" });
  expect(history.laps.map(({ lap }) => lap)).toEqual([1, 2, 3]);
  expect(history.sessionBest?.lap).toBe(2);
});
