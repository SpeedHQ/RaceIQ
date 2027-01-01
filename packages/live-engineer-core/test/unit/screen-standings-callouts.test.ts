import { expect, test } from "bun:test";
import { GapTrendTracker, type ScreenGaps } from "@raceiq/live-engineer-core/gap-trend";
import { renderRaceEngineerEvent } from "@raceiq/live-engineer-core/live-engineer-renderer";
import type { RaceEventV1, ScreenPenaltyReading } from "@raceiq/live-engineer-core/race-events/contracts";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";

const frameAt = (sequence: number, values: Record<string, unknown>): LiveResolvedSemanticFrame => ({
  simulator: "fm-2023", sessionId: 1, streamId: "stream", sequence, observedAt: { domain: "session", milliseconds: sequence * 100 },
  ids: Object.keys(values), values: Object.values(values).map((value) => ({ state: "ok", freshness: "fresh", value })),
}) as unknown as LiveResolvedSemanticFrame;

/** The board shows tenths and changes twice a second. */
function trend(gapAt: (seconds: number) => number, seconds: number) {
  const tracker = new GapTrendTracker();
  const seen = new Set<string | null>();
  for (let step = 0; step <= seconds * 10; step++) {
    const shownAt = Math.floor(step / 5) / 2;
    const ahead = { carId: "screen:8", gapS: Math.round(gapAt(shownAt) * 10) / 10 };
    seen.add(tracker.feedScreen({ ahead, behind: null }, step * 100, 90)?.ahead?.direction ?? null);
  }
  return seen;
}

test("a steadily closing or opening screen gap is reported as such", () => {
  expect(trend((seconds) => 5 - seconds * 0.02, 60).has("closing")).toBe(true);
  expect(trend((seconds) => 5 + seconds * 0.02, 60).has("opening")).toBe(true);
});

test("a constant screen gap is never closing or opening, even when it steps between two tenths", () => {
  expect([...trend(() => 3.2, 90)]).toEqual([null, "stable"]);
  expect([...trend((seconds) => seconds < 20 ? 3.24 : 3.26, 90)]).toEqual([null, "stable"]);
});

/** Two reads a quarter of a second apart every 5 seconds; the last accepted gap stands in between. */
const checkedAt = (seconds: number) => Math.floor(seconds / 5) * 5 + (seconds % 5 >= 0.5 ? 0.5 : 0);

test("a check every 5 seconds is enough for the trend", () => {
  expect([...trend((seconds) => 5 - checkedAt(seconds) * 0.02, 60)]).toEqual([null, "closing"]);
  expect([...trend((seconds) => checkedAt(seconds) % 5 === 0 ? 3.2 : 3.3, 120)]).toEqual([null, "stable"]);
  expect([...trend((seconds) => Math.floor(seconds / 5) % 2 === 0 ? 3.2 : 3.3, 120)]).toEqual([null, "stable"]);
});

test("another car starts a new trend, and no board means no trend", () => {
  const tracker = new GapTrendTracker();
  const feed = (step: number, screen: ScreenGaps | null) => tracker.feedScreen(screen, step * 100, 90);
  for (let step = 0; step <= 400; step++) feed(step, { ahead: { carId: "screen:8", gapS: 2 }, behind: null });
  expect(feed(401, { ahead: { carId: "screen:8", gapS: 2 }, behind: null })?.ahead?.direction).toBe("stable");
  expect(feed(402, { ahead: { carId: "screen:7", gapS: 2 }, behind: null })?.ahead?.direction).toBeNull();
  expect(feed(403, null)).toBeNull();
});

const five = { kind: "time", seconds: 5 } as const;
const car = (changes: Partial<ScreenPenaltyReading> = {}): ScreenPenaltyReading => ({ role: "ahead", position: 8, carKey: "FastFox", penalty: five, ...changes });

function race() {
  const detector = new RaceEventDetector();
  let sequence = 0;
  const step = (readings: ScreenPenaltyReading[], position = 9): RaceEventV1[] =>
    detector.detect(frameAt(sequence++, { "race.race-position": position }), undefined, null, null, null, readings).events.filter(({ eventKey }) => eventKey === "standings-penalty");
  step([]);
  return (readings: ScreenPenaltyReading[], position?: number) => step(readings, position).map(({ payload }) => payload);
}

