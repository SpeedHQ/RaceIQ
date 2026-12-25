import type { PublishedManifest, WorkerMessage } from "@raceiq/capture-splitting";
import { eq } from "drizzle-orm";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { readDb } from "@raceiq/db";
import { sessionCaptureSplitJobs } from "@raceiq/db/schema";
import { resolveRecordingGameDirectory } from "@raceiq/runtime-config/recording-directory";
import { getQueuedSessionCaptureSplitJobs, claimSessionCaptureSplitJob, setSessionCaptureSplitStagingPath, updateSessionCaptureSplitProgress, failSessionCaptureSplitJob, publishSessionCaptureSplit, validateSessionCaptureSplitRevision, type SessionCaptureSplitWork } from "@raceiq/backend-core/db/session-queries";
import { withSessionCaptureMaintenanceLock } from "@raceiq/backend-core/session-capture/maintenance-lock";
import { isSessionActive } from "@raceiq/backend-core/session-capture/session-activity";
import { beginRecordingStorageImport, getRecordingStorageActivity } from "@raceiq/backend-core/session-capture/storage-activity";
import { shouldHoldStartupSplitMigration } from "./split-migration";
import { runSessionCaptureSplit } from "./split-runner";

let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
let stopped = true;
let shutdownRequested = false;
let activeAbort: AbortController | null = null;
const POLL_MS = 1000;
const RECORDING_CHECK_MS = 50;

async function readSplitSequence(sessionId: number): Promise<number> {
  const job = await readDb.select({ sequence: sessionCaptureSplitJobs.sequence }).from(sessionCaptureSplitJobs)
    .where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).get();
  if (!job) throw Object.assign(new Error("Split job was removed after it was claimed"), { code: "STALE_ATTEMPT" });
  return job.sequence;
}

interface SplitAttempt {
  readonly work: SessionCaptureSplitWork;
  readonly signal: AbortSignal;
  readonly bundleParent: string;
  readonly staging: string;
  readonly final: string;
  sequence: number;
  publicationStarted: boolean;
  finalPublished: boolean;
  yieldedToRecording: boolean;
}

type SplitProgressUpdate = Omit<Parameters<typeof updateSessionCaptureSplitProgress>[0], "sessionId" | "jobId" | "attemptId" | "sourceRevision" | "sequence">;
type SplitProgressMessage = Extract<WorkerMessage, { type: "progress" }>;

function splitError(message: string, code: "STALE_ATTEMPT" | "SOURCE_REVISION"): Error {
  return Object.assign(new Error(message), { code });
}

async function writeAttemptProgress(attempt: SplitAttempt, update: SplitProgressUpdate): Promise<boolean> {
  const { sessionId, jobId, attemptId, sourceRevision } = attempt.work;
  return updateSessionCaptureSplitProgress({ sessionId, jobId, attemptId, sourceRevision, sequence: ++attempt.sequence, ...update });
}

async function claimWork(work: SessionCaptureSplitWork): Promise<AbortController | null> {
  const abort = new AbortController();
  activeAbort = abort;
  let claimed = false;
  try {
    claimed = await claimSessionCaptureSplitJob(work);
  } finally {
    if (!claimed) activeAbort = null;
  }
  return claimed ? abort : null;
}

function createAttempt(work: SessionCaptureSplitWork, signal: AbortSignal): SplitAttempt {
  const attemptKey = `${work.jobId}-${work.attemptId}-${work.sourceRevision}`;
  const bundleParent = join(resolveRecordingGameDirectory(work.gameId, work.ownership), `session-${work.sessionId}`);
  return {
    work, signal, bundleParent,
    staging: join(bundleParent, `${attemptKey}.staging`),
    final: join(bundleParent, attemptKey),
    sequence: 0, publicationStarted: false, finalPublished: false, yieldedToRecording: false,
  };
}

async function prepareStaging(attempt: SplitAttempt): Promise<void> {
  attempt.sequence = await readSplitSequence(attempt.work.sessionId);
  // A requeued attempt reuses its staging path.
  await rm(attempt.staging, { recursive: true, force: true });
  await mkdir(attempt.bundleParent, { recursive: true });
  if (!await setSessionCaptureSplitStagingPath(attempt.work, attempt.staging)) {
    throw splitError("Split staging path was fenced by newer job state", "STALE_ATTEMPT");
  }
}

