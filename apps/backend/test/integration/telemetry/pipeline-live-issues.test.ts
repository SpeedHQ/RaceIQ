/**
 * LiveTelemetryPipeline.processPacket only computes/broadcasts live
 * transient issues when liveIssuesEnabled is on — off costs nothing extra
 * and omits _liveIssues from the WS payload entirely (see packages/backend-core/runtime/websocket-manager.ts's
 * `!== undefined` check), on always includes an array (possibly empty).
 */
import { describe, test, expect, afterAll } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapDetectorCallbacks } from "@raceiq/game-sdk/lap-detection/types";
import { LapDetector } from "@raceiq/game-sdk/lap-detection/detector";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { CapturingDbAdapter, CapturingWsAdapter, NullSessionRecorderAdapter, type LiveTelemetryPublication } from "@raceiq/game-sdk/telemetry/pipeline-ports"
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline"
import { isForzaRaceOffPacket } from "@raceiq/game-fm-2023/parser";
import { FM_2023_LAP_DETECTOR_POLICY } from "@raceiq/game-fm-2023/lap-policy";

initGameAdapters();
initServerGameAdapters();

afterAll(() => stopMaintenanceTasks());

function pkt(overrides: Partial<TelemetryPacket> = {}): TelemetryPacket {
  return {
    gameId: "fm-2023",
    IsRaceOn: 1,
    TimestampMS: 1000,
    LapNumber: 1,
    CurrentLap: 30,
    LastLap: 0,
    BestLap: 0,
    DistanceTraveled: 2000,
    carId: "100",
    trackId: "5",
    Speed: 50,
    PositionX: 0,
    PositionZ: 0,
    Brake: 255,
    TireSlipRatioFL: 0.3,
    TireSlipRatioFR: 0,
    TireSlipRatioRL: 0,
    TireSlipRatioRR: 0,
    ...overrides,
  } as TelemetryPacket;
}

function makePipeline(
  onSessionFinalized?: (sessionId: number, gameId: TelemetryPacket["gameId"]) => Promise<void>,
) {
  const db = new CapturingDbAdapter();
  const ws = new CapturingWsAdapter();
  const pipeline = new LiveTelemetryPipeline(db, ws, {
    bypassPacketRateFilter: true,
    skipHistorySeeding: true,
    skipDevState: true,
    recorder: new NullSessionRecorderAdapter(),
    onSessionFinalized,
  });
  return { pipeline, ws, db };
}

test("frames keep flowing when the clock steps back after previewed frames were processed", async () => {
  const published: boolean[] = [];
  class FrameRecordingWs extends CapturingWsAdapter {
    override publishTelemetry({ projection }: LiveTelemetryPublication): void { published.push(projection?.frame !== undefined); }
    publishPreview(): void {}
  }
  const pipeline = new LiveTelemetryPipeline(new CapturingDbAdapter(), new FrameRecordingWs(), {
    bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, recorder: new NullSessionRecorderAdapter(),
  });
  pipeline.previewPacket(pkt(), 100_000);
  await pipeline.processPacket(pkt(), undefined, 99_990);
  await pipeline.processPacket(pkt(), undefined, 100_000);
  await pipeline.processPacket(pkt(), undefined, 95_000);
  expect(published).toEqual([false, false, true]);
});

