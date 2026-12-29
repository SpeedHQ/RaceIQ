import { expect, test } from "bun:test";
import type { LiveSegmentTiming } from "@raceiq/shared/racing/live/types";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { SegmentTracker } from "@raceiq/backend-core/live-strategy/segment-tracker";

const TRACK_LENGTH_M = 5000;
const STEP = 0.001;

const SEGMENTS: NamedSegment[] = [
  { type: "corner", name: "Alpha", number: 1, startFrac: 0.1, endFrac: 0.2 },
  { type: "straight", name: "Back", startFrac: 0.2, endFrac: 0.5 },
  { type: "corner", name: "Wrap", number: 2, startFrac: 0.9, endFrac: 0.1 },
];

function trackerWithSegments(segments: NamedSegment[] = SEGMENTS): SegmentTracker {
  const tracker = new SegmentTracker();
  tracker.resetWithSegments(segments);
  return tracker;
}

function packet(lapNumber: number, currentLap: number, lastLap: number): TelemetryPacket {
  return { LapNumber: lapNumber, CurrentLap: currentLap, LastLap: lastLap } as TelemetryPacket;
}

function live(result: LiveSegmentTiming | null) {
  if (result?.status !== "live") throw new Error(`expected live timing, got ${JSON.stringify(result)}`);
  return result;
}

/** Drive one lap at constant pace from `from` to `to` (exclusive of `to`'s sample unless included); returns the last result. */
function driveLap(
  tracker: SegmentTracker,
  lapNumber: number,
  lapTime: number,
  from: number,
  to: number,
  lastLap = 0,
): LiveSegmentTiming | null {
  let result: LiveSegmentTiming | null = null;
  const steps = Math.round((to - from) / STEP);
  for (let i = 0; i <= steps; i++) {
    const fraction = Math.min(0.999999, from + i * STEP);
    result = tracker.feed(packet(lapNumber, fraction * lapTime, lastLap), fraction * TRACK_LENGTH_M, TRACK_LENGTH_M);
  }
  return result;
}

function completeLap(tracker: SegmentTracker, lapNumber: number, lapTime: number): void {
  driveLap(tracker, lapNumber, lapTime, 0, 0.999);
  tracker.onLapComplete(lapTime);
}

test("done segment times are interpolated at the boundary and the active one runs", () => {
  const tracker = trackerWithSegments();
  const result = live(driveLap(tracker, 1, 100, 0, 0.35));

  expect(result.activeIndex).toBe(1);
  const [alpha, back, wrap] = result.segments;
  expect(alpha.state).toBe("done");
  expect(alpha.timeS).toBeCloseTo(10, 1);
  expect(back.state).toBe("active");
  expect(back.timeS).toBeCloseTo(15, 1);
  expect(back.referenceS).toBeNull();
  expect(back.deltaS).toBeNull();
  expect(wrap.state).toBe("upcoming");
  expect(wrap.timeS).toBeNull();
});

test("joining mid lap leaves earlier segments untimed instead of inventing times", () => {
  const tracker = trackerWithSegments();
  const result = live(driveLap(tracker, 1, 100, 0.25, 0.4));

  expect(result.segments[0].state).toBe("done");
  expect(result.segments[0].timeS).toBeNull();
  expect(result.segments[1].state).toBe("active");
  expect(result.segments[1].timeS).toBeNull();
});

test("the previous lap becomes the reference and lap 2 carries reference and delta per done segment", () => {
  const tracker = trackerWithSegments();
  completeLap(tracker, 1, 100);
  const result = live(driveLap(tracker, 2, 90, 0, 0.35, 100));

  expect(result.referenceLapS).toBe(100);
  const [alpha, back] = result.segments;
  expect(alpha.referenceS).toBeCloseTo(10, 1);
  expect(alpha.timeS).toBeCloseTo(9, 1);
  expect(alpha.deltaS).toBeCloseTo(-1, 1);
  expect(back.state).toBe("active");
  expect(back.referenceS).toBeCloseTo(30, 1);
  expect(back.deltaS).toBeCloseTo(13.5 - 15, 1);
});

test("reference is the same when the detector reports the lap after the tracker rolled", () => {
  const tracker = trackerWithSegments();
  driveLap(tracker, 1, 100, 0, 0.999);
  tracker.feed(packet(2, 0.1, 100), 0, TRACK_LENGTH_M);
  tracker.onLapComplete(100);
  const result = live(driveLap(tracker, 2, 100, 0.001, 0.25, 100));

  expect(result.referenceLapS).toBe(100);
  expect(result.segments[0].referenceS).toBeCloseTo(10, 1);
});

test("every completed lap replaces the reference, slower or not", () => {
  const tracker = trackerWithSegments();
  completeLap(tracker, 1, 100);
  completeLap(tracker, 2, 90);
  completeLap(tracker, 3, 95);
  const result = live(driveLap(tracker, 4, 95, 0, 0.25, 95));

  expect(result.referenceLapS).toBe(95);
  expect(result.segments[0].referenceS).toBeCloseTo(9.5, 1);
  expect(result.segments[0].deltaS).toBeCloseTo(0, 1);
});

test("a partially timed lap clears the reference instead of comparing against an older lap", () => {
  const tracker = trackerWithSegments();
  completeLap(tracker, 1, 100);
  driveLap(tracker, 2, 90, 0.5, 0.999, 100);
  tracker.onLapComplete(90);
  const result = live(driveLap(tracker, 3, 90, 0, 0.3, 90));

  expect(result.referenceLapS).toBeNull();
  expect(result.segments.every((entry) => entry.referenceS === null && entry.deltaS === null)).toBe(true);
});

