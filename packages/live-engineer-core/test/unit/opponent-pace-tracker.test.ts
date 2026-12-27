import { expect, test } from "bun:test";
import { OpponentPaceTracker } from "@raceiq/live-engineer-core/opponent-pace-tracker";
const fact = (id: string, lap: number, time: number) => ({ factId: id, gameId: "f1-2025", sessionId: "s", timelineEpoch: 1, participantId: "o", participantName: "Opponent", classId: "overall", lapNumber: lap, lapTimeMs: time, valid: true as const, inPit: false, completedSessionTimeMs: lap * 60_000, sourceSequence: lap, sourceQuality: "native-validity" as const });
test("deduplicates facts and classifies completed player lap", () => { const tracker = new OpponentPaceTracker(); tracker.reset(1); expect(tracker.addFact(fact("a", 1, 60_000))).toBe(true); expect(tracker.addFact(fact("a", 1, 60_000))).toBe(false); expect(tracker.createCandidate({ sessionId: "s", timelineEpoch: 1, lapNumber: 1, lapTimeMs: 60_120, classId: "overall", sessionType: "practice", completedSessionTimeMs: 61_000, sourceSequence: 2 })?.relation).toBe("within-class-pace"); });

test("beating recent race pace does not imply a class-best lap", () => {
  const tracker = new OpponentPaceTracker();
  tracker.reset(1);
  [90_000, 100_000, 100_000].forEach((time, index) => tracker.addFact(fact(String(index), index + 1, time)));
  const lap = { sessionId: "s", timelineEpoch: 1, lapNumber: 4, lapTimeMs: 99_000, classId: "overall", sessionType: "race", completedSessionTimeMs: 400_000, sourceSequence: 4 };
  expect(tracker.createCandidate(lap)?.relation).toBe("setting-race-pace");
  expect(tracker.createCandidate({ ...lap, lapTimeMs: 89_000 })).toMatchObject({ relation: "fastest-in-class", deltaMs: -1000, benchmarkLapTimeMs: 90_000 });
});

const other = (participant: string, lap: number, time: number) => ({ ...fact(`${participant}-${lap}`, lap, time), participantId: participant });
const playerLap = (lapTimeMs: number, extra: Record<string, unknown> = {}) => ({ sessionId: "s", timelineEpoch: 1, lapNumber: 1, lapTimeMs, classId: "overall", sessionType: "practice", completedSessionTimeMs: 100_000, sourceSequence: 9, ...extra });

test("classifies off-class and outlier laps by percent gap", () => {
  const tracker = new OpponentPaceTracker();
  tracker.reset(1);
  tracker.addFact(fact("a", 1, 60_000));
  expect(tracker.createCandidate(playerLap(60_600))?.relation).toBe("off-class-pace");
  expect(tracker.createCandidate({ ...playerLap(70_000), lapNumber: 2 })?.relation).toBe("outlier-lap");
});

test("rejects invalid facts and ineligible player laps", () => {
  const tracker = new OpponentPaceTracker();
  tracker.reset(1);
  expect(tracker.addFact({ ...fact("pit", 1, 60_000), inPit: true })).toBe(false);
  expect(tracker.addFact({ ...fact("zero", 0, 60_000) })).toBe(false);
  expect(tracker.addFact({ ...fact("noclass", 1, 60_000), classId: "" })).toBe(false);
  expect(tracker.addFact({ ...fact("epoch", 1, 60_000), timelineEpoch: 2 })).toBe(false);
  tracker.addFact(fact("a", 1, 60_000));
  expect(tracker.createCandidate(playerLap(60_100, { inPit: true }))).toBeNull();
  expect(tracker.createCandidate(playerLap(60_100, { caution: true }))).toBeNull();
  expect(tracker.createCandidate(playerLap(60_100, { timelineEpoch: 2 }))).toBeNull();
});

test("robust sample filtering drops a wildly fast outlier from the benchmark", () => {
  const tracker = new OpponentPaceTracker();
  tracker.reset(1);
  [60_000, 60_100, 60_050, 60_020, 30_000].forEach((time, index) => tracker.addFact(other(`p${index}`, 1, time)));
  expect(tracker.createCandidate(playerLap(60_100))).toMatchObject({ benchmarkLapTimeMs: 60_000, relation: "within-class-pace" });
});

test("prunes old laps per participant but keeps the participant's best lap", () => {
  const tracker = new OpponentPaceTracker();
  tracker.reset(1);
  tracker.addFact(other("p", 1, 50_000));
  for (let lap = 2; lap <= 40; lap += 1) tracker.addFact(other("p", lap, 60_000 + lap));
  const facts = tracker.factsForClass("overall");
  expect(facts.length).toBeLessThanOrEqual(20);
  expect(facts.some((f) => f.lapTimeMs === 50_000)).toBe(true);
  expect(facts.some((f) => f.lapNumber === 2)).toBe(false);
});