describe("LiveTelemetryPipeline live issue gating", () => {

  test("disabled: broadcast liveIssues arg is undefined", async () => {
    const { pipeline, ws } = makePipeline();
    await pipeline.processPacket(pkt());
    expect(ws.broadcastedPackets).toHaveLength(1);
    expect(ws.broadcastedPackets[0].liveIssues).toBeUndefined();
  });

  test("enabled: broadcast liveIssues is an array reflecting detected issues", async () => {
    const { pipeline, ws } = makePipeline();
    pipeline.setLiveIssuesEnabled(true);
    expect(pipeline.liveIssuesEnabled).toBe(true);
    // Braking with a locked front-left wheel — detectLiveIssues should flag it.
    await pipeline.processPacket(pkt({ Brake: 255, TireSlipRatioFL: 0.3 }));
    expect(ws.broadcastedPackets).toHaveLength(1);
    const liveIssues = ws.broadcastedPackets[0].liveIssues;
    expect(liveIssues).toBeDefined();
    expect(liveIssues!.some((i) => i.kind === "brake-lockup")).toBe(true);
  });

  test("enabled but quiescent packet: liveIssues is an empty array, not undefined", async () => {
    const { pipeline, ws } = makePipeline();
    pipeline.setLiveIssuesEnabled(true);
    await pipeline.processPacket(pkt({ Brake: 0, TireSlipRatioFL: 0, Speed: 0 }));
    expect(ws.broadcastedPackets[0].liveIssues).toEqual([]);
  });

  test("toggling back off omits liveIssues again", async () => {
    const { pipeline, ws } = makePipeline();
    pipeline.setLiveIssuesEnabled(true);
    await pipeline.processPacket(pkt());
    pipeline.setLiveIssuesEnabled(false);
    await pipeline.processPacket(pkt());
    expect(ws.broadcastedPackets[1].liveIssues).toBeUndefined();
  });

  test("finalizes one result after session detector closes", async () => {
    const finalized: Array<{ sessionId: number; gameId: string }> = [];
    const { pipeline } = makePipeline(async (sessionId, gameId) => {
      finalized.push({ sessionId, gameId });
    });
    await pipeline.processPacket(pkt());
    await pipeline.processPacket(pkt({
      LapNumber: 2,
      CurrentLap: 0.1,
      LastLap: 30,
      DistanceTraveled: 2_100,
      TimestampMS: 2_000,
    }));
    await Promise.resolve();
    await Promise.resolve();
    expect(finalized).toEqual([]);


    await Promise.all([
      pipeline.finalizeCurrentSession(),
      pipeline.finalizeCurrentSession(),
    ]);
    await pipeline.finalizeCurrentSession();

    expect(finalized).toEqual([{ sessionId: 1, gameId: "fm-2023" }]);
    expect(pipeline.lapDetector?.session).toBeNull();
  });

  test("disabled engineer gate still publishes telemetry without voice or catalog diagnostics", async () => {
    const db = new CapturingDbAdapter();
    const ws = new CapturingWsAdapter();
    const notifications: unknown[] = [];
    const pipeline = new LiveTelemetryPipeline(db, ws, {
      bypassPacketRateFilter: true,
      skipHistorySeeding: true,
      skipDevState: true,
      recorder: new NullSessionRecorderAdapter(),
      engineerEnabled: () => false,
    });
    const broadcastNotification = ws.broadcastNotification.bind(ws);
    ws.broadcastNotification = (message) => { notifications.push(message); broadcastNotification(message); };
    await pipeline.processPacket(pkt());
    expect(ws.broadcastedPackets).toHaveLength(1);
    expect(notifications.filter((message) =>
      typeof message === "object" && message !== null && "type" in message &&
      (message.type === "live-engineer-callout" || message.type === "live-engineer-voice-line"))).toEqual([]);
  });
  test("callouts follow demand mid-session and resume without stale history while radar keeps running", async () => {
    let wanted = false;
    let timelineResets = 0;
    const pipeline = new LiveTelemetryPipeline(new CapturingDbAdapter(), new CapturingWsAdapter(), {
      bypassPacketRateFilter: true,
      skipHistorySeeding: true,
      skipDevState: true,
      recorder: new NullSessionRecorderAdapter(),
      engineerEnabled: () => true,
      engineerWanted: () => wanted,
      onTimelineReset: () => { timelineResets++; },
    });
    type Batch = { timelineEpoch: number; events: unknown[] };
    const internals = pipeline as unknown as {
      projector: { project(input: unknown): { semanticFrame: unknown; radarFrame?: unknown } };
      _raceEventDetector: { detect(...args: unknown[]): Batch };
      _voiceEngine: { consume(batch: unknown): void };
      _proximityRadar: { feed(): null };
      _gapTrend: { feed(): null };
      _proximityBeeper: { update(): void };
    };
    const batches: Batch[] = [];
    const calls = { voice: 0, radar: 0, gapTrend: 0, beeper: 0 };
    const project = internals.projector.project.bind(internals.projector);
    internals.projector.project = (input) => {
      const projection = project(input);
      return { ...projection, radarFrame: projection.semanticFrame };
    };
    const detect = internals._raceEventDetector.detect.bind(internals._raceEventDetector);
    internals._raceEventDetector.detect = (...args) => {
      const batch = detect(...args);
      batches.push(batch);
      return batch;
    };
    internals._voiceEngine.consume = () => { calls.voice++; };
    internals._proximityRadar.feed = () => { calls.radar++; return null; };
    internals._gapTrend.feed = () => { calls.gapTrend++; return null; };
    internals._proximityBeeper.update = () => { calls.beeper++; };
    const process = async (overrides: Partial<TelemetryPacket>) => {
      await pipeline.processPacket(pkt(overrides));
      await Bun.sleep(5);
    };

    await process({ TimestampMS: 1_000 });
    expect(batches).toHaveLength(0);
    expect(calls).toEqual({ voice: 0, radar: 1, gapTrend: 1, beeper: 1 });

    wanted = true;
    await process({ TimestampMS: 1_100 });
    expect(batches).toHaveLength(1);
    expect(calls).toEqual({ voice: 1, radar: 2, gapTrend: 2, beeper: 2 });

    const secondLap = { LapNumber: 2, CurrentLap: 0.1, LastLap: 30, DistanceTraveled: 2_100 };
    wanted = false;
    await process({ ...secondLap, TimestampMS: 2_000 });
    expect(batches).toHaveLength(1);
    expect(calls).toEqual({ voice: 1, radar: 3, gapTrend: 3, beeper: 3 });

    const resetsBeforeResume = timelineResets;
    wanted = true;
    await process({ ...secondLap, CurrentLap: 0.2, TimestampMS: 2_100 });
    expect(batches).toHaveLength(2);
    expect(batches[1]!.timelineEpoch).toBeGreaterThan(batches[0]!.timelineEpoch);
    expect(batches[1]!.events).toEqual([]);
    expect(calls.voice).toBe(2);
    expect(timelineResets).toBe(resetsBeforeResume);
  });
  test("throwing voice engine does not reject processPacket", async () => {
    const db = new CapturingDbAdapter();
    const ws = new CapturingWsAdapter();
    const pipeline = new LiveTelemetryPipeline(db, ws, {
      bypassPacketRateFilter: true,
      skipHistorySeeding: true,
      skipDevState: true,
      recorder: new NullSessionRecorderAdapter(),
      engineerEnabled: () => true,
    });
    (pipeline as unknown as { _voiceEngine: { consume(): void } })._voiceEngine.consume = () => { throw new Error("voice engine failure"); };
    await pipeline.processPacket(pkt());
    await pipeline.processPacket(pkt({ TimestampMS: 1100 }));
    expect(ws.broadcastedPackets.length).toBeGreaterThan(0);
  });
  test("keeps an FM lap buffered through arbitrary telemetry silence", async () => {
    const { pipeline, db } = makePipeline();
    for (let index = 0; index < 60; index++) {
      await pipeline.processPacket(pkt({
        TimestampMS: 1_000 + index * 16,
        CurrentLap: 30 + index / 60,
        DistanceTraveled: 2_000 + index * 2,
      }));
    }

    const detector = pipeline.lapDetector!;
    const clockState = detector as unknown as { lastPacketTime: number };
    clockState.lastPacketTime = Date.now() - 10 * 60_000;
    await detector.flushStaleLap?.();
    expect(db.laps).toHaveLength(0);

    clockState.lastPacketTime = Date.now() - 10 * 60_000;
    await pipeline.processPacket(pkt({
      TimestampMS: 2_000,
      CurrentLap: 31,
      DistanceTraveled: 2_120,
    }));
    expect(db.sessions).toHaveLength(1);
    expect((detector as unknown as { lapBuffer: TelemetryPacket[] }).lapBuffer).toHaveLength(61);
    expect(db.laps).toHaveLength(0);

    await pipeline.finalizeCurrentSession();
    expect(db.laps).toHaveLength(1);
    expect(db.laps[0]).toMatchObject({
      lapNumber: 1,
      isValid: false,
      invalidReason: "incomplete",
    });
  });

  test("tags FM in-lap and out-lap when a race-off gap precedes the next lap", async () => {
    const { pipeline, db } = makePipeline();
    for (let index = 0; index < 60; index++) {
      await pipeline.processPacket(pkt({
        TimestampMS: 1_000 + index * 16,
        CurrentLap: 30 + index / 60,
        DistanceTraveled: 2_000 + index * 2,
      }));
    }
    await pipeline.snapshotIncompleteLap();

    // No timing, fuel, or tire evidence: only the observed race-off marks the pit.
    for (let index = 0; index < 40; index++) {
      await pipeline.processPacket(pkt({
        LapNumber: 2,
        LastLap: 31.5,
        TimestampMS: 3_000 + index * 16,
        CurrentLap: 0.1 + index * 0.5,
        DistanceTraveled: 2_200 + index * 10,
      }));
    }
    await pipeline.finalizeCurrentSession();

    expect(db.sessions).toHaveLength(1);
    expect(db.laps.map((lap) => [lap.lapNumber, lap.classification])).toEqual([
      [1, "in_lap"],
      [2, "out_lap"],
    ]);
  });

  test("recognizes FM race-off packets without treating silence as race-off", () => {
    const active = Buffer.alloc(331);
    active.writeInt32LE(1, 0);
    const inactive = Buffer.alloc(331);
    inactive.writeInt32LE(0, 0);

    expect(isForzaRaceOffPacket(active)).toBe(false);
    expect(isForzaRaceOffPacket(inactive)).toBe(true);
    expect(isForzaRaceOffPacket(Buffer.alloc(100))).toBe(false);
  });

  test("finalizes retained Forza snapshot ownership without inserting a duplicate lap", async () => {
    const db = new CapturingDbAdapter();
    const detector = new LapDetector({ db, bypassPacketRateFilter: true, policy: FM_2023_LAP_DETECTOR_POLICY });
    const ownership: Array<{ kind: string; window: { status: string; startOffset: number | null; frameCount: number } | null }> = [];
    detector.subscribeOwnership((transition) => ownership.push({
      kind: transition.kind,
      window: transition.window ? {
        status: transition.window.status,
        startOffset: transition.window.startOffset,
        frameCount: transition.window.frameCount,
      } : null,
    }));
    const packet = pkt({ LapNumber: 1, CurrentLap: 30, DistanceTraveled: 2_000 });
    detector.observeSourceRecord(1_000, 1_100, 10);
    await detector.feed(packet, 1_000, 10);
    detector.drainOwnershipTransitions();
    await detector.snapshotIncompleteLap();
    detector.drainOwnershipTransitions();
    expect(db.laps).toHaveLength(1);

    await detector.finalizeCurrentSession();
    detector.drainOwnershipTransitions();
    expect(db.laps).toHaveLength(1);
    expect(ownership.filter((item) => item.kind === "final-incomplete").at(-1)?.window).toMatchObject({
      status: "incomplete",
      startOffset: db.laps[0]!.rawByteOffset,
      frameCount: db.laps[0]!.rawFrameCount,
    });
  });
});