/** Writes worker progress in order, at once on phase or lap changes and throttled otherwise. */
function createProgressWriter(attempt: SplitAttempt) {
  let progressWrite: Promise<void> = Promise.resolve();
  let pendingProgress: SplitProgressMessage | null = null;
  let progressTimer: ReturnType<typeof setTimeout> | null = null;
  let progressFailure: unknown;
  let lastWorkerPhase: string | null = null;
  let lastCompleted = -1;
  let lastWrittenFrames = 0;
  let totalSourceFrames: number | undefined;
  let progressClosed = false;
  const clearProgressTimer = (): void => {
    clearTimeout(progressTimer ?? undefined);
    progressTimer = null;
  };
  const writeProgress = async (progress: SplitProgressMessage["progress"]): Promise<void> => {
    if (progressFailure) return;
    const accepted = await writeAttemptProgress(attempt, {
      phase: progress.phase === "verify" ? "verifying" : "splitting",
      processedSourceFrames: progress.frames,
      totalSourceFrames,
      completedLapArtifacts: progress.completedLapArtifacts,
      totalLapArtifacts: progress.totalLapArtifacts,
    });
    if (!accepted) progressFailure = splitError("Split progress was fenced by newer job state", "STALE_ATTEMPT");
  };
  const flush = (): Promise<void> => {
    clearProgressTimer();
    const current = pendingProgress;
    pendingProgress = null;
    if (!current) return progressWrite;
    progressWrite = progressWrite.then(() => writeProgress(current.progress)).catch((error) => {
      progressFailure = error;
    });
    return progressWrite;
  };
  return {
    accept(message: WorkerMessage): void {
      if (progressClosed || message.type !== "progress") return;
      const progress = message.progress;
      if (progress.phase === "write") lastWrittenFrames = progress.frames;
      if (progress.phase === "verify") totalSourceFrames = lastWrittenFrames;
      const boundary = progress.phase !== lastWorkerPhase || progress.completedLapArtifacts !== lastCompleted;
      lastWorkerPhase = progress.phase;
      lastCompleted = progress.completedLapArtifacts;
      pendingProgress = message;
      if (boundary) {
        void flush();
      } else if (!progressTimer) {
        progressTimer = setTimeout(() => void flush(), 250);
      }
    },
    async close(): Promise<void> {
      progressClosed = true;
      clearProgressTimer();
      if (attempt.signal.aborted) pendingProgress = null;
      await flush();
    },
    throwIfFailed(): void {
      if (progressFailure) throw progressFailure;
    },
  };
}

async function splitIntoStaging(attempt: SplitAttempt): Promise<PublishedManifest> {
  const { work } = attempt;
  const source = { rawFile: work.sourcePath, source: null, gameId: work.gameId, carId: work.carId, trackId: work.trackId, captureFormatVersion: work.captureFormatVersion };
  const progress = createProgressWriter(attempt);
  let manifest: PublishedManifest;
  try {
    manifest = await runSessionCaptureSplit({
      jobId: work.jobId, attemptId: work.attemptId, sourceRevision: work.sourceRevision,
      outputDirectory: attempt.staging, source, windows: work.windows,
    }, progress.accept, attempt.signal);
  } finally {
    await progress.close();
  }
  progress.throwIfFailed();
  return manifest;
}

async function publishAttempt(attempt: SplitAttempt, manifest: PublishedManifest): Promise<void> {
  const { work, signal, staging, final } = attempt;
  signal.throwIfAborted();
  if (!await writeAttemptProgress(attempt, {
    phase: "publishing",
    completedLapArtifacts: manifest.chunks.filter((chunk) => chunk.kind === "lap").length,
    totalLapArtifacts: work.windows.length,
  })) throw splitError("Split attempt was fenced before publication", "STALE_ATTEMPT");
  signal.throwIfAborted();
  attempt.publicationStarted = true;
  await rename(staging, final);
  attempt.finalPublished = true;
  if (!await validateSessionCaptureSplitRevision(work)) throw splitError("Source revision changed before publication", "SOURCE_REVISION");
  signal.throwIfAborted();
  const published = await publishSessionCaptureSplit(work, join(final, "manifest.json"), manifest, signal);
  if (!published) throw splitError("Split publication rejected by current job/session state", "STALE_ATTEMPT");
}