test("the wraparound segment is timed across the lap change and finishes on the new lap", () => {
  const tracker = trackerWithSegments();
  completeLap(tracker, 1, 100);

  driveLap(tracker, 2, 90, 0, 0.999, 100);
  tracker.onLapComplete(90);
  const mid = live(driveLap(tracker, 3, 90, 0, 0.05, 90));
  const wrapMid = mid.segments[2];
  expect(mid.activeIndex).toBe(2);
  expect(wrapMid.state).toBe("active");
  expect(wrapMid.timeS).toBeCloseTo(9 + 4.5, 1);

  const after = live(driveLap(tracker, 3, 90, 0.05, 0.15, 90));
  const wrapDone = after.segments[2];
  expect(wrapDone.state).toBe("done");
  expect(wrapDone.timeS).toBeCloseTo(9 + 9, 1);
  expect(wrapDone.referenceS).toBeCloseTo(18, 1);
  expect(wrapDone.deltaS).toBeCloseTo(0, 1);
  expect(after.segments[0].state).toBe("active");
});

test("rewinding mid lap returns later segments to upcoming and never emits negative times", () => {
  const tracker = trackerWithSegments();
  driveLap(tracker, 1, 100, 0, 0.45);

  const rewound = live(tracker.feed(packet(1, 46, 0), 0.15 * TRACK_LENGTH_M, TRACK_LENGTH_M));
  expect(rewound.segments[0].state).toBe("active");
  expect(rewound.segments[1].state).toBe("upcoming");
  expect(rewound.segments[1].timeS).toBeNull();

  const clockRewound = live(tracker.feed(packet(1, 12, 0), 0.16 * TRACK_LENGTH_M, TRACK_LENGTH_M));
  for (const entry of clockRewound.segments) {
    if (entry.timeS !== null) expect(entry.timeS).toBeGreaterThanOrEqual(0);
    if (entry.state === "upcoming") expect(entry.timeS).toBeNull();
  }

  const resumed = live(driveLap(tracker, 1, 100, 0.17, 0.3));
  expect(resumed.segments[0].state).toBe("done");
  expect(resumed.segments[0].timeS).toBeGreaterThanOrEqual(0);
  expect(resumed.segments[1].state).toBe("active");
});

test("unsupported statuses explain why no timing is available", () => {
  const empty = trackerWithSegments([]);
  expect(empty.feed(packet(1, 1, 0), 10, TRACK_LENGTH_M)).toEqual({ status: "unsupported", reason: "no-segments" });

  const tracker = trackerWithSegments();
  expect(tracker.feed(packet(1, 1, 0), null, TRACK_LENGTH_M)).toEqual({ status: "unsupported", reason: "no-lap-distance" });
  expect(tracker.feed(packet(1, 1, 0), 10, 0)).toEqual({ status: "unsupported", reason: "no-lap-distance" });
});

test("nothing is emitted before an identity is reset", () => {
  expect(new SegmentTracker().feed(packet(1, 1, 0), 10, TRACK_LENGTH_M)).toBeNull();
});

test("reset clears the reference", () => {
  const tracker = trackerWithSegments();
  completeLap(tracker, 1, 100);
  tracker.resetWithSegments(SEGMENTS);
  const result = live(driveLap(tracker, 2, 100, 0, 0.25, 100));

  expect(result.referenceLapS).toBeNull();
});

test("the segment ending at the line keeps its result across the lap change", () => {
  const tracker = trackerWithSegments([
    { type: "corner", name: "Alpha", number: 1, startFrac: 0, endFrac: 0.5 },
    { type: "straight", name: "Home", startFrac: 0.5, endFrac: 1 },
  ]);
  completeLap(tracker, 1, 100);
  driveLap(tracker, 2, 90, 0, 0.999, 100);
  tracker.onLapComplete(90);
  const result = live(driveLap(tracker, 3, 80, 0, 0.1, 90));

  const [alpha, home] = result.segments;
  expect(home.state).toBe("upcoming");
  expect(home.timeS).toBeNull();
  expect(home.lastTimeS).toBeCloseTo(45, 1);
  expect(home.lastDeltaS).toBeCloseTo(-5, 1);
  expect(alpha.state).toBe("active");
  expect(alpha.lastTimeS).toBeCloseTo(45, 1);
});

test("joining inside the wraparound segment keeps it untimed through the lap change", () => {
  const tracker = trackerWithSegments();
  const joined = live(driveLap(tracker, 1, 100, 0.95, 0.999));
  expect(joined.activeIndex).toBe(2);
  expect(joined.segments[2]).toMatchObject({ state: "active", timeS: null, deltaS: null });

  const crossed = live(driveLap(tracker, 2, 100, 0, 0.05, 100));
  expect(crossed.activeIndex).toBeNull();
  expect(crossed.segments[2]).toMatchObject({ state: "upcoming", timeS: null, lastTimeS: null });
});

test("rewinding back into the wraparound segment resumes its running time", () => {
  const tracker = trackerWithSegments();
  completeLap(tracker, 1, 100);
  const done = live(driveLap(tracker, 2, 100, 0, 0.15, 100));
  expect(done.segments[2].state).toBe("done");
  expect(done.segments[2].timeS).toBeCloseTo(20, 1);

  const rewound = live(tracker.feed(packet(2, 5, 100), 0.05 * TRACK_LENGTH_M, TRACK_LENGTH_M));
  expect(rewound.activeIndex).toBe(2);
  expect(rewound.segments[2].state).toBe("active");
  expect(rewound.segments[2].timeS).toBeCloseTo(15, 1);
  expect(rewound.segments[2].lastTimeS).toBeCloseTo(20, 1);
});
