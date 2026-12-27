import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { Data, Effect } from "effect";
import { getLapsByIds, getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { deleteSession, enqueueSessionCaptureSplit } from "@raceiq/backend-core/db/session-queries";
import { importSessionFrames } from "@raceiq/backend-core/session-capture/import-pipeline";
import { decompressIfGzipSync, SESSION_SEGMENT_BOUNDARY } from "@raceiq/capture-formats/session/framing";
import { db } from "@raceiq/db";
import { experiments, laps, sessions } from "@raceiq/db/schema";
import { materializeRawFixture } from "@raceiq/test-support/data/materialize-recording-fixtures";
import { runSessionCaptureSplitQueueOnce } from "@raceiq/backend-core/session-capture/split-manager";
import { seedCaptureFrames } from "../support/seed-capture";

const FIXTURE_DIRECTORY = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z";
const FIXTURE_PULL_COMMAND = `bun run fixtures:pull "${FIXTURE_DIRECTORY}/*"`;
const FIXTURE_TIMEOUT_MS = 5 * 60_000;
export const BENCH_GAME_ID = "f1-2025";
const TARGET_LAPS = 10;

export type RecordingLayout = "unsplit" | "bundle";

export interface BenchSession {
  layout: RecordingLayout;
  sessionId: number;
  experimentId: number;
  lapIds: number[];
  frames: number;
}

class FixtureUnavailable extends Data.TaggedError("FixtureUnavailable")<{ readonly message: string; readonly cause: unknown }> {}

function fixturePath(): Promise<string> {
  return Effect.runPromise(Effect.tryPromise({
    try: () => materializeRawFixture(`${FIXTURE_DIRECTORY}/fixture.json`),
    catch: (cause) => new FixtureUnavailable({
      message: `Cannot prepare the F1 recording. Run: ${FIXTURE_PULL_COMMAND}\n${cause instanceof Error ? cause.message : String(cause)}`,
      cause,
    }),
  }).pipe(
    Effect.retry({ times: 1 }),
    Effect.timeoutOrElse({
      duration: FIXTURE_TIMEOUT_MS,
      orElse: () => Effect.fail(new FixtureUnavailable({ message: `Preparing the F1 recording timed out. Run: ${FIXTURE_PULL_COMMAND}`, cause: null })),
    }),
  ));
}

function* repeatedCapture(capture: Buffer, repeats: number) {
  for (let repeat = 0; repeat < repeats; repeat++) {
    if (repeat > 0) yield SESSION_SEGMENT_BOUNDARY;
    yield* seedCaptureFrames(capture);
  }
}

async function importOneSession(frames: Parameters<typeof importSessionFrames>[0]) {
  const imported = await importSessionFrames(frames, BENCH_GAME_ID, {
    requireLaps: true, notifyDriverProfile: false, enqueueCaptureSplits: false,
  });
  const sessionIds = [...new Set(imported.laps.map((lap) => lap.sessionId))];
  if (sessionIds.length !== 1) throw new Error(`Expected laps in one session, found ${sessionIds.length}`);
  return { sessionId: sessionIds[0]!, lapCount: imported.laps.length };
}

async function recordedCapture(sessionId: number): Promise<Buffer> {
  const row = await db.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!row?.rawFile) throw new Error(`Session ${sessionId} has no recording`);
  return decompressIfGzipSync(readFileSync(row.rawFile));
}

async function publishBundle(sessionId: number): Promise<void> {
  if (!await enqueueSessionCaptureSplit(sessionId)) throw new Error(`Session ${sessionId} was not queued for splitting`);
  await runSessionCaptureSplitQueueOnce(new Set([sessionId]));
}

async function assertLayout(sessionId: number, layout: RecordingLayout): Promise<void> {
  const row = await db.select({ version: sessions.captureLayoutVersion, manifest: sessions.captureManifestFile })
    .from(sessions).where(eq(sessions.id, sessionId)).get();
  const published = row?.version != null && row.manifest != null;
  if (published !== (layout === "bundle")) throw new Error(`Session ${sessionId} is not stored as ${layout}`);
}

async function createSession(capture: Buffer, repeats: number, layout: RecordingLayout): Promise<BenchSession> {
  const { sessionId } = await importOneSession(repeatedCapture(capture, repeats));
  if (layout === "bundle") await publishBundle(sessionId);
  await assertLayout(sessionId, layout);

  const lapIds = (await getSessionLaps(BENCH_GAME_ID, sessionId)).map((lap) => lap.id).sort((a, b) => a - b).slice(0, TARGET_LAPS);
  if (lapIds.length !== TARGET_LAPS) throw new Error(`Expected ${TARGET_LAPS} ${layout} laps, found ${lapIds.length}`);
  const decoded = await getLapsByIds(lapIds, { cacheTelemetry: false });
  const unreadable = decoded.filter((lap) => lap.parseError || lap.telemetry.length === 0);
  if (decoded.length !== lapIds.length || unreadable.length > 0) throw new Error(`The ${layout} recording has unreadable laps`);

  const experiment = await db.insert(experiments).values({ gameId: BENCH_GAME_ID, name: `Worker pool benchmark (${layout})` })
    .returning({ id: experiments.id }).get();
  await db.update(laps).set({ experimentId: experiment.id }).where(eq(laps.sessionId, sessionId)).run();
  return { layout, sessionId, experimentId: experiment.id, lapIds, frames: decoded.reduce((sum, lap) => sum + lap.telemetry.length, 0) };
}

/** The recording holds five laps, so its session capture is repeated as extra segments of one session. */
export async function createBenchSessions(): Promise<BenchSession[]> {
  const recording = decompressIfGzipSync(readFileSync(await fixturePath()));
  const source = await importOneSession(seedCaptureFrames(recording));
  const capture = await recordedCapture(source.sessionId);
  await deleteSession(source.sessionId);
  const repeats = Math.ceil(TARGET_LAPS / source.lapCount);
  return [await createSession(capture, repeats, "unsplit"), await createSession(capture, repeats, "bundle")];
}