function completedPackets(): TelemetryPacket[] {
  return Array.from({ length: 180 }, (_, i) => pkt({
    gameId: "acc", TimestampMS: i * 16, CurrentLap: i / 60,
    DistanceTraveled: i * 2, Speed: i < 40 ? 50 : 20,
    VelocityX: i < 40 ? 50 : 20, VelocityY: 0, VelocityZ: 0,
    Steer: i < 40 ? 0 : 50, Brake: 255, Accel: 0,
    TireSlipAngleFL: 0.1, TireSlipAngleFR: 0.1, TireSlipAngleRL: 0, TireSlipAngleRR: 0,
    TireSlipRatioFL: 0.3, TireSlipRatioFR: 0.3, TireSlipRatioRL: 0, TireSlipRatioRR: 0,
    NormSuspensionTravelFL: 0.5, NormSuspensionTravelFR: 0.5,
    NormSuspensionTravelRL: 0.5, NormSuspensionTravelRR: 0.5,
  }));
}

describe("shared detector lap persistence", () => {
  async function driveTwoLapsWithHeldWrites(failingInsert?: number) {
    const db = new CapturingDbAdapter();
    const insertLap = db.insertLap.bind(db);
    const setLapMetrics = db.setLapMetrics.bind(db);
    const inserts = Promise.withResolvers<void>();
    const firstMetrics = Promise.withResolvers<void>();
    const firstMetricsStarted = Promise.withResolvers<void>();
    const events: string[] = [];
    let insertCount = 0;
    let metricsCount = 0;
    db.insertLap = async (...args: Parameters<typeof insertLap>) => {
      const fails = ++insertCount === failingInsert;
      await inserts.promise;
      if (fails) throw new Error("database is locked");
      return insertLap(...args);
    };
    db.setLapMetrics = async (...args: Parameters<typeof setLapMetrics>) => {
      if (++metricsCount === 1) {
        firstMetricsStarted.resolve();
        await firstMetrics.promise;
      }
      return setLapMetrics(...args);
    };
    const detector = new LapDetector({
      db,
      bypassPacketRateFilter: true,
      policy: FM_2023_LAP_DETECTOR_POLICY,
      callbacks: {
        onLapComplete: (event) => { events.push(`complete ${event.lapNumber}`); },
        onLapSaved: (event) => { events.push(`saved ${event.lapNumber}`); },
      },
    });
    let frame = 0;
    for (let lap = 1; lap <= 3; lap++) {
      for (let i = 0; i < (lap === 3 ? 4 : 180); i++, frame++) {
        await detector.feed(pkt({
          TimestampMS: 1_000 + frame * 500, LapNumber: lap, CurrentLap: i * 0.5,
          LastLap: lap === 1 ? 0 : 90, DistanceTraveled: frame * 25, Brake: 0,
          PositionX: 500 * Math.cos((i / 180) * 2 * Math.PI),
          PositionZ: 500 * Math.sin((i / 180) * 2 * Math.PI),
        }));
      }
    }
    expect(events).toEqual(["complete 1", "complete 2"]);

    const finalized = detector.finalizeCurrentSession().then(() => { events.push("finalized"); });
    inserts.resolve();
    await firstMetricsStarted.promise;
    const settled = Promise.withResolvers<void>();
    setImmediate(settled.resolve);
    await settled.promise;
    expect(events).toEqual(["complete 1", "complete 2"]);
    firstMetrics.resolve();
    await finalized;
    return events;
  }

  test("accepts frames while writes are held, saves laps in order, then finalizes", async () => {
    expect(await driveTwoLapsWithHeldWrites()).toEqual(["complete 1", "complete 2", "saved 1", "saved 2", "finalized"]);
  });

  test("a failed lap write does not release the session before an earlier lap is saved", async () => {
    expect(await driveTwoLapsWithHeldWrites(2)).toEqual(["complete 1", "complete 2", "saved 1", "finalized"]);
  });
});

