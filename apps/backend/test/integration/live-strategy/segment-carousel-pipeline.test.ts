import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { CapturingDbAdapter, NullSessionRecorderAdapter, NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { LiveTelemetryPublication } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { META_FRAME_MAGIC } from "@raceiq/capture-formats/session/framing";
import type { LiveInputMarkers } from "@raceiq/shared/racing/live/input-markers";
import type { LiveSegmentTiming } from "@raceiq/shared/racing/live/types";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

afterAll(() => stopMaintenanceTasks());

const FIXTURE = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz";

interface SegmentFrame {
  lapNumber: number;
  currentLap: number;
  lastLap: number;
  segments: Extract<LiveSegmentTiming, { status: "live" }>;
}

type BroadcastEntry = { inputMarkers?: LiveInputMarkers | null };

class SegmentCapturingWsAdapter extends NullWsAdapter {
  readonly segmentFrames: SegmentFrame[] = [];
  readonly broadcastedPackets: BroadcastEntry[] = [];

  override publishTelemetry(publication: LiveTelemetryPublication): void {
    this.broadcastedPackets.push({ inputMarkers: publication.inputMarkers });
    const segments = publication.projection?.frame?.context.segments;
    if (segments?.status !== "live") return;
    this.segmentFrames.push({
      lapNumber: publication.packet.LapNumber,
      currentLap: publication.packet.CurrentLap,
      lastLap: publication.packet.LastLap,
      segments,
    });
  }
}

let replay: Promise<SegmentCapturingWsAdapter> | null = null;

function replayFixture(): Promise<SegmentCapturingWsAdapter> {
  replay ??= replayFixtureOnce();
  return replay;
}

async function replayFixtureOnce(): Promise<SegmentCapturingWsAdapter> {
  const buf = Buffer.from(gunzipSync(readFileSync(FIXTURE)));
  let offset = buf.length >= 8 && buf.readUInt32LE(0) === META_FRAME_MAGIC ? 8 + buf.readUInt32LE(4) : 0;
  const serverGame = getServerGame("f1-2025");
  const parserState = serverGame.createParserState?.() ?? null;
  const ws = new SegmentCapturingWsAdapter();
  const pipeline = new LiveTelemetryPipeline(new CapturingDbAdapter(), ws, { bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, recorder: new NullSessionRecorderAdapter() });

  while (offset + 4 <= buf.length) {
    const len = buf.readUInt32LE(offset);
    if (offset + 4 + len > buf.length) break;
    const packet = serverGame.tryParse(buf.subarray(offset + 4, offset + 4 + len), parserState);
    offset += 4 + len;
    if (packet) await pipeline.processPacket(packet);
  }
  await pipeline.flushIncompleteLap();
  return ws;
}

function framesByLap(frames: SegmentFrame[]): Map<number, SegmentFrame[]> {
  const laps = new Map<number, SegmentFrame[]>();
  for (const frame of frames) {
    const lap = laps.get(frame.lapNumber);
    if (lap) lap.push(frame);
    else laps.set(frame.lapNumber, [frame]);
  }
  return laps;
}

function expectLastReferenceOnlyAfterFirstLap(available: BroadcastEntry[]): void {
  const firstWithLast = available.findIndex((entry) => entry.inputMarkers!.references.last);
  expect(firstWithLast).toBeGreaterThan(0);
  for (const entry of available.slice(0, firstWithLast)) expect(entry.inputMarkers!.references.last).toBeNull();
}

function expectUpcomingBrakeMarkers(available: BroadcastEntry[]): void {
  const withMarkers = available.map((entry) => entry.inputMarkers!.references.last).filter((ref) => ref?.nextBrake);
  expect(withMarkers.length).toBeGreaterThan(0);
  for (const ref of withMarkers) {
    expect(ref!.nextBrake!.distanceToM).toBeGreaterThanOrEqual(0);
    expect(ref!.lapTimeS).toBeGreaterThan(0);
  }
}

test("replayed multi-lap session publishes live segment timing that advances in order and sums to the lap time", async () => {
  const { segmentFrames: frames } = await replayFixture();
  expect(frames.length).toBeGreaterThan(0);

  const laps = framesByLap(frames);
  const completedLaps = [...laps.keys()].filter((lap) => laps.has(lap + 1) && lap >= 2).sort((a, b) => a - b);
  expect(completedLaps.length).toBeGreaterThan(0);

  for (const lapNumber of completedLaps) {
    const lapFrames = laps.get(lapNumber)!;
    let previousActive = -1;
    for (const frame of lapFrames) {
      const active = frame.segments.activeIndex;
      if (active === null) continue;
      expect(active).toBeGreaterThanOrEqual(previousActive);
      previousActive = active;
    }
    expect(previousActive).toBeGreaterThan(0);

    const lapTime = laps.get(lapNumber + 1)![0].lastLap;
    expect(lapTime).toBeGreaterThan(0);
    const last = lapFrames[lapFrames.length - 1];
    const times = last.segments.segments.map((entry) => entry.timeS);
    expect(times.every((time) => time !== null)).toBe(true);
    const total = times.reduce<number>((sum, time) => sum + (time ?? 0), 0);
    expect(Math.abs(total - lapTime)).toBeLessThan(0.1);
    expect(Math.abs(total - last.currentLap)).toBeLessThan(0.05);
  }
}, { timeout: 180_000 });

test("after the first valid lap, later laps carry reference and delta for each done segment", async () => {
  const { segmentFrames: frames } = await replayFixture();
  const referenced = frames.filter((frame) => frame.segments.referenceLapS !== null);
  expect(referenced.length).toBeGreaterThan(0);

  const firstReferenceLap = Math.min(...referenced.map((frame) => frame.lapNumber));
  expect(firstReferenceLap).toBeGreaterThan(1);
  for (const frame of frames.filter((entry) => entry.lapNumber < firstReferenceLap)) {
    expect(frame.segments.referenceLapS).toBeNull();
  }

  const doneWithDelta = referenced.flatMap((frame) => frame.segments.segments.filter((entry) => entry.state === "done" && entry.deltaS !== null));
  expect(doneWithDelta.length).toBeGreaterThan(0);
  for (const entry of doneWithDelta) {
    expect(entry.referenceS).not.toBeNull();
    expect(entry.deltaS!).toBeCloseTo(entry.timeS! - entry.referenceS!, 6);
  }
}, { timeout: 180_000 });

test("replayed F1 session publishes input markers that appear after the first completed lap", async () => {
  const ws = await replayFixture();

  const frames = ws.broadcastedPackets.filter((entry) => entry.inputMarkers);
  expect(frames.length).toBeGreaterThan(0);
  const available = frames.filter((entry) => entry.inputMarkers!.available);
  expect(available.length).toBeGreaterThan(0);

  expectLastReferenceOnlyAfterFirstLap(available);
  expectUpcomingBrakeMarkers(available);
  expect(available.some((entry) => entry.inputMarkers!.references.last?.lastBrake)).toBe(true);
}, { timeout: 180_000 });
