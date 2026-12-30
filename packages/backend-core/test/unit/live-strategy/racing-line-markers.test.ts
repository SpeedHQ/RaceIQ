import { describe, expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { InputMarkerTracker } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import type { RacingLineReference } from "@raceiq/backend-core/live-strategy/racing-line-markers";
import type { ReadyRacingLine } from "@raceiq/backend-core/racing-line/compare";

const RADIUS = 300;
const LENGTH = 2 * Math.PI * RADIUS;
const STATIONS = Math.round(LENGTH / 5);
const STEP_S = 0.1;
const IDENTITY = { gameId: "fm-2023" as const, trackIdentity: "t", carIdentity: "c" };

function lineSpeed(s: number): number {
  if (s < 500 || s > 700) return 50;
  return s < 600 ? 50 - 30 * ((s - 500) / 100) : 20 + 30 * ((s - 600) / 100);
}

function xz(s: number): { PositionX: number; PositionZ: number } {
  const angle = s / RADIUS;
  return { PositionX: RADIUS * Math.cos(angle), PositionZ: RADIUS * Math.sin(angle) };
}

function readyLine(corners: { index: number; brakeAt: number; apexAt: number; fullThrottleAt: number; segmentKey?: string | null }[]): ReadyRacingLine {
  const distance = Array.from({ length: STATIONS }, (_, i) => (i * LENGTH) / STATIONS);
  return {
    status: "ready",
    line: {
      points: distance.map((s) => {
        const { PositionX, PositionZ } = xz(s);
        return [PositionX, PositionZ] as [number, number];
      }),
      distance,
      speed: distance.map(lineSpeed),
      phase: distance.map(() => "full"),
      length: LENGTH,
    },
    corners: corners.map((corner) => ({ segmentKey: null, ...corner, entrySpeed: 50, apexSpeed: 20, apexLateral: 1, entryBraking: 1 })),
    predictedLapTime: 42,
  } as unknown as ReadyRacingLine;
}

interface Drive {
  from: number;
  to: number;
  speedFactor?: number;
  brakeOnset?: number;
  brakeLength?: number;
}

function drive({ from, to, speedFactor = 1, brakeOnset = 500, brakeLength = 100 }: Drive): TelemetryPacket[] {
  const out: TelemetryPacket[] = [];
  let s = from;
  let t = 0;
  while (s <= to) {
    const braking = s >= brakeOnset && s < brakeOnset + brakeLength;
    const speed = lineSpeed(s % LENGTH) * speedFactor;
    out.push({ ...xz(s), DistanceTraveled: s - from, CurrentLap: Math.round(t * 1000) / 1000, Speed: speed, Brake: braking ? 200 : 0, Accel: braking ? 0 : 255 } as TelemetryPacket);
    s += speed * STEP_S;
    t += STEP_S;
  }
  return out;
}

async function trackerWith(reference: RacingLineReference | null): Promise<InputMarkerTracker> {
  const tracker = new InputMarkerTracker(null, () => true, async () => reference);
  tracker.reset(IDENTITY, LENGTH);
  for (let tick = 0; tick < 5; tick++) await Promise.resolve();
  return tracker;
}

function feedAll(tracker: InputMarkerTracker, packets: TelemetryPacket[], offset = 0) {
  let last = null;
  for (const packet of packets) last = tracker.feed(packet, (offset + packet.DistanceTraveled) % LENGTH, LENGTH);
  return last;
}

type TestCorner = Parameters<typeof readyLine>[0][number];
const ONE_CORNER: TestCorner[] = [{ index: 1, brakeAt: 500, apexAt: 600, fullThrottleAt: 700 }];
const reference = (corners = ONE_CORNER, names = new Map<string, string>()): RacingLineReference => ({ line: readyLine(corners), segmentNames: names });

describe("racing-line markers", () => {
  test("announces the next brake and throttle points along the line", async () => {
    const tracker = await trackerWith(reference());
    const state = feedAll(tracker, drive({ from: 100, to: 200 }), 100)!.references["racing-line"]!;
    expect(state.lapTimeS).toBe(42);
    expect(state.nextBrake!.distanceToM).toBeCloseTo(300, -1);
    expect(state.nextBrake!.marker).toEqual({ lapDistanceM: 500, entrySpeedMps: 50, minSpeedMps: 20 });
    expect(state.nextThrottle!.marker.lapDistanceM).toBe(700);
    expect(state.nextThrottle!.marker.pickupSpeedMps).toBeCloseTo(50, 0);
    expect(state.lastSegment).toBeNull();
  });

  test("later braking and faster pace report a positive brake delta and negative time delta, only after the window", async () => {
    const tracker = await trackerWith(reference([{ ...ONE_CORNER[0]!, segmentKey: "t1" }], new Map([["t1", "Turn One"]])));
    const packets = drive({ from: 100, to: 1000, speedFactor: 1.1, brakeOnset: 520 });
    const beforeExit = packets.filter((packet) => packet.DistanceTraveled + 100 <= 760);
    expect(feedAll(tracker, beforeExit, 100)!.references["racing-line"]!.lastSegment).toBeNull();

    const segment = feedAll(tracker, packets.slice(beforeExit.length), 100)!.references["racing-line"]!.lastSegment!;
    expect(segment.cornerIndex).toBe(1);
    expect(segment.label).toBe("Turn One");
    expect(segment.brakeDeltaM!).toBeGreaterThan(10);
    expect(segment.deltaTimeS).toBeLessThan(0);
    expect(segment.timeS).toBeGreaterThan(0);
    expect(segment.brakeDistanceM!).toBeGreaterThan(80);
    expect(Math.abs(segment.deltaBrakeDistanceM!)).toBeLessThan(15);
  });

  test("falls back to T<index> and reports a later brake as lastBrake", async () => {
    const tracker = await trackerWith(reference());
    const state = feedAll(tracker, drive({ from: 100, to: 1000, speedFactor: 1.1, brakeOnset: 520 }), 100)!.references["racing-line"]!;
    expect(state.lastSegment!.label).toBe("T1");
    expect(state.lastBrake!.deltaM).toBeGreaterThan(10);
  });

  test("slower pace and earlier braking give the opposite signs; no braking leaves brake fields null", async () => {
    const slow = await trackerWith(reference());
    const slowSegment = feedAll(slow, drive({ from: 100, to: 1000, speedFactor: 0.9, brakeOnset: 470 }), 100)!.references["racing-line"]!.lastSegment!;
    expect(slowSegment.brakeDeltaM!).toBeLessThan(-10);
    expect(slowSegment.deltaTimeS).toBeGreaterThan(0);

    const coast = await trackerWith(reference());
    const coastSegment = feedAll(coast, drive({ from: 100, to: 1000, brakeOnset: 5000 }), 100)!.references["racing-line"]!.lastSegment!;
    expect(coastSegment.brakeDeltaM).toBeNull();
    expect(coastSegment.brakeDistanceM).toBeNull();
    expect(coastSegment.deltaBrakeDistanceM).toBeNull();
  });

  test("a corner spanning the lap line still reports its time after CurrentLap restarts", async () => {
    const tracker = await trackerWith(reference([{ index: 1, brakeAt: LENGTH - 100, apexAt: LENGTH - 20, fullThrottleAt: 60 }]));
    const start = LENGTH - 300;
    const packets = drive({ from: start, to: LENGTH + 300, brakeOnset: LENGTH - 100 });
    const crossing = packets.findIndex((packet) => start + packet.DistanceTraveled >= LENGTH);
    const crossedAt = packets[crossing]!.CurrentLap;
    const restarted = packets.map((packet, i) => (i < crossing ? packet : { ...packet, CurrentLap: packet.CurrentLap - crossedAt }));
    const segment = feedAll(tracker, restarted, start)!.references["racing-line"]!.lastSegment!;
    expect(segment).not.toBeNull();
    expect(segment.timeS).toBeGreaterThan(0);
    expect(Math.abs(segment.deltaTimeS)).toBeLessThan(0.5);
  });

  test("the result clears when a new lap starts", async () => {
    const tracker = await trackerWith(reference());
    const first = feedAll(tracker, drive({ from: 100, to: 1000 }), 100)!.references["racing-line"]!;
    expect(first.lastSegment).not.toBeNull();
    const rolled = tracker.feed(drive({ from: 5, to: 5 })[0]!, 5, LENGTH)!.references["racing-line"]!;
    expect(rolled.lastSegment).toBeNull();
    expect(rolled.lastBrake).toBeNull();
  });

  test("no cached line leaves the racing-line reference empty", async () => {
    const tracker = await trackerWith(null);
    const references = feedAll(tracker, drive({ from: 100, to: 300 }), 100)!.references;
    expect(references["racing-line"]).toBeNull();
  });

  test("a line built mid-session becomes the reference once its lap is saved", async () => {
    let available: RacingLineReference | null = null;
    const tracker = new InputMarkerTracker(null, () => true, async () => available);
    tracker.reset(IDENTITY, LENGTH);
    for (let tick = 0; tick < 5; tick++) await Promise.resolve();
    expect(feedAll(tracker, drive({ from: 100, to: 300 }), 100)!.references["racing-line"]).toBeNull();

    const lap = { packets: drive({ from: 0, to: LENGTH - 1 }), lapDistStart: 0, lapTime: 42, isValid: true, classification: "pace" as const };
    tracker.onLapComplete(lap, LENGTH);
    for (let tick = 0; tick < 5; tick++) await Promise.resolve();
    expect(feedAll(tracker, drive({ from: 100, to: 200 }), 100)!.references["racing-line"]).toBeNull();

    available = reference();
    tracker.onLapSaved();
    for (let tick = 0; tick < 5; tick++) await Promise.resolve();
    expect(feedAll(tracker, drive({ from: 100, to: 200 }), 100)!.references["racing-line"]).not.toBeNull();
  });

  test("a racing line whose build resolves mid-lap installs without another lap boundary", async () => {
    const { promise, resolve } = Promise.withResolvers<RacingLineReference | null>();
    const tracker = new InputMarkerTracker(null, () => true, () => promise);
    tracker.reset(IDENTITY, LENGTH);
    expect(feedAll(tracker, drive({ from: 100, to: 300 }), 100)!.references["racing-line"]).toBeNull();

    resolve(reference());
    for (let tick = 0; tick < 5; tick++) await Promise.resolve();
    expect(feedAll(tracker, drive({ from: 100, to: 200 }), 100)!.references["racing-line"]).not.toBeNull();
  });

  test("lap references never carry a segment result", async () => {
    const tracker = await trackerWith(reference());
    const lap = drive({ from: 0, to: LENGTH - 1 });
    tracker.onLapComplete({ packets: lap, lapDistStart: 0, lapTime: 42, isValid: true, classification: "pace" }, LENGTH);
    const references = feedAll(tracker, drive({ from: 100, to: 1000 }), 100)!.references;
    expect(references.last).not.toBeNull();
    for (const key of ["last", "session-best", "all-time-best"] as const) expect(references[key]?.lastSegment ?? null).toBeNull();
    expect(references["racing-line"]!.lastSegment).not.toBeNull();
  });

  test("a free-roam route line installs and projects without lap position or track length", async () => {
    const routeCalls: (string | null | undefined)[] = [];
    const tracker = new InputMarkerTracker(null, () => true, async (_gameId, _trackId, _carId, routeId) => {
      routeCalls.push(routeId);
      return routeId === "ta_verborgene_strecke" ? reference() : null;
    });
    tracker.reset({ ...IDENTITY, trackIdentity: "[\"Eifel\",\"Freeroam\"]" }, 0);
    for (let tick = 0; tick < 5; tick++) await Promise.resolve();
    expect(tracker.feed(drive({ from: 100, to: 100 })[0]!, null, 0)!.references["racing-line"]).toBeNull();

    tracker.setRoute("ta_verborgene_strecke");
    for (let tick = 0; tick < 5; tick++) await Promise.resolve();
    const state = tracker.feed({ ...drive({ from: 100, to: 100 })[0]!, CurrentLap: 1 }, null, 0)!.references["racing-line"];
    expect(routeCalls).toContain("ta_verborgene_strecke");
    expect(state).not.toBeNull();
    expect(state!.nextBrake!.marker.lapDistanceM).toBe(500);
  });
});
