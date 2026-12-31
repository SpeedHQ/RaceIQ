import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { inArray } from "drizzle-orm";
import { decodeSemanticLapTelemetry, SEMANTIC_REPLAY_MEDIA_TYPE } from "@raceiq/lap-replay-contracts";
import { replayRoutes } from "@raceiq/lap-replay/server";
import { lapWorkerJobs } from "@raceiq/lap-replay/server/lap-worker-jobs";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { prepareSpectateLap } from "@raceiq/lap-replay/test-support/spectate-replay";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { getLapsByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { parsePacket, resetParserState, subscribeParserSource } from "@raceiq/backend-core/games/packet-dispatch";
import { DirectSessionRecorderAdapter } from "@raceiq/backend-core/session-capture/direct-recorder";
import { LiveTelemetryPipeline } from "@raceiq/backend-core/telemetry/live-pipeline";
import { RealDbAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { getRecordingFixture } from "@raceiq/test-support/recordings/fixtures";
import { readUdpDump } from "@raceiq/test-support/recordings/udp";
import { initServerGameAdapters } from "../../../src/games/init";

interface RewindScan {
  original: Buffer[];
  target: number;
  /** Parsed lap state per frame, from frame 0 through the first frame of the target session's lap 4. */
  lapFrames: Array<{ lap: number | undefined; currentLap: number | undefined; sameSession: boolean }>;
  /** Frame count through the first lap-4 frame; lap 3 (the last asserted lap) completes when lap 4 begins. */
  end: number;
}

let rewindScan: RewindScan | undefined;

/** Parses the fixture once per file; every scenario slices the same indices. */
function scanRewindFixture(): RewindScan {
  if (rewindScan) return rewindScan;
  const fixture = getRecordingFixture("f1-2025-2026-04-09T21-34-10-190Z.bin.gz");
  if (!fixture) throw new Error("F1 recording fixture missing");
  const original = readUdpDump(fixture);
  resetParserState("f1-2025");
  // Race follows qualifying in this fixture. Locate lap 2 using the real parser.
  let target = -1;
  let uid = 0n;
  let end = original.length;
  const parsed: Array<{ lap: number | undefined; currentLap: number | undefined; uid: bigint }> = [];
  for (let i = 0; i < original.length; i++) {
    const packet = parsePacket(original[i]!);
    const frameUid = original[i]!.readBigUInt64LE(7);
    parsed.push({ lap: packet?.LapNumber, currentLap: packet?.CurrentLap, uid: frameUid });
    if (target < 0) {
      if (packet?.gameId === "f1-2025" && packet.LapNumber === 2 && packet.CurrentLap > 25) { target = i; uid = frameUid; }
    } else if (frameUid === uid && packet?.LapNumber === 4) { end = i + 1; break; }
  }
  if (target < 0) throw new Error("F1 lap 2 target missing");
  const lapFrames = parsed.map((frame) => ({ lap: frame.lap, currentLap: frame.currentLap, sameSession: frame.uid === uid }));
  rewindScan = { original, target, lapFrames, end };
  return rewindScan;
}

async function replayStoredLap(id: number) {
  const [raw] = await getLapsByIds([id]);
  expect(raw!.parseError).toBeFalsy();
  const response = await replayRoutes.request(`/api/laps/${id}/semantic-telemetry`, {
    headers: { "X-Game-Id": "f1-2025", Accept: SEMANTIC_REPLAY_MEDIA_TYPE },
  });
  expect(response.status).toBe(200);
  const body = decodeSemanticLapTelemetry(await response.json());
  const times = body.envelopes.map((frame) => Number(frame.values.find((v) => v.semanticId === "timing.current-lap")!.value));
  expect(times.every((time, i) => !i || time >= times[i - 1]!)).toBe(true);
  return {
    telemetry: raw!.telemetry,
    times,
    duration: prepareSpectateLap(body).duration,
    timestampsGoBack: raw!.telemetry.some((p, i, all) => i > 0 && p.TimestampMS < all[i - 1]!.TimestampMS),
  };
}

beforeAll(() => runWorkerJobsInline(lapWorkerJobs));
afterAll(() => runWorkerJobsInline(null));

test.each([
  { scenario: "long flashback between uninterrupted laps", rewindTo: 10, quit: false, reason: "rewind" },
  { scenario: "quit after flashback", rewindTo: 24, quit: true, reason: "incomplete" },
])("live F1 capture and replay: $scenario", async ({ rewindTo, quit, reason }) => {
  initServerGameAdapters();
  const { original, target, lapFrames, end } = scanRewindFixture();
  let resume = -1;
  let stop = end;
  for (let i = 0; i < lapFrames.length; i++) {
    const frame = lapFrames[i]!;
    if (frame.lap !== 2 || !frame.sameSession) continue;
    if (resume < 0 && frame.currentLap! >= rewindTo) resume = i;
    if (frame.currentLap! >= 32) { if (quit) stop = i; break; }
  }
  expect(resume).toBeGreaterThanOrEqual(0);
  const frameNumber = (index: number) => original[index]!.readUInt32LE(23);
  while (frameNumber(resume - 1) === frameNumber(resume)) resume--;
  // Qualifying precedes the race, so every scenario also proves the live pipeline switches sessions before the rewind.
  const frames = original.slice(0, target).concat(original.slice(resume, stop));
  resetParserState("f1-2025");
  const before = new Set((await db.select({ id: sessions.id }).from(sessions).all()).map((row) => row.id));
  const recorder = new DirectSessionRecorderAdapter("others");
  const failures: unknown[] = [];
  const ws = new class extends NullWsAdapter {
    override broadcastNotification(event: Record<string, unknown>) { if (event.type === "recording-failed") failures.push(event.error); }
  }();
  const pipeline = new LiveTelemetryPipeline(new RealDbAdapter({ notifyDriverProfile: false }), ws, { recorder, bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true });
  const unsubscribe = subscribeParserSource((input) => pipeline.captureParserSource(input));
  try {
    for (let i = 0; i < frames.length; i++) {
      const bytes = Buffer.from(frames[i]!);
      const packet = parsePacket(bytes);
      if (packet) await pipeline.processPacket(packet, bytes);
      if ((i & 127) === 127) {
        await recorder.drainWrites();
        await nextTurn();
      }
    }
    await pipeline.finalizeCurrentSession();
    unsubscribe();
    expect(failures).toEqual([]);
    const created = (await db.select().from(sessions).all()).filter((row) => !before.has(row.id));
    const stored = await db.select().from(laps).where(inArray(laps.sessionId, created.map((row) => row.id))).all();
    const affected = stored.find((lap) => lap.lapNumber === 2 && lap.invalidReason === reason);
    expect(affected).toBeDefined();
    const qualifying = created.filter((row) => row.id !== affected!.sessionId);
    expect(qualifying.length).toBeGreaterThan(0);
    expect(qualifying.every((row) => row.id < affected!.sessionId)).toBe(true);
    const interrupted = await replayStoredLap(affected!.id);
    expect(interrupted.timestampsGoBack).toBe(true);
    expect(interrupted.times[0]).toBe(0);
    expect(interrupted.duration).toBeCloseTo(quit ? 31.967 : 87.316, 3);
    if (!quit) {
      for (const { lapNumber, start, duration } of [
        { lapNumber: 1, start: 0, duration: 87.857 },
        { lapNumber: 3, start: 0.016, duration: 86.824 },
      ]) {
        const uninterrupted = stored.find((lap) => lap.sessionId === affected!.sessionId && lap.lapNumber === lapNumber && lap.isValid && lap.invalidReason === null);
        expect(uninterrupted).toBeDefined();
        const replayed = await replayStoredLap(uninterrupted!.id);
        expect(replayed.timestampsGoBack).toBe(false);
        expect(replayed.times[0]).toBeCloseTo(start, 3);
        expect(replayed.duration).toBeCloseTo(duration, 3);
        expect(replayed.times).toEqual(replayed.telemetry.map((p) => p.CurrentLap));
        expect(replayed.telemetry.length).toBeGreaterThan(30);
        expect(replayed.telemetry.every((packet) => packet.LapNumber === lapNumber)).toBe(true);
      }
    }
  } finally {
    unsubscribe();
    await pipeline.finalizeCurrentSession().catch(() => {});
    const created = (await db.select().from(sessions).all()).filter((row) => !before.has(row.id));
    if (created.length) await db.delete(sessions).where(inArray(sessions.id, created.map((row) => row.id))).run();
    for (const row of created) if (row.rawFile) await rm(row.rawFile.endsWith("manifest.json") ? dirname(row.rawFile) : row.rawFile, { recursive: row.rawFile.endsWith("manifest.json"), force: true });
  }
}, 180_000);