test("a new penalty is called once, also after an overtake, a closed gate and a late name", () => {
  const step = race();
  expect(step([car({ carKey: null })])).toEqual([{ role: "ahead", kind: "time", seconds: 5 }]);
  expect(step([car()])).toEqual([]);
  expect(step([])).toEqual([]);
  expect(step([car()])).toEqual([]);
  expect(step([car({ role: "behind", position: 9 })], 8)).toEqual([]);
});

test("a name read differently is not a second penalty, another car number is", () => {
  const step = race();
  expect(step([car({ carKey: "Driver0" })])).toHaveLength(1);
  expect(step([car({ carKey: "DriverO" })])).toEqual([]);
  expect(step([car({ carKey: "DriverO", penalty: { kind: "time", seconds: 10 } })])).toHaveLength(1);
  const numbers = race();
  expect(numbers([car({ carKey: "11" })])).toHaveLength(1);
  expect(numbers([car({ carKey: "22" })])).toHaveLength(1);
});

test("a car without a known name is still the same car after the overtake", () => {
  const step = race();
  expect(step([car({ carKey: null })])).toHaveLength(1);
  expect(step([], 8)).toEqual([]);
  expect(step([car({ carKey: null, role: "behind", position: 9 })], 8)).toEqual([]);
});

test("a cleared, longer or different penalty is new, a shorter one is not", () => {
  const step = race();
  expect(step([car()])).toHaveLength(1);
  expect(step([car({ penalty: { kind: "time", seconds: 3 } })])).toEqual([]);
  expect(step([car({ penalty: { kind: "time", seconds: 10 } })])).toEqual([{ role: "ahead", kind: "time", seconds: 10 }]);
  expect(step([car({ penalty: { kind: "drive-through" } })])).toHaveLength(1);
  expect(step([car({ penalty: null })])).toEqual([]);
  expect(step([car()])).toHaveLength(1);
});

test("your time penalty is called with what was added, not with the total", () => {
  const step = race();
  const player = (seconds: number) => [car({ role: "player", position: 9, carKey: null, penalty: { kind: "time", seconds } })];
  expect(step([car({ role: "player", position: 9, carKey: null, penalty: null })])).toEqual([]);
  expect(step(player(0.5))).toEqual([{ role: "player", kind: "time", seconds: 0.5 }]);
  expect(step(player(2.3))).toEqual([{ role: "player", kind: "time", seconds: 1.8 }]);
  expect(step(player(2.3))).toEqual([]);
  expect(step(player(1))).toEqual([]);
});

test("a penalty that you already had when reading starts is not called, and the next one is", () => {
  const step = race();
  const player = (seconds: number) => [car({ role: "player", position: 9, carKey: null, penalty: { kind: "time", seconds } })];
  expect(step(player(2.5))).toEqual([]);
  expect(step(player(4))).toEqual([{ role: "player", kind: "time", seconds: 1.5 }]);
});

test("a distance that counts down is called once, without its amount", () => {
  const step = race();
  const distance = (value: number) => [{ role: "player", position: 9, carKey: null, penalty: { kind: "distance", value, unit: "km" } }] as const;
  step([{ ...distance(0.5)[0], penalty: null }]);
  expect(step([...distance(0.5)])).toEqual([{ role: "player", kind: "distance", seconds: null }]);
  expect(step([...distance(0.4)])).toEqual([]);
});

test.each([
  [{ role: "ahead", kind: "time", seconds: 5 }, "Time penalty for the car ahead: five seconds."],
  [{ role: "behind", kind: "drive-through", seconds: null }, "The car behind has a drive-through penalty."],
  [{ role: "player", kind: "distance", seconds: null }, "You have a penalty. Try to keep it clean."],
  [{ role: "player", kind: "time", seconds: 2 }, "You got a time penalty: two seconds. Try to keep it clean."],
])("says %j", (payload, text) => {
  expect(renderRaceEngineerEvent({ eventKey: "standings-penalty", family: "Penalties", payload } as unknown as RaceEventV1)?.text).toBe(text);
});
