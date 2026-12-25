import { describe, expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveInputMarkers } from "@raceiq/shared/racing/live/input-markers";
import { InputMarkerTracker, type MarkerLapEvent } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import { extractInputMarkers, matchLiveMarker, nextMarker } from "@raceiq/backend-core/live-strategy/input-markers";

const TRACK_M = 2000;
const STEP_S = 0.1;

interface Phase { until: number; brake: number; accel: number; speed: number }

function packetsFor(phases: Phase[], lapTime: number, distStart = 0): TelemetryPacket[] {
  const out: TelemetryPacket[] = [];
  let distance = 0;
  for (let i = 0; i * STEP_S <= lapTime + 1e-9; i++) {
    const t = i * STEP_S;
    const phase = phases.find((p) => t < p.until) ?? phases[phases.length - 1]!;
    out.push({
      CurrentLap: Math.round(t * 100) / 100,
      DistanceTraveled: distStart + distance,
      Speed: phase.speed,
      Brake: phase.brake * 255,
      Accel: phase.accel * 255,
    } as TelemetryPacket);
    distance += phase.speed * STEP_S;
  }
  return out;
}

// 50 m/s cruise to 10 s, brake 10-12 s, coast, throttle from 13 s.
const BASE: Phase[] = [
  { until: 10, brake: 0, accel: 1, speed: 50 },
  { until: 12, brake: 0.8, accel: 0, speed: 30 },
  { until: 13, brake: 0, accel: 0, speed: 20 },
  { until: 40, brake: 0, accel: 1, speed: 40 },
];

describe("extractInputMarkers", () => {
  test("anchors markers on the game's track position, unwrapped across the start/finish line", () => {
    const packets = packetsFor(BASE, 20, 7000).map((packet) => {
      const positionM = (packet.DistanceTraveled - 7000) * 0.9 - 0.4;
      return { ...packet, acc: { acEvo: { normalizedCarPosition: ((positionM + TRACK_M) % TRACK_M) / TRACK_M } } } as TelemetryPacket;
    });
    const { brakes } = extractInputMarkers(packets, 7000, TRACK_M);
    expect(brakes).toHaveLength(1);
    expect(brakes[0]!.lapDistanceM).toBeCloseTo(500 * 0.9 - 0.4, 1);
  });

  test("finds brake onset and throttle pickup with speeds", () => {
    const { brakes, throttles } = extractInputMarkers(packetsFor(BASE, 20), 0, 0);
    expect(brakes).toHaveLength(1);
    expect(brakes[0]!.lapDistanceM).toBeCloseTo(500, 0);
    expect(brakes[0]!.entrySpeedMps).toBe(30);
    expect(brakes[0]!.peakBrake).toBeCloseTo(0.8, 2);
    expect(brakes[0]!.minSpeedMps).toBe(20);
    expect(throttles).toHaveLength(1);
    expect(throttles[0]!.pickupSpeedMps).toBe(40);
  });

  test("ignores brake onset below the 1.0 s off-brake gate and below 30 km/h", () => {
    const quickRepress = packetsFor(
      [
        { until: 5, brake: 0, accel: 1, speed: 50 },
        { until: 6, brake: 0.8, accel: 0, speed: 40 },
        { until: 6.6, brake: 0, accel: 0, speed: 38 },
        { until: 8, brake: 0.8, accel: 0, speed: 35 },
        { until: 20, brake: 0, accel: 1, speed: 40 },
      ],
      15,
    );
    expect(extractInputMarkers(quickRepress, 0, 0).brakes).toHaveLength(1);
    const slow = packetsFor([{ until: 5, brake: 0, accel: 1, speed: 5 }, { until: 6, brake: 0.9, accel: 0, speed: 8 }, { until: 20, brake: 0, accel: 1, speed: 5 }], 10);
    expect(extractInputMarkers(slow, 0, 0).brakes).toHaveLength(0);
  });

  test("brake of exactly 0.10 starts a zone, 0.099 does not", () => {
    const at = (brake: number) => extractInputMarkers(packetsFor([{ until: 3, brake: 0, accel: 1, speed: 50 }, { until: 4, brake, accel: 0, speed: 40 }, { until: 10, brake: 0, accel: 1, speed: 40 }], 8), 0, 0).brakes.length;
    expect(at(26 / 255)).toBe(1);
    expect(at(25 / 255)).toBe(0);
  });

  test("no throttle pickup when the next brake onset comes first", () => {
    const phases: Phase[] = [
      { until: 3, brake: 0, accel: 1, speed: 50 },
      { until: 4, brake: 0.8, accel: 0, speed: 50 },
      { until: 6.2, brake: 0, accel: 0, speed: 50 },
      { until: 7, brake: 0.8, accel: 0, speed: 50 },
      { until: 20, brake: 0, accel: 1, speed: 50 },
    ];
    const { brakes, throttles } = extractInputMarkers(packetsFor(phases, 12), 0, 0);
    expect(brakes).toHaveLength(2);
    expect(throttles).toHaveLength(1);
    expect(throttles[0]!.lapDistanceM).toBeGreaterThan(brakes[1]!.lapDistanceM);
  });

  test("merges markers within 100 m of the previous one", () => {
    const phases: Phase[] = [
      { until: 3, brake: 0, accel: 1, speed: 20 },
      { until: 4, brake: 0.8, accel: 0, speed: 15 },
      { until: 5.2, brake: 0, accel: 0, speed: 15 },
      { until: 6, brake: 0.8, accel: 0, speed: 15 },
      { until: 12, brake: 0, accel: 1, speed: 15 },
    ];
    expect(extractInputMarkers(packetsFor(phases, 10), 0, 0).brakes).toHaveLength(1);
  });
});

