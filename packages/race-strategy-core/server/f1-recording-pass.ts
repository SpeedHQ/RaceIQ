import type { Row, Transaction } from "@libsql/client";
import { stat } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { client, readClient, readDb } from "@raceiq/db";
import { recordingPasses } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { executeTransactionStatement } from "@raceiq/db/transaction-statements";
import type { CapturedLap, CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { StrategyHistoryUpdatedMessage } from "@raceiq/shared/racing/live/strategy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapMetrics } from "@raceiq/backend-core/lap-analysis/metrics";
import { computeStoredLapMetrics, lapMetricsWrite } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { acquireRecordingLease } from "@raceiq/backend-core/session-capture/recording-lease";
import type { RecordingLease, ReplacedRecording } from "@raceiq/backend-core/session-capture/recording-owner";
import {
  finishInterruptedSwitches,
  isCompactRecording,
  isDamagedRecording,
  isRewritableRecording,
  lacksLapFiles,
  publishRecordingPass,
  readRecordedSession,
  readRecording,
  RecordingChangedError,
  recordingSignature,
  saveRecordingPass,
  type RecordedLapConsumer,
  type RecordedSession,
  type RecordingPassControl,
  type RecordingPassOutcome,
} from "@raceiq/backend-core/session-capture/recording-pass";
import { scheduleReplacedRecordingRemoval } from "@raceiq/backend-core/session-capture/replaced-files";
import { SessionLapConditions } from "./lap-conditions-backfill";
import { ACTIVE_CAPTURE_STATUSES, F1_RECORDING_PASS_VERSION } from "./lap-conditions-queries";
import { clearPaceEvidenceCache } from "./pace-evidence";
import { hasOldStints, markStrategyRebuildFailed } from "./strategy-backfill";
import { publishStrategyChanges } from "./strategy-queries";
import { StrategyLapMismatchError, StrategyRebuild } from "./strategy-rebuild";

/** A recording that changed less than this long ago may belong to a session that is still being saved. */
const SETTLE_MS = 30 * 60 * 1000;

interface F1RecordingPassOptions {
  /** Deletes the files that a converted session no longer uses. */
  removeFiles?: (replaced: ReplacedRecording) => Promise<void> | void;
  shouldStop?: () => boolean;
  settleMs?: number;
  /** Sessions found up to date by earlier runs, with their rows at that time. Their files are not looked at again until the rows change. */
  upToDate?: Map<number, string>;
  onStep?: RecordingPassControl["onStep"];
}

type F1RecordingPassCounts = Record<RecordingPassOutcome | "postponed", number>;

interface StoredPass {
  outcome: RecordingPassOutcome;
  version: string;
  signature: string;
}

/** The recording cannot be read, so trying again only helps after the file changed. */
class DamagedRecordingError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

type SessionResult = RecordingPassOutcome | "postponed" | "current";

interface Candidate {
  id: number;
  /** Everything in the database that says which recording and laps the session has. */
  rows: string;
}

async function f1Sessions(): Promise<Candidate[]> {
  const result = await readClient.execute({
    sql: `SELECT s.id, json_array(s.raw_file, s.capture_manifest_file, s.capture_layout_version, (
        SELECT group_concat(l.id || ':' || l.lap_number || ':' || ifnull(l.raw_byte_offset, '') || ':' || ifnull(l.raw_frame_count, '') || ':' || ifnull(l.capture_chunk_id, ''))
        FROM (SELECT * FROM laps WHERE session_id=s.id ORDER BY id) l)) AS row_state
      FROM sessions s WHERE s.game_id='f1-2025'
      AND EXISTS (SELECT 1 FROM laps l WHERE l.session_id=s.id)
      AND NOT EXISTS (SELECT 1 FROM live_captures c WHERE c.session_id=s.id AND c.status IN (${ACTIVE_CAPTURE_STATUSES.map(() => "?").join(",")}))
      ORDER BY s.id`,
    args: [...ACTIVE_CAPTURE_STATUSES],
  });
  return result.rows.map((row) => ({ id: Number(row.id), rows: String(row.row_state) }));
}

async function storedPass(sessionId: number): Promise<StoredPass | null> {
  const { version, sourceSignature: signature, outcome } = recordingPasses;
  return await readDb.select({ version, signature, outcome }).from(recordingPasses).where(eq(recordingPasses.sessionId, sessionId)).get() ?? null;
}

function createdAtIso({ createdAt }: RecordedSession): string {
  return new Date(/[zZ]|[+-]\d\d:\d\d$/.test(createdAt) ? createdAt : `${createdAt}Z`).toISOString();
}

type StoredWindow = Pick<CapturedLap, "lapNumber" | "rawByteOffset" | "rawFrameCount"> & { id: number };

/** Finds the saved lap that holds most of a detected lap. Older releases could count a frame more or less at its ends. */
function savedLapFor(lap: CapturedLap, saved: readonly StoredWindow[], ordinals: ReadonlyMap<number, number>): StoredWindow | undefined {
  const start = lap.rawByteOffset === null ? undefined : ordinals.get(lap.rawByteOffset);
  if (start === undefined) return undefined;
  return saved.find((candidate) => {
    const savedStart = candidate.rawByteOffset === null ? undefined : ordinals.get(candidate.rawByteOffset);
    if (savedStart === undefined || candidate.lapNumber !== lap.lapNumber) return false;
    const shared = Math.min(start + lap.rawFrameCount, savedStart + candidate.rawFrameCount) - Math.max(start, savedStart);
    return shared * 2 > Math.max(lap.rawFrameCount, candidate.rawFrameCount);
  });
}

/** The saved laps, described by where this version finds them in the recording. */
function detectedLapRows(session: RecordedSession, detected: readonly CapturedLap[], ordinals: ReadonlyMap<number, number>): Row[] {
  const saved = session.laps.map((lap) => ({ ...lap, rawFrameCount: lap.rawFrameCount ?? 0 }));
  return detected.flatMap((lap) => {
    const match = savedLapFor(lap, saved, ordinals);
    return match ? [{ id: match.id, raw_byte_offset: lap.rawByteOffset, raw_frame_count: lap.rawFrameCount, lap_number: lap.lapNumber } as unknown as Row] : [];
  });
}

/** Stints of one session, rebuilt from the packets of a pass. */
class SessionStints {
  readonly rebuild: StrategyRebuild;
  readonly ordinals = new Map<number, number>();
  private readonly session: RecordedSession;

  constructor(session: RecordedSession) {
    this.session = session;
    const driverKey = session.ownership === "mine" ? "local-player" : `unidentified-source:${session.id}`;
    this.rebuild = new StrategyRebuild(session.id, driverKey, createdAtIso(session));
  }

  /** Keeps the stored stints when the recording does not match the saved laps. */
  async write(tx: Transaction, detected: CapturingDbAdapter): Promise<StrategyHistoryUpdatedMessage[]> {
    const { session } = this;
    const { gameId, carId, trackId, ownership } = session;
    const recorded = detected.sessions[0];
    const sameIdentity = !recorded || (recorded.carId || carId) === carId && (recorded.trackId || trackId) === trackId;
    try {
      if (sameIdentity) return await this.rebuild.activate(tx, { gameId, carId, trackId, ownership }, detectedLapRows(session, detected.laps, this.ordinals));
    } catch (error) {
      if (!(error instanceof StrategyLapMismatchError)) throw error;
    }
    await markStrategyRebuildFailed(tx, session.id);
    return [];
  }
}

/** What the stints need to see while the recording is read. */
function stintHooks({ rebuild, ordinals }: SessionStints): Pick<RecordedLapConsumer, "observer" | "callbacks" | "onFrame"> {
  return {
    observer: rebuild,
    callbacks: (detected) => ({
      onLapComplete: (event) => rebuild.prepare(event),
      onLapSaved: (event) => rebuild.saved(event, detected.getCapturedLap(event.lapId)),
    }),
    onFrame: (offset, ordinal) => { ordinals.set(offset, ordinal); },
  };
}

async function lapsWithMetrics(sessionId: number): Promise<Set<number>> {
  const result = await readClient.execute({ sql: "SELECT m.lap_id FROM lap_metrics m JOIN laps l ON l.id=m.lap_id WHERE l.session_id=?", args: [sessionId] });
  return new Set(result.rows.map((row) => Number(row.lap_id)));
}

async function rewriteMode(session: RecordedSession): Promise<"always" | "smaller" | "never"> {
  if (await isCompactRecording(session)) return "never";
  return lacksLapFiles(session) ? "always" : "smaller";
}

/** Converts the files of one session and refreshes what is derived from them, reading the recording once. */
async function passSession(session: RecordedSession, signature: string, previous: StoredPass | null, control: RecordingPassControl): Promise<{ outcome: RecordingPassOutcome; replacedFiles: string[] }> {
  const conditions = await SessionLapConditions.load(session.id, previous?.outcome === "failed");
  const stints = await hasOldStints(session.id) ? new SessionStints(session) : null;
  const measured = previous?.version === F1_RECORDING_PASS_VERSION ? await lapsWithMetrics(session.id) : new Set<number>();
  const metrics: LapMetrics[] = [];
  const consumer: RecordedLapConsumer = {
    async lap(id: number, telemetry: TelemetryPacket[]) {
      conditions?.accept(id, telemetry);
      if (telemetry.length > 0 && !measured.has(id)) {
        metrics.push(await computeStoredLapMetrics({ id, gameId: session.gameId, trackId: session.trackId, carId: session.carId, telemetry }));
      }
    },
    ...(stints ? stintHooks(stints) : {}),
  };
  const read = await rewriteMode(session).then((mode) => readRecording(session, consumer, control, mode)).catch((error) => {
    throw !control.signal.aborted && isDamagedRecording(error) ? new DamagedRecordingError(error) : error;
  });
  stints?.rebuild.finish();
  const { derived, replacedFiles } = await publishRecordingPass({
    session, signature, version: F1_RECORDING_PASS_VERSION, read, control,
    async writeDerived(tx) {
      await conditions?.write(tx);
      for (const lap of metrics) await executeTransactionStatement(tx, lapMetricsWrite(lap));
      return stints ? stints.write(tx, read.capturingDb) : [];
    },
  });
  clearPaceEvidenceCache();
  publishStrategyChanges(derived);
  return { outcome: read.rewritten || await isCompactRecording(session) ? "compact" : "kept", replacedFiles };
}

async function recordOutcome(session: RecordedSession, outcome: RecordingPassOutcome, message: string): Promise<void> {
  await withDatabaseWrite(() => saveRecordingPass(client, session, F1_RECORDING_PASS_VERSION, outcome, message), undefined, "recording pass outcome");
}

async function isSettled(session: RecordedSession, settleMs: number): Promise<boolean> {
  return Date.now() - (await stat(session.rawFile!)).mtimeMs >= settleMs;
}

async function recordingExists({ rawFile }: RecordedSession): Promise<boolean> {
  return rawFile !== null && await Bun.file(rawFile).exists();
}

async function processLeasedSession(sessionId: number, lease: RecordingLease, options: F1RecordingPassOptions): Promise<{ result: SessionResult; replacedFiles: string[] }> {
  const session = await readRecordedSession(sessionId);
  if (!session) return { result: "current", replacedFiles: [] };
  try {
    const signature = await recordingSignature(session);
    const { outcome, replacedFiles } = await passSession(session, signature, await storedPass(sessionId), { signal: lease.signal, onStep: options.onStep });
    return { result: outcome, replacedFiles };
  } catch (error) {
    if (!(error instanceof DamagedRecordingError)) {
      if (!lease.signal.aborted && !(error instanceof RecordingChangedError)) console.warn(`[F1RecordingPass] Session ${sessionId} is tried again later:`, error);
      return { result: "postponed", replacedFiles: [] };
    }
    console.warn(`[F1RecordingPass] Session ${sessionId} keeps its recording as it is:`, error);
    await recordOutcome(session, "failed", error.message.slice(0, 2000));
    return { result: "failed", replacedFiles: [] };
  }
}

function isUsable({ outcome }: StoredPass): boolean {
  return outcome === "compact" || outcome === "kept";
}

async function isUpToDate(session: RecordedSession, stored: StoredPass | null): Promise<boolean> {
  if (stored?.version !== F1_RECORDING_PASS_VERSION) return false;
  // A reprocess that could not cut new lap files leaves the recording itself as it was.
  if (isUsable(stored) && isRewritableRecording(session) && lacksLapFiles(session)) return false;
  return stored.signature === await recordingSignature(session);
}

/** Decides what it can without reading the recording. Null when the session needs a pass. */
async function resultWithoutPass(session: RecordedSession, { id: sessionId, rows }: Candidate, options: F1RecordingPassOptions): Promise<SessionResult | null> {
  const stored = await storedPass(sessionId);
  if (await isUpToDate(session, stored)) {
    // An unusable recording can come back without any change in the database, so its files are checked every time.
    if (isUsable(stored!)) options.upToDate?.set(sessionId, rows);
    return "current";
  }
  if (!await recordingExists(session)) {
    await recordOutcome(session, "missing", "The recording does not exist");
    return "missing";
  }
  if (!isRewritableRecording(session)) {
    await recordOutcome(session, "kept", "The recording is in the format of another app");
    return "kept";
  }
  return await isSettled(session, options.settleMs ?? SETTLE_MS) ? null : "postponed";
}

async function processSession(candidate: Candidate, options: F1RecordingPassOptions): Promise<SessionResult | "busy"> {
  const session = await readRecordedSession(candidate.id);
  if (!session) return "current";
  const known = await resultWithoutPass(session, candidate, options);
  if (known) return known;
  const lease = await acquireRecordingLease();
  if (!lease) return "busy";
  const { result, replacedFiles } = await processLeasedSession(candidate.id, lease, options).finally(() => lease.release());
  if (replacedFiles.length > 0) await (options.removeFiles ?? scheduleReplacedRecordingRemoval)({ sessionId: candidate.id, files: replacedFiles });
  return lease.signal.aborted && result === "postponed" ? "busy" : result;
}

/**
 * Brings every stored F1 recording to the current format and refreshes its lap conditions, stints and insights.
 * Sessions that are up to date are skipped, so this can run again at any time. It ends early while a session records.
 */
export async function runF1RecordingPass(options: F1RecordingPassOptions = {}): Promise<F1RecordingPassCounts> {
  const counts: F1RecordingPassCounts = { compact: 0, kept: 0, failed: 0, missing: 0, postponed: 0 };
  await finishInterruptedSwitches();
  for (const candidate of await f1Sessions()) {
    if (options.shouldStop?.()) break;
    if (options.upToDate?.get(candidate.id) === candidate.rows) continue;
    const result = await processSession(candidate, options).catch((error): SessionResult => {
      console.warn(`[F1RecordingPass] Session ${candidate.id} is tried again later:`, error);
      return "postponed";
    });
    if (result === "busy") {
      counts.postponed++;
      break;
    }
    if (result !== "current") counts[result]++;
    await Bun.sleep(0);
  }
  return counts;
}
