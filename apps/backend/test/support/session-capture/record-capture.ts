import { createReadStream } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createGunzip } from "node:zlib";
import { eq, inArray } from "drizzle-orm";
import { DirectSessionRecorderAdapter } from "@raceiq/backend-core/session-capture/direct-recorder";
import { parsePacket, resetParserState, subscribeParserSource } from "@raceiq/backend-core/games/packet-dispatch";
import { LiveTelemetryPipeline } from "@raceiq/backend-core/telemetry/live-pipeline";
import { RealDbAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { loadCaptureManifest } from "@raceiq/backend-core/session-capture/source-loader";
import type { Manifest } from "@raceiq/capture-splitting";
import type { SessionSourceOrigin } from "@raceiq/backend-core/db/session-queries";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { dumpSourceFramesAsync, type DumpSourceFrame } from "@raceiq/test-support/data/dump-source-frames";
import { readRecordingFixtureIndex } from "@raceiq/test-support/data/recording-fixture";
import { recordingFixtureFrames } from "@raceiq/test-support/data/recording-fixture-frames";

const ROOT = resolve(import.meta.dir, "../../../../..");
/** Enough frames after the last wanted lap for a delayed finish and its trailing context. */
const FRAMES_AFTER_LAST_LAP = 256;

export type CaptureFrame = Pick<DumpSourceFrame, "frame" | "frameTimeMs">;

export interface RecordedLap {
  readonly lapId: number;
  readonly path: string;
  readonly chunk: Manifest["chunks"][number];
}

export interface RecordedCapture {
  readonly gameId: GameId;
  readonly sessionIds: readonly number[];
  readonly manifestPaths: readonly string[];
  readonly laps: readonly RecordedLap[];
  readonly frameCount: number;
  dispose(): Promise<void>;
}

/** Source frames of a recording: a `fixture.json` directory index or a gzipped capture or dump. */
export async function* recordingFrames(gameId: GameId, path: string): AsyncGenerator<CaptureFrame> {
  const absolute = join(ROOT, path);
  if (basename(path) === "fixture.json") {
    yield* recordingFixtureFrames(absolute, await readRecordingFixtureIndex(absolute));
    return;
  }
  const input = createReadStream(absolute);
  const decoded = createGunzip();
  input.on("error", (error) => decoded.destroy(error));
  input.pipe(decoded);
  try {
    yield* dumpSourceFramesAsync(gameId, decoded);
  } finally {
    input.destroy();
    decoded.destroy();
  }
}

async function removeCapture(sessionIds: readonly number[], manifestPaths: readonly string[]): Promise<void> {
  if (sessionIds.length > 0) {
    await db.delete(laps).where(inArray(laps.sessionId, [...sessionIds])).run();
    await db.delete(sessions).where(inArray(sessions.id, [...sessionIds])).run();
  }
  for (const path of manifestPaths) await rm(dirname(path), { recursive: true, force: true });
}

/**
 * Plays source frames through the parser, the live pipeline and the direct recorder, and returns the published
 * bundles. Stops shortly after `lapLimit` laps were saved.
 */
export async function recordCapture(
  gameId: GameId,
  frames: AsyncIterable<CaptureFrame> | Iterable<CaptureFrame>,
  { lapLimit = Infinity, recordLmuOpponents = false, sourceOrigin, onSnapshot, onLiveUpdate }: {
    lapLimit?: number;
    recordLmuOpponents?: boolean;
    /** Only laps with origin `native_capture` count as driven on this PC. */
    sourceOrigin?: SessionSourceOrigin;
    /** Called with each packet the parser gives, before the pipeline sees it. */
    onSnapshot?: (packet: TelemetryPacket, frame: Buffer) => void;
    /** Called for each update of the live view, which is only built when this is given. */
    onLiveUpdate?: () => void;
  } = {},
): Promise<RecordedCapture> {
  resetParserState(gameId);
  const failures: unknown[] = [];
  const ws = new class extends NullWsAdapter {
    override publishTelemetry() {
      onLiveUpdate?.();
    }
    override broadcastNotification(event: Record<string, unknown>) {
      if (event.type === "recording-failed" || event.type === "opponent-recording-failed") failures.push(event.error);
    }
  }();
  const manifestPaths = new Set<string>();
  const recorder = new class extends DirectSessionRecorderAdapter {
    override start(started: GameId) {
      super.start(started);
      manifestPaths.add(this.path!);
    }
  }("others", { recordLmuOpponents });
  const adapter = new RealDbAdapter({ notifyDriverProfile: false, sourceOrigin });
  let boundLaps = 0;
  const unbind = adapter.subscribeLapBindings(() => { boundLaps++; });
  const pipeline = new LiveTelemetryPipeline(adapter, ws, { recorder, bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true });
  // Nobody watches this replay, and the live view costs more than recording; the recorded files are the same without it.
  if (!onLiveUpdate) Reflect.set(pipeline, "projector", { project: () => ({}) });
  const unsubscribe = subscribeParserSource((input) => pipeline.captureParserSource(input));
  let frameCount = 0;
  let framesAfterLastLap = 0;
  try {
    for await (const { frame, frameTimeMs } of frames) {
      const packet = parsePacket(frame, frameTimeMs);
      if (packet) {
        onSnapshot?.(packet, frame);
        await pipeline.processPacket(packet, frame, frameTimeMs);
      }
      // Unpaced replay is faster than the disk, and a full write queue fails the recording.
      if ((++frameCount & 127) === 0) {
        await recorder.drainWrites();
        await nextTurn();
      }
      if (boundLaps >= lapLimit && ++framesAfterLastLap >= FRAMES_AFTER_LAST_LAP) break;
    }
  } finally {
    await pipeline.finalizeCurrentSession();
    unsubscribe();
    unbind();
    resetParserState(gameId);
  }
  if (failures.length > 0) throw new Error(`Recording failed: ${failures.join("; ")}`);
  const rows = await db.select({ id: sessions.id, path: sessions.captureManifestFile }).from(sessions)
    .where(inArray(sessions.captureManifestFile, [...manifestPaths])).orderBy(sessions.id).all();
  const recorded: RecordedLap[] = [];
  for (const { id, path } of rows) {
    const manifest = await loadCaptureManifest(path!);
    if (manifest.version !== 3) throw new Error(`Unexpected capture manifest version ${manifest.version}: ${path}`);
    for (const { lapId } of await db.select({ lapId: laps.id }).from(laps).where(eq(laps.sessionId, id)).orderBy(laps.id).all()) {
      const chunk = manifest.chunks.find((candidate) => candidate.kind === "lap" && candidate.lapId === String(lapId));
      if (chunk) recorded.push({ lapId, chunk, path: join(dirname(path!), chunk.path) });
    }
  }
  const sessionIds = rows.map(({ id }) => id);
  return { gameId, sessionIds, manifestPaths: rows.map(({ path }) => path!), laps: recorded, frameCount, dispose: () => removeCapture(sessionIds, [...manifestPaths]) };
}