describe("completed-lap recording boundary", () => {
  test("saves laps without unsolicited tuning analysis", async () => {
    const { pipeline, ws } = makePipeline();
    // Exercise the detector callback boundary with an active notification consumer.
    const detectorPort = pipeline as unknown as { _buildCallbacks(): LapDetectorCallbacks };
    const callbacks = detectorPort._buildCallbacks();
    callbacks.onLapComplete!({
      lapNumber: 2, packets: completedPackets(), lapDistStart: 0, lapTime: 90, isValid: true, invalidReason: null, classification: null, sectors: null,
    });
    callbacks.onLapSaved!({
      sessionId: 1, lapId: 101, lapNumber: 2, lapTime: 90, isValid: true, invalidReason: null, classification: null,
      sectors: null, estimatedBestLapTime: 90,
    });
    await pipeline.flushIncompleteLap();
    expect(ws.broadcastedNotifications).toEqual([
      expect.objectContaining({ type: "lap-saved", lapId: 101, lapNumber: 2 }),
    ]);
  });

  test("dirty laps seed the last-lap reference until a clean lap becomes the best reference", async () => {
    const { pipeline } = makePipeline();
    const detectorPort = pipeline as unknown as { _buildCallbacks(): LapDetectorCallbacks };
    detectorPort._buildCallbacks().onLapComplete!({
      lapNumber: 2, packets: completedPackets(), lapDistStart: 0, lapTime: 90, isValid: false, invalidReason: "dirty", classification: null, sectors: null,
    });
    const tracker = pipeline as unknown as { sectorTracker: { getDebugState(): Record<string, unknown> } };
    expect(tracker.sectorTracker.getDebugState()).toMatchObject({ bestLapTime: Infinity, refLapTime: null, lastRefLapTime: 90 });
    detectorPort._buildCallbacks().onLapComplete!({
      lapNumber: 3, packets: completedPackets(), lapDistStart: 0, lapTime: 88, isValid: true, invalidReason: null, classification: null, sectors: null,
    });
    expect(tracker.sectorTracker.getDebugState()).toMatchObject({ bestLapTime: 88, refLapTime: 88, lastRefLapTime: 88 });
  });
});