describe("nextMarker", () => {
  const markers = [{ lapDistanceM: 300 }, { lapDistanceM: 1200 }];
  test("returns the next marker ahead and wraps across the line", () => {
    expect(nextMarker(markers, 100, TRACK_M)).toEqual({ distanceToM: 200, marker: markers[0] });
    expect(nextMarker(markers, 300, TRACK_M)?.marker).toBe(markers[1]);
    expect(nextMarker(markers, 1500, TRACK_M)).toEqual({ distanceToM: 800, marker: markers[0] });
    expect(nextMarker([], 100, TRACK_M)).toBeNull();
  });

  test("matchLiveMarker uses a ±150 m window", () => {
    expect(matchLiveMarker([{ lapDistanceM: 449 }], 300)?.lapDistanceM).toBe(449);
    expect(matchLiveMarker([{ lapDistanceM: 451 }], 300)).toBeNull();
  });
});

function lapEvent(packets: TelemetryPacket[], lapTime: number, over: Partial<MarkerLapEvent> = {}): MarkerLapEvent {
  return { packets, lapDistStart: 0, lapTime, isValid: true, classification: "pace", ...over };
}

const IDENTITY = { gameId: "fm-2023" as const, trackIdentity: "t", carIdentity: "c" };

describe("InputMarkerTracker", () => {
  const referencePackets = () => packetsFor(BASE, 50);
  const flushLoad = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };

  test("unknown lap position waits with null references instead of reporting unsupported", () => {
    const tracker = new InputMarkerTracker();
    tracker.reset(IDENTITY, TRACK_M);
    tracker.onLapComplete(lapEvent(referencePackets(), 50), 1800);
    for (const out of [tracker.feed({} as TelemetryPacket, null, 1800), tracker.feed(packetsFor(BASE, 1)[0]!, 100, 0)]) {
      expect(out?.available).toBe(true);
      expect(Object.values(out!.references).every((r) => r === null)).toBe(true);
    }
  });

  test("game without mapped brake, throttle or lap distance is unavailable and keeps no references", () => {
    const tracker = new InputMarkerTracker(null, () => false);
    tracker.reset(IDENTITY, TRACK_M);
    tracker.onLapComplete(lapEvent(referencePackets(), 50), 1800);
    const out = tracker.feed(packetsFor(BASE, 1)[0]!, 100, 1800);
    expect(out?.available).toBe(false);
    expect(Object.values(out!.references).every((r) => r === null)).toBe(true);
  });

  test("last reference publishes next brake with wrapped distance and clears at lap start", () => {
    const tracker = new InputMarkerTracker();
    tracker.reset(IDENTITY, TRACK_M);
    tracker.onLapComplete(lapEvent(referencePackets(), 50), 1800);
    const early = tracker.feed(packetsFor(BASE, 1)[0]!, 100, 1800);
    expect(early!.available).toBe(true);
    expect(early!.references.last?.nextBrake?.distanceToM).toBeCloseTo(400, 0);
    const late = tracker.feed({ ...packetsFor(BASE, 1)[0]!, DistanceTraveled: 1700 } as TelemetryPacket, 1700, 1800);
    expect(late!.references.last?.nextBrake?.distanceToM).toBeCloseTo(600, 0);
    expect(early!.references["session-best"]).not.toBeNull();
  });

  test("lastBrake resolves 150 m after the marker and resets on the next lap", () => {
    const tracker = new InputMarkerTracker();
    tracker.reset(IDENTITY, TRACK_M);
    tracker.onLapComplete(lapEvent(referencePackets(), 50), 1800);
    const live = packetsFor(BASE.map((p, i) => (i === 1 ? { ...p, until: 12.0 } : p)).map((p, i) => (i === 0 ? { ...p, until: 10.5 } : p)), 20);
    let state: LiveInputMarkers | null = null;
    for (const packet of live) state = tracker.feed(packet, packet.DistanceTraveled, 1800);
    const result = state!.references.last!.lastBrake;
    expect(result).not.toBeNull();
    expect(result!.deltaM).toBeGreaterThan(20);
    const nextLap = tracker.feed({ ...live[0]! } as TelemetryPacket, 5, 1800);
    expect(nextLap!.references.last!.lastBrake).toBeNull();
  });

  test("pit-classified laps do not become last; slower laps do not replace session best", () => {
    const tracker = new InputMarkerTracker();
    tracker.reset(IDENTITY, TRACK_M);
    tracker.onLapComplete(lapEvent(referencePackets(), 50, { classification: "out_lap" }), 1800);
    expect(tracker.feed(packetsFor(BASE, 1)[0]!, 100, 1800)!.references.last).toBeNull();
    tracker.onLapComplete(lapEvent(referencePackets(), 50), 1800);
    tracker.onLapComplete(lapEvent(referencePackets(), 55), 1800);
    const state = tracker.feed(packetsFor(BASE, 1)[0]!, 100, 1800)!;
    expect(state.references.last!.lapTimeS).toBe(55);
    expect(state.references["session-best"]!.lapTimeS).toBe(50);
  });

  test("laps under 50% of track length are not used", () => {
    const tracker = new InputMarkerTracker();
    tracker.reset(IDENTITY, TRACK_M);
    tracker.onLapComplete(lapEvent(packetsFor(BASE, 10), 10), 5000);
    expect(tracker.feed(packetsFor(BASE, 1)[0]!, 100, 5000)!.references.last).toBeNull();
  });

  test("lap without braking stays available and becomes a reference with no brake points", () => {
    const tracker = new InputMarkerTracker();
    tracker.reset(IDENTITY, TRACK_M);
    tracker.onLapComplete(lapEvent(packetsFor([{ until: 99, brake: 0, accel: 1, speed: 40 }], 50), 50), 1800);
    const state = tracker.feed(packetsFor(BASE, 1)[0]!, 100, 1800)!;
    expect(state.available).toBe(true);
    expect(state.references.last!.lapTimeS).toBe(50);
    expect(state.references.last!.nextBrake).toBeNull();
    tracker.onLapComplete(lapEvent(referencePackets(), 48), 1800);
    expect(tracker.feed(packetsFor(BASE, 1)[0]!, 100, 1800)!.references.last!.nextBrake?.distanceToM).toBeCloseTo(400, 0);
  });

  test("all-time best loads in the background, is replaced by a faster live lap, and ignores stale resets", async () => {
    const loaded = extractInputMarkers(referencePackets(), 0, 0);
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    const tracker = new InputMarkerTracker(async () => {
      await gate;
      return { lapTimeS: 60, brakes: loaded.brakes, throttles: loaded.throttles };
    });
    tracker.reset(IDENTITY, TRACK_M);
    expect(tracker.feed(packetsFor(BASE, 1)[0]!, 100, 1800)!.references["all-time-best"]).toBeNull();
    release();
    await flushLoad();
    expect(tracker.feed(packetsFor(BASE, 1)[0]!, 100, 1800)!.references["all-time-best"]!.lapTimeS).toBe(60);
    tracker.onLapComplete(lapEvent(referencePackets(), 58), 1800);
    expect(tracker.feed(packetsFor(BASE, 1)[0]!, 100, 1800)!.references["all-time-best"]!.lapTimeS).toBe(58);

    let calls = 0;
    const staleTracker = new InputMarkerTracker(async () => {
      const lapTimeS = calls++ === 0 ? 99 : 77;
      await gate;
      return { lapTimeS, brakes: loaded.brakes, throttles: loaded.throttles };
    });
    staleTracker.reset(IDENTITY, TRACK_M);
    staleTracker.reset({ ...IDENTITY, carIdentity: "other" }, TRACK_M);
    await flushLoad();
    expect(staleTracker.feed(packetsFor(BASE, 1)[0]!, 100, 1800)!.references["all-time-best"]!.lapTimeS).toBe(77);
  });

  test("reset clears references", () => {
    const tracker = new InputMarkerTracker();
    tracker.reset(IDENTITY, TRACK_M);
    tracker.onLapComplete(lapEvent(referencePackets(), 50), 1800);
    tracker.reset({ ...IDENTITY, trackIdentity: "other" }, TRACK_M);
    const state = tracker.feed(packetsFor(BASE, 1)[0]!, 100, 1800)!;
    expect(state.references.last).toBeNull();
    expect(state.references["session-best"]).toBeNull();
  });


  test("practice loads separate fastest and next-step references; leaving practice clears them", async () => {
    const marks = extractInputMarkers(referencePackets(), 0, TRACK_M);
    const lap = (lapTimeS: number) => ({ lapTimeS, brakes: marks.brakes, throttles: marks.throttles });
    const bests: (number | undefined)[] = [];
    const tracker = new InputMarkerTracker(
      async () => lap(90), undefined, null,
      async (_identity, _length, best) => {
        bests.push(best);
        return { "fastest-local": lap(84), "next-step": best === undefined ? lap(89.64) : null };
      },
    );
    tracker.reset(IDENTITY, TRACK_M);
    const feed = () => tracker.feed(referencePackets()[0]!, 100, TRACK_M)!;
    expect(feed().references["next-step"]).toBeNull();
    expect(bests).toEqual([]);
    tracker.setPractice(true, TRACK_M);
    await flushLoad();
    expect(feed().references["all-time-best"]?.lapTimeS).toBe(90);
    expect(feed().references["next-step"]?.lapTimeS).toBe(89.64);
    expect(feed().references["fastest-local"]?.lapTimeS).toBe(84);
    tracker.onLapComplete(lapEvent(referencePackets(), 88), TRACK_M);
    await flushLoad();
    expect(bests).toEqual([undefined, 88]);
    expect(feed().references["all-time-best"]?.lapTimeS).toBe(88);
    expect(feed().references["next-step"]).toBeNull();
    expect(feed().references["fastest-local"]?.lapTimeS).toBe(84);
    tracker.setPractice(false, TRACK_M);
    expect(feed().practiceReferencesAvailable).toBeUndefined();
    expect(feed().references["fastest-local"]).toBeNull();
  });

  test("pinned marker slots stay separate and pending work cannot cross session boundaries", async () => {
    const marks = extractInputMarkers(referencePackets(), 0, TRACK_M);
    const deferred = Promise.withResolvers<void>();
    const tracker = new InputMarkerTracker(null, undefined, null, null, async (_identity, _length, id) => {
      if (id === 3) await deferred.promise;
      return { lapTimeS: 80 + id, brakes: marks.brakes, throttles: marks.throttles };
    });
    tracker.reset(IDENTITY, TRACK_M);
    expect(await tracker.requestPinnedReference(IDENTITY, TRACK_M, 1)).toBe(false);
    tracker.setPractice(true, TRACK_M);
    expect(await tracker.requestPinnedReference(IDENTITY, TRACK_M, 1)).toBe(true);
    expect(await tracker.requestPinnedReference(IDENTITY, TRACK_M, 2)).toBe(true);
    expect(await tracker.requestPinnedReference({ ...IDENTITY, carIdentity: "another-car" }, TRACK_M, 2)).toBe(false);
    const feed = () => tracker.feed(referencePackets()[0]!, 100, TRACK_M)!;
    expect(feed().pinnedReferences?.[1]?.lapTimeS).toBe(81);
    expect(feed().pinnedReferences?.[2]?.lapTimeS).toBe(82);
    const pending = tracker.requestPinnedReference(IDENTITY, TRACK_M, 3);
    tracker.reset(IDENTITY, TRACK_M);
    tracker.setPractice(true, TRACK_M);
    deferred.resolve();
    expect(await pending).toBe(false);
    expect(feed().pinnedReferences).toBeUndefined();
  });
});
