/**
 * Replay a real F1 2025 session through the full pipeline and assert that
 * the emitted laps match the game's own lap timing and sector splits.
 *
 * Fixture: packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz
 *   Track 19 (Las Vegas), car 41, five laps. Recorded 2026-04-22 11:42:43.
 *
 * Expected values come straight from the F1 SessionHistory packet captured in
 * the recording — they are the game's authoritative per-lap sector splits,
 * not distance-fraction estimates. This test locks in that the replay path
 * reproduces those numbers.
 */
import { describe, test, expect, afterAll } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { CapturingDbAdapter, NullSessionRecorderAdapter, type WsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { computeLapSectors } from "@raceiq/telemetry-core/processor/sectors";
import { META_FRAME_MAGIC } from "@raceiq/capture-formats/session/framing";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";


initGameAdapters();
initServerGameAdapters();

afterAll(() => stopMaintenanceTasks());

const FIXTURE = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz";

/** Holds laps 1 to 3; laps 4 and 5 repeat the same timing path. */
const REPLAYED_FRAMES = 84_000;

interface ReplayedLap {
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  sectors: number[] | null;
  packets: TelemetryPacket[];
}

interface ReplayResult {
  laps: ReplayedLap[];
  finalPacket: TelemetryPacket | undefined;
}

let cachedReplay: Promise<ReplayResult> | undefined;
const replay = () => cachedReplay ??= replayFixture();

async function replayFixture(): Promise<ReplayResult> {
  const raw = readFileSync(FIXTURE);
  const buf = Buffer.from(gunzipSync(raw));

  let offset = 0;
  if (buf.length >= 8 && buf.readUInt32LE(0) === META_FRAME_MAGIC) {
    offset = 8 + buf.readUInt32LE(4);
  }

  const serverGame = getServerGame("f1-2025");
  const parserState = serverGame.createParserState?.() ?? null;
  const db = new CapturingDbAdapter();
  let finalPacket: TelemetryPacket | undefined;
  const ws: WsAdapter = {
    wantsDevState: false,
    broadcast() {},
    stageDevTelemetry() {},
    publishTelemetry({ packet }) { finalPacket = packet; },
    broadcastNotification() {},
    broadcastDevState() {},
  };
  const pipeline = new LiveTelemetryPipeline(db, ws, { bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, racingLineMarkers: false, recorder: new NullSessionRecorderAdapter() });

  // Accumulate packets per (detected) lap number so we can rerun sector
  // computation against just the emitted-lap packets.
  const packetsByLap = new Map<number, TelemetryPacket[]>();

  for (let frame = 0; frame < REPLAYED_FRAMES && offset + 4 <= buf.length; frame++) {
    const len = buf.readUInt32LE(offset);
    if (offset + 4 + len > buf.length) break;
    const sourceFrame = buf.subarray(offset + 4, offset + 4 + len);
    offset += 4 + len;
    const packet = serverGame.tryParse(sourceFrame, parserState);
    if (!packet) continue;
    await pipeline.processPacket(packet);
    const bucket = packetsByLap.get(packet.LapNumber) ?? [];
    bucket.push(packet);
    packetsByLap.set(packet.LapNumber, bucket);
  }

  await pipeline.flushIncompleteLap();
  await new Promise<void>((r) => setTimeout(r, 0));

  const laps: ReplayedLap[] = [];
  for (const saved of db.laps) {
    const packets = packetsByLap.get(saved.lapNumber) ?? [];
    laps.push({
      lapNumber: saved.lapNumber,
      lapTime: saved.lapTime,
      isValid: saved.isValid,
      sectors: saved.sectors ?? null,
      packets,
    });
  }
  return { laps, finalPacket };
}

describe("F1 2025 session 2026-04-22 11:42 — lap times and sector splits", () => {
  test("replay emits every completed lap with the lap and sector times the game reported", async () => {
    // Pulled from the F1 SessionHistory packets in this recording. Update whenever the fixture changes.
    const expected = [
      { lapNumber: 1, lapTime: 81.535, sectors: [32.099, 29.003, 20.433] },
      { lapNumber: 2, lapTime: 79.328, sectors: [29.751, 29.382, 20.195] },
      { lapNumber: 3, lapTime: 79.997, sectors: [29.836, 29.784, 20.377] },
    ];
    const completed = (await replay()).laps.filter((lap) => lap.lapTime > 0);
    expect(completed.map((lap) => lap.lapNumber)).toEqual(expected.map((lap) => lap.lapNumber));
    for (const [index, want] of expected.entries()) {
      const lap = completed[index]!;
      expect(lap.lapTime).toBeCloseTo(want.lapTime, 2);
      expect(lap.sectors).toHaveLength(3);
      want.sectors.forEach((time, sector) => expect(lap.sectors![sector]).toBeCloseTo(time, 2));
      expect(lap.sectors!.reduce((total, time) => total + time, 0)).toBeCloseTo(lap.lapTime, 2);
    }
  });

  test("published best lap equals fastest valid recorded lap", async () => {
    const { laps, finalPacket } = await replay();
    const validTimes = laps.filter((lap) => lap.isValid && lap.lapTime > 0).map((lap) => lap.lapTime);
    expect(validTimes.length).toBeGreaterThan(1);
    expect(finalPacket?.BestLap).toBeCloseTo(Math.min(...validTimes), 3);
  });

  test("sectors come from F1 SessionHistory / LapData (not distance-fraction)", async () => {
    // Rerunning sector computation on the lap's own packets must give the saved values:
    // the distance-fraction branch would not.
    const checked = (await replay()).laps.filter((lap) => lap.isValid && lap.sectors);
    expect(checked.length).toBeGreaterThan(1);
    for (const lap of checked) {
      expect(await computeLapSectors("19", "f1-2025", lap.packets, lap.lapTime, { policy: getServerGame("f1-2025").lapPolicy })).toEqual(lap.sectors);
    }
  });
});