const FAILURE_CODES: ReadonlyMap<string, string> = new Map([
  ["SOURCE_REVISION", "stale-publication"],
  ["STALE_ATTEMPT", "stale-publication"],
  ["VERIFY", "verification-mismatch"],
  ["GAME", "bootstrap-failed"],
  ["FORMAT", "malformed-capture"],
  ["IO", "source-io"],
]);

function splitErrorCode(error: unknown): string {
  return error && typeof error === "object" && "code" in error ? String(error.code) : "SPLIT";
}

async function reportAttemptFailure(attempt: SplitAttempt, error: unknown): Promise<void> {
  const { work, signal } = attempt;
  const rawCode = splitErrorCode(error);
  const code = FAILURE_CODES.get(rawCode) ?? (attempt.publicationStarted ? "publication-failed" : "worker-failed");
  const message = error instanceof Error ? error.message : String(error);
  if (!signal.aborted) await failSessionCaptureSplitJob(work, code, message);
  if (!signal.aborted && rawCode !== "STALE_ATTEMPT") console.error(`[CaptureSplit] Session ${work.sessionId} failed: ${message}`);
}

async function settleFailedAttempt(attempt: SplitAttempt, error: unknown): Promise<void> {
  await rm(attempt.staging, { recursive: true, force: true }).catch(() => undefined);
  if (attempt.finalPublished) await rm(attempt.final, { recursive: true, force: true }).catch(() => undefined);
  if (attempt.yieldedToRecording) {
    await writeAttemptProgress(attempt, {
      phase: "queued", processedSourceFrames: 0,
      completedLapArtifacts: 0, totalLapArtifacts: attempt.work.windows.length,
    });
    return;
  }
  await reportAttemptFailure(attempt, error);
}

async function execute(work: SessionCaptureSplitWork): Promise<void> {
  const abort = await claimWork(work);
  if (!abort) return;
  const attempt = createAttempt(work, abort.signal);
  const yieldToRecording = (): void => {
    if (attempt.yieldedToRecording || !isSessionActive()) return;
    attempt.yieldedToRecording = true;
    abort.abort();
  };
  // A recording start reports itself active before it waits for the maintenance lock held below.
  const recordingCheck = setInterval(yieldToRecording, RECORDING_CHECK_MS);
  try {
    await prepareStaging(attempt);
    await withSessionCaptureMaintenanceLock(async () => {
      yieldToRecording();
      attempt.signal.throwIfAborted();
      if (!await validateSessionCaptureSplitRevision(work)) throw splitError("Source revision changed before splitting", "SOURCE_REVISION");
      await publishAttempt(attempt, await splitIntoStaging(attempt));
    });
  } catch (error) {
    await settleFailedAttempt(attempt, error);
  } finally {
    clearInterval(recordingCheck);
    activeAbort = null;
  }
}

export async function runSessionCaptureSplitQueueOnce(sessionIds?: ReadonlySet<number>): Promise<boolean> {
  if (running || isSessionActive() || getRecordingStorageActivity().relocating) return false;
  const releaseStorage = beginRecordingStorageImport();
  running = true;
  try {
    if (shutdownRequested) return false;
    const jobs = await getQueuedSessionCaptureSplitJobs();
    if (shutdownRequested) return false;
    let work: SessionCaptureSplitWork | undefined;
    for (const candidate of jobs) {
      if (sessionIds && !sessionIds.has(candidate.sessionId)) continue;
      if (!await shouldHoldStartupSplitMigration(candidate)) {
        work = candidate;
        break;
      }
    }
    if (!work || shutdownRequested || isSessionActive()) return false;
    await execute(work);
    return true;
  } finally {
    running = false;
    releaseStorage();
  }
}

async function poll(): Promise<void> {
  if (stopped) return;
  try {
    await runSessionCaptureSplitQueueOnce();
  } catch (error) {
    console.error("[CaptureSplit] Queue poll failed:", error);
  } finally {
    if (!stopped) timer = setTimeout(() => void poll(), POLL_MS);
  }
}

export function startSessionCaptureSplitManager(): void {
  if (!stopped || shutdownRequested) return;
  stopped = false;
  void poll();
}

export async function stopSessionCaptureSplitManager(): Promise<void> {
  shutdownRequested = true;
  stopped = true;
  clearTimeout(timer ?? undefined);
  timer = null;
  activeAbort?.abort();
  while (running) await Bun.sleep(10);
}
