import { createHash, randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Row, Transaction } from "@libsql/client";
import { eq } from "drizzle-orm";
import { Schema } from "effect";
import { client, readClient, readDb } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { ManifestSchema, type Chunk, type Manifest } from "@raceiq/capture-splitting";
import { isCompactCaptureFile } from "@raceiq/capture-formats/session/compact-reader";
import { syncCreatedDirectories, syncDirectory } from "@raceiq/capture-formats/session/durable-directory";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { LapDetectorCallbacks } from "@raceiq/game-sdk/lap-detection/types";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { resolveRecordingGameDirectory } from "@raceiq/runtime-config/recording-directory";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SessionOwnership } from "@raceiq/shared/racing/sessions/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { recordedLapSelection, recordedLapWindows } from "../db/session-queries";
import { cacheDelete, LapPacketCollector } from "../db/telemetry-replay-storage";
import { CaptureBundleWriter, type CaptureBundle } from "./capture-bundle-writer";
import { detectCaptureLaps, type CaptureFrameRecord, type CaptureReplayRecorder } from "./capture-lap-detection";
import { carryClassificationSource, readClassificationSource } from "./classification-migration";
import { releaseDashboardCaptureCheckpoint, republishPersistedDashboardCaptureFacts } from "./dashboard-processor";
import { persistCaptureManifest } from "./manifest-persistence";
import { RecordedLapCursor, type RecordedLap, type RecordPlacement } from "./recorded-lap-cursor";
import { acquireRecordingLease } from "./recording-lease";
import { recordingOwner, type ReplacedRecording } from "./recording-owner";
import { scheduleReplacedRecordingRemoval } from "./replaced-files";
import { clearCaptureManifestCache, clearSessionCaptureCache, loadCaptureManifest } from "./source-loader";

const MANIFEST_NAME = "capture-manifest.json";

interface RecordedSessionLap {
  id: number;
  lapNumber: number;
  rawByteOffset: number | null;
  rawFrameCount: number | null;
  captureChunkId: string | null;
}

/** The rows of a session that say where its recording is. */
export interface RecordedSession {
  id: number;
  gameId: GameId;
  carId: string;
  trackId: string;
  ownership: SessionOwnership;
  source: string | null;
  createdAt: string;
  rawFile: string | null;
  captureManifestFile: string | null;
  captureArchiveFile: string | null;
  captureLayoutVersion: number | null;
  captureFormatVersion: number | null;
  laps: RecordedSessionLap[];
}

export type RecordingPassOutcome = "compact" | "kept" | "failed" | "missing";

/** The session or its recording changed while the pass read it, so nothing was saved. */
export class RecordingChangedError extends Error {
  constructor(sessionId: number) {
    super(`Session ${sessionId} changed while its recording was read`);
    this.name = "RecordingChangedError";
  }
}

/** Points where a pass can be stopped. Nothing is visible to other readers before `committed`. */
type RecordingPassStep = "reading" | "written" | "verified" | "renamed" | "publishing" | "committed" | "published";

export interface RecordingPassControl {
  signal: AbortSignal;
  onStep?: (step: RecordingPassStep) => Promise<void> | void;
}

const SESSION_SQL = `SELECT id, game_id, car_id, track_id, ownership, source, created_at, raw_file,
  capture_manifest_file, capture_archive_file, capture_layout_version, capture_format_version FROM sessions WHERE id=?`;
const LAPS_SQL = "SELECT id, lap_number, raw_byte_offset, raw_frame_count, capture_chunk_id FROM laps WHERE session_id=? ORDER BY id";

function text(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function integer(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function toRecordedSession(row: Row, laps: readonly Row[]): RecordedSession {
  return {
    id: Number(row.id), gameId: String(row.game_id) as GameId, carId: String(row.car_id), trackId: String(row.track_id),
    ownership: String(row.ownership) as SessionOwnership, source: text(row.source), createdAt: String(row.created_at),
    rawFile: text(row.raw_file), captureManifestFile: text(row.capture_manifest_file), captureArchiveFile: text(row.capture_archive_file),
    captureLayoutVersion: integer(row.capture_layout_version), captureFormatVersion: integer(row.capture_format_version),
    laps: laps.map((lap) => ({
      id: Number(lap.id), lapNumber: Number(lap.lap_number), rawByteOffset: integer(lap.raw_byte_offset),
      rawFrameCount: integer(lap.raw_frame_count), captureChunkId: text(lap.capture_chunk_id),
    })),
  };
}

export async function readRecordedSession(sessionId: number, reader: Pick<Transaction, "execute"> = readClient): Promise<RecordedSession | null> {
  const session = (await reader.execute({ sql: SESSION_SQL, args: [sessionId] })).rows[0];
  if (!session) return null;
  return toRecordedSession(session, (await reader.execute({ sql: LAPS_SQL, args: [sessionId] })).rows);
}

function recordedLaps(session: RecordedSession): RecordedLap[] {
  return session.laps.flatMap(({ id, lapNumber, rawByteOffset, rawFrameCount }) => (
    rawByteOffset === null || !rawFrameCount ? [] : [{ lapId: id, lapNumber, startOffset: rawByteOffset, frameCount: rawFrameCount }]
  ));
}

async function existingFile(path: string): Promise<Stats | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Identifies a recording and the laps cut from it. A pass repeats only when this or its version changes. */
export async function recordingSignature(session: RecordedSession): Promise<string> {
  const hash = createHash("sha256").update(`${JSON.stringify(recordedLaps(session))}`);
  for (const path of await recordingFiles(session)) {
    const info = await existingFile(path);
    hash.update(`\n${basename(path)}:${info ? `${info.size}:${info.mtimeMs}` : "missing"}`);
  }
  return hash.digest("hex");
}

export function isRewritableRecording(session: RecordedSession): boolean {
  const { rawFile } = session;
  return rawFile !== null && session.captureLayoutVersion !== 3
    && (rawFile.endsWith(".bin") || rawFile.endsWith(".bin.gz") || basename(rawFile) === MANIFEST_NAME);
}

/** Every file that only exists for this recording: the recording itself, its lap files and their manifest. */
export async function recordingFiles(session: RecordedSession): Promise<string[]> {
  const files = new Set<string>();
  for (const path of [session.rawFile, session.captureManifestFile, session.captureArchiveFile]) if (path) files.add(resolve(path));
  for (const path of [...files].filter((file) => file.endsWith(".json"))) {
    files.add(`${path}.recovery`);
    const manifest = await loadCaptureManifest(path).catch(() => null);
    if (manifest && "chunks" in manifest && !("archiveFile" in manifest)) for (const chunk of manifest.chunks) files.add(resolve(dirname(path), chunk.path));
  }
  return [...files];
}

/** A lap without packets never gets a lap file. */
function needsLapFile({ rawByteOffset, rawFrameCount, captureChunkId }: RecordedSession["laps"][number]): boolean {
  return rawByteOffset !== null && Boolean(rawFrameCount) && !captureChunkId;
}

/** True when every lap already has its own compact file and nothing else is stored. */
export async function isCompactRecording(session: RecordedSession): Promise<boolean> {
  const { rawFile } = session;
  if (!rawFile || basename(rawFile) !== MANIFEST_NAME || rawFile !== session.captureManifestFile || session.captureLayoutVersion !== 1) return false;
  if (session.laps.some(needsLapFile)) return false;
  const manifest = await loadCaptureManifest(rawFile);
  if ("archiveFile" in manifest) return false;
  for (const chunk of manifest.chunks) if (!await isCompactCaptureFile(Bun.file(join(dirname(rawFile), chunk.path)))) return false;
  return true;
}

/** True when laps can only be read from lap files that do not exist, as after their boundaries moved. */
export function lacksLapFiles(session: RecordedSession): boolean {
  return session.rawFile !== null && basename(session.rawFile) === MANIFEST_NAME
    && (session.captureLayoutVersion === null || session.laps.some(needsLapFile));
}

/** Bytes that the current files take, counting a file that several sessions use once over all of them. */
async function storedBytes(session: RecordedSession): Promise<number> {
  const users = Number((await readClient.execute({ sql: "SELECT COUNT(*) AS users FROM sessions WHERE raw_file=?", args: [session.rawFile] })).rows[0]!.users);
  let bytes = 0;
  for (const path of await recordingFiles(session)) {
    const size = (await existingFile(path))?.size ?? 0;
    bytes += session.rawFile && path === resolve(session.rawFile) ? size / Math.max(1, users) : size;
  }
  return bytes;
}

/** Identity of an original recording, which its new files must keep so its laps can still be uploaded and reprocessed. */
interface OriginalIdentity {
  /** Empty unless the current manifest is the original one. */
  manifest: Partial<Pick<Manifest, "sourceRevision" | "sourceClosed" | "originalActivityId" | "ownerUserId">>;
  laps: ReadonlyMap<string, Partial<Chunk>>;
  /** The current files hold an original lap that is no longer in the database. */
  hasDeletedLaps: boolean;
}

async function readOriginalIdentity(session: RecordedSession): Promise<OriginalIdentity> {
  const source = await readDb.select({ originalActivityId: sessions.originalActivityId, originalSourceRevision: sessions.originalSourceRevision })
    .from(sessions).where(eq(sessions.id, session.id)).get();
  const rows = await readDb.select(recordedLapSelection).from(laps).where(eq(laps.sessionId, session.id)).all();
  const current = session.captureManifestFile ? await loadCaptureManifest(session.captureManifestFile) : null;
  const original = current?.version === 3 && current.originalActivityId !== undefined
    && current.originalActivityId === source?.originalActivityId && current.sourceRevision === source.originalSourceRevision ? current : null;
  const guids = new Set(rows.map((row) => row.lapGuid?.toLowerCase()));
  return {
    manifest: original ? {
      sourceRevision: original.sourceRevision, originalActivityId: original.originalActivityId,
      ...(original.sourceClosed === undefined ? {} : { sourceClosed: original.sourceClosed }),
      ...(original.ownerUserId === undefined ? {} : { ownerUserId: original.ownerUserId }),
    } : {},
    laps: new Map(recordedLapWindows(rows, source).map(({ startByteOffset: _start, frameCount: _count, ...lap }) => (
      [lap.lapId, { ...lap, sourceCoverageComplete: original !== null }]
    ))),
    hasDeletedLaps: original?.chunks.some(({ kind, lapGuid }) => kind === "lap" && lapGuid !== undefined && !guids.has(lapGuid.toLowerCase())) ?? false,
  };
}

function withOriginalIdentity(bundle: CaptureBundle, identity: OriginalIdentity): CaptureBundle {
  const { sourceRevision } = bundle.manifest;
  const chunks = bundle.manifest.chunks.map((chunk) => {
    const lap = chunk.lapId === undefined ? undefined : identity.laps.get(chunk.lapId);
    return lap ? {
      ...chunk, ...lap, sourceRevision,
      sourceCoverageStart: chunk.firstOrdinal, sourceCoverageEnd: chunk.firstOrdinal + chunk.ownedFrameCount!,
    } : chunk;
  });
  return { ...bundle, manifest: Schema.decodeSync(ManifestSchema)({ ...bundle.manifest, ...identity.manifest, chunks }) };
}

/** What a caller derives from the laps while the recording is read. */
export interface RecordedLapConsumer {
  /** One lap as the app opens it. Laps come in the order they were driven. */
  lap?(lapId: number, packets: TelemetryPacket[]): Promise<void> | void;
  callbacks?(detected: CapturingDbAdapter): LapDetectorCallbacks;
  observer?: { breakSegment(): void; ensure(packet: TelemetryPacket): void; observe(packet: TelemetryPacket): void };
  onFrame?(offset: number, ordinal: number): void;
}

interface RewrittenRecording {
  staging: string;
  directory: string;
  bundle: CaptureBundle;
}

interface RecordingPassRead {
  capturingDb: CapturingDbAdapter;
  /** Null when the recording keeps its files. */
  rewritten: RewrittenRecording | null;
}

class RecordingReader implements CaptureReplayRecorder {
  readonly tail: CaptureFrameRecord[] = [];
  private readonly cursor: RecordedLapCursor;
  private readonly packets: LapPacketCollector;
  private readonly writer: CaptureBundleWriter | null;
  private placement: RecordPlacement | null = null;

  constructor(cursor: RecordedLapCursor, packets: LapPacketCollector, writer: CaptureBundleWriter | null) {
    this.cursor = cursor;
    this.packets = packets;
    this.writer = writer;
  }

  beforeRecord(...[record, checkpoint]: Parameters<CaptureReplayRecorder["beforeRecord"]>): Promise<void> | void {
    this.placement = this.cursor.place(record);
    return this.writer?.append(record, this.placement, checkpoint);
  }

  afterRecord(...[record, packet, openFrame]: Parameters<CaptureReplayRecorder["afterRecord"]>): Promise<void> | void {
    const { lap, finishes } = this.placement!;
    if (record.kind !== "frame") {
      const segmentEnded = record.kind === "segment-boundary" || record.kind === "parser-bootstrap";
      return segmentEnded && !lap ? this.packets.finish(null, null) : undefined;
    }
    if (finishes) return this.packets.finish(packet, openFrame()).then(() => this.collect(packet));
    this.collect(packet);
  }

  completionFrame(...[record, packet, openFrame]: Parameters<CaptureReplayRecorder["completionFrame"]>): void {
    if (this.tail.length === 0) this.packets.setCompletion(packet, openFrame());
    this.tail.push(record);
  }

  async finish(): Promise<void> {
    this.cursor.finish();
    await this.packets.finish(null, null);
  }

  private collect(packet: TelemetryPacket | null): void {
    const { lap, startsLap } = this.placement!;
    if (startsLap) this.packets.start(lap!.lapId);
    if (lap && packet) this.packets.add(packet);
  }
}

/**
 * The compact lap files of a recording that was rewritten at a lower rate, and where its laps start in them. The
 * session still uses its old files.
 */
export async function bundleRewrittenRecording(
  session: RecordedSession, rawFile: string, indexes: readonly { lapId: number; rawByteOffset: number; rawFrameCount: number }[],
): Promise<{ manifestPath: string; bundle: CaptureBundle }> {
  const windows = new Map(indexes.map(({ lapId, rawByteOffset, rawFrameCount }) => [lapId, { rawByteOffset, rawFrameCount }]));
  const source: RecordedSession = {
    ...session, rawFile, captureManifestFile: null, captureArchiveFile: null, captureLayoutVersion: null,
    laps: session.laps.map((lap) => ({ ...lap, ...windows.get(lap.id) })),
  };
  const { rewritten } = await readRecording(source, {}, { signal: new AbortController().signal }, "always");
  return { manifestPath: await placeBundle(rewritten!), bundle: rewritten!.bundle };
}

function bundleDirectory(session: RecordedSession): string {
  const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`;
  return join(resolveRecordingGameDirectory(session.gameId, session.ownership), name);
}

/** Moves a finished bundle to its final place and returns its manifest. */
async function placeBundle({ staging, directory }: RewrittenRecording): Promise<string> {
  await rename(staging, directory);
  const manifestPath = join(directory, MANIFEST_NAME);
  // Windows cannot sync a folder, but syncing a file in it also saves the new name of the folder.
  const manifest = await open(manifestPath, "r+");
  try {
    await manifest.sync();
  } finally {
    await manifest.close();
  }
  await syncDirectory(dirname(directory));
  return manifestPath;
}

async function saveManifest(directory: string, bundle: CaptureBundle): Promise<void> {
  await persistCaptureManifest(join(directory, MANIFEST_NAME), bundle.manifest);
  await syncDirectory(directory);
}

/**
 * Reads a recording once, front to back, with one parser. Laps are cut, decoded and, with `rewrite`, stored in new
 * compact files on the way. The new files are checked against what was read, but nothing uses them yet.
 */
export async function readRecording(
  session: RecordedSession, consumer: RecordedLapConsumer, control: RecordingPassControl, rewrite: "always" | "smaller" | "never",
): Promise<RecordingPassRead> {
  const { signal, onStep } = control;
  const directory = bundleDirectory(session);
  const staging = `${directory}.staging`;
  const identity = rewrite === "never" ? null : await readOriginalIdentity(session);
  const writer = !identity || (rewrite === "smaller" && identity.hasDeletedLaps) ? null : new CaptureBundleWriter(staging, session.gameId);
  const game = getServerGame(session.gameId);
  const capturingDb = new CapturingDbAdapter();
  const packets = new LapPacketCollector(game, (lapId, lapPackets) => consumer.lap?.(lapId, lapPackets));
  const reader = new RecordingReader(new RecordedLapCursor(recordedLaps(session)), packets, writer);
  const admission = async (): Promise<boolean> => !signal.aborted;
  let kept = false;
  try {
    if (writer) await syncCreatedDirectories(staging, await mkdir(staging, { recursive: true }));
    await onStep?.("reading");
    const detection = await detectCaptureLaps({
      rawFile: session.rawFile!, source: session.source, gameId: session.gameId,
      carId: session.carId, trackId: session.trackId, captureFormatVersion: session.captureFormatVersion,
    }, game, capturingDb, {
      callbacks: consumer.callbacks?.(capturingDb), observer: consumer.observer, replayCompletionTail: true,
      onFrame: consumer.onFrame, onFrameBatch: admission, recorder: reader,
    });
    if (!detection) signal.throwIfAborted();
    await reader.finish();
    if (!writer) return { capturingDb, rewritten: null };
    const bundle = withOriginalIdentity(await writer.finish(identity!.manifest.sourceRevision ?? randomUUID(), reader.tail), identity!);
    if (rewrite === "smaller" && bundle.storedBytes >= await storedBytes(session)) return { capturingDb, rewritten: null };
    await saveManifest(staging, bundle);
    await onStep?.("written");
    await writer.verify(admission);
    await writer.verifyManifest(join(staging, MANIFEST_NAME), bundle.laps, admission);
    signal.throwIfAborted();
    await onStep?.("verified");
    kept = true;
    return { capturingDb, rewritten: { staging, directory, bundle } };
  } finally {
    if (!kept && writer) {
      await writer.abandon();
      await rm(staging, { recursive: true, force: true });
    }
  }
}

async function assertUnchanged(session: RecordedSession, signature: string, reader?: Pick<Transaction, "execute">): Promise<void> {
  const current = await readRecordedSession(session.id, reader);
  if (!current || JSON.stringify(current) !== JSON.stringify(session) || await recordingSignature(current) !== signature) throw new RecordingChangedError(session.id);
}

async function assertNotInUse(tx: Transaction, sessionId: number): Promise<void> {
  const busy = await tx.execute({
    sql: `SELECT 1 FROM live_captures WHERE session_id=? AND status IN ('recording','finalizing','recovering')
      UNION ALL SELECT 1 FROM session_capture_split_jobs WHERE session_id=? AND status IN ('splitting','verifying','publishing')`,
    args: [sessionId, sessionId],
  });
  if (busy.rows.length > 0) throw new RecordingChangedError(sessionId);
}

/** Points the session and its laps to the new files. */
async function moveSessionToBundle(tx: Transaction, session: RecordedSession, { directory, bundle }: RewrittenRecording): Promise<void> {
  const manifestPath = join(directory, MANIFEST_NAME);
  const classification = await readClassificationSource(tx, session.rawFile!);
  await tx.execute({
    sql: "UPDATE sessions SET raw_file=?, capture_manifest_file=?, capture_archive_file=NULL, capture_layout_version=1 WHERE id=?",
    args: [manifestPath, manifestPath, session.id],
  });
  for (const lap of bundle.laps) {
    await tx.execute({
      sql: `UPDATE laps SET raw_byte_offset=?, raw_frame_count=?, capture_chunk_id=?, source_frame_start=?, source_frame_count=?
        WHERE id=? AND session_id=?`,
      args: [lap.startOffset, lap.frameCount, lap.chunkId, lap.firstFrame, lap.frameCount, lap.lapId, session.id],
    });
  }
  await tx.execute({ sql: "DELETE FROM lap_slice_indexes WHERE lap_id IN (SELECT id FROM laps WHERE session_id=?)", args: [session.id] });
  await tx.execute({ sql: "DELETE FROM session_capture_split_jobs WHERE session_id=?", args: [session.id] });
  await tx.execute({ sql: "UPDATE dashboard_summary_state SET capture_ready=0 WHERE session_id=?", args: [session.id] });
  if (classification) await carryClassificationSource(tx, classification, session.rawFile!, manifestPath);
}

export async function saveRecordingPass(
  reader: Pick<Transaction, "execute">, session: RecordedSession, version: string, outcome: RecordingPassOutcome, message: string | null,
): Promise<void> {
  await reader.execute({
    sql: `INSERT INTO recording_passes(session_id, version, source_signature, outcome, message, finished_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(session_id) DO UPDATE SET version=excluded.version, source_signature=excluded.source_signature,
        outcome=excluded.outcome, message=excluded.message, finished_at=excluded.finished_at`,
    args: [session.id, version, await recordingSignature(session), outcome, message, new Date().toISOString()],
  });
}

interface RecordingPublication<T> {
  session: RecordedSession;
  /** `recordingSignature` of the session when the pass began. */
  signature: string;
  /** Version to remember this pass by; null when only the files were written again. */
  version: string | null;
  read: RecordingPassRead;
  control: RecordingPassControl;
  /** Writes the rows derived from the recording. The laps still have their old positions. */
  writeDerived(tx: Transaction): Promise<T>;
}

async function commitPublication<T>(
  { session, signature, version, read, control, writeDerived }: RecordingPublication<T>, beforeCommit: () => void,
): Promise<T> {
  const { rewritten } = read;
  return withDatabaseWrite(async () => {
    const tx = await client.transaction("write");
    try {
      await assertUnchanged(session, signature, tx);
      await assertNotInUse(tx, session.id);
      const derived = await writeDerived(tx);
      if (rewritten) await moveSessionToBundle(tx, session, rewritten);
      if (version !== null) {
        const stored = (await readRecordedSession(session.id, tx))!;
        await saveRecordingPass(tx, stored, version, await isCompactRecording(stored) ? "compact" : "kept", null);
      }
      await control.onStep?.("publishing");
      control.signal.throwIfAborted();
      beforeCommit();
      await tx.commit();
      return derived;
    } catch (error) {
      await tx.rollback();
      throw error;
    }
  });
}

/**
 * Finishes the switch of sessions whose pass was cut off right after it was saved. Until then the dashboard
 * waits for them.
 */
export async function finishInterruptedSwitches(): Promise<void> {
  const waiting = await readClient.execute(`SELECT d.session_id FROM dashboard_summary_state d
    JOIN recording_passes p ON p.session_id=d.session_id
    WHERE d.capture_dirty=1 AND d.capture_ready=0 AND d.deleted=0 AND NOT EXISTS (
      SELECT 1 FROM live_captures c WHERE c.session_id=d.session_id AND c.status IN ('recording','finalizing','recovering'))`);
  if (waiting.rows.length === 0) return;
  // Compression and downsampling hold this flag for a moment too; none of them runs under the lease.
  const lease = await acquireRecordingLease();
  if (!lease) return;
  try {
    for (const row of waiting.rows) await keepDashboardFacts(Number(row.session_id));
  } finally {
    lease.release();
  }
}

async function keepDashboardFacts(sessionId: number): Promise<void> {
  if (!await republishPersistedDashboardCaptureFacts([sessionId])) await releaseDashboardCaptureCheckpoint(sessionId);
}

/** Deletes the files of a publication that failed, unless the session may use them already. */
async function discardBundle(sessionId: number, { staging, directory }: RewrittenRecording): Promise<void> {
  await rm(staging, { recursive: true, force: true });
  const inUse = await readRecordedSession(sessionId).then((session) => (
    [session?.rawFile, session?.captureManifestFile].some((path) => path && resolve(dirname(path)) === resolve(directory))
  ), () => true);
  if (!inUse) await rm(directory, { recursive: true, force: true });
}

/** Saves the new files and everything derived from them together. Returns the files nothing uses any more. */
export async function publishRecordingPass<T>(publication: RecordingPublication<T>): Promise<{ derived: T; replacedFiles: string[] }> {
  const { session, signature, read: { rewritten }, control } = publication;
  let commitSent = false;
  try {
    await assertUnchanged(session, signature);
    const replacedFiles = rewritten ? await recordingFiles(session) : [];
    if (rewritten) {
      await placeBundle(rewritten);
      await control.onStep?.("renamed");
    }
    const derived = await commitPublication(publication, () => { commitSent = true; });
    await control.onStep?.("committed");
    for (const lap of session.laps) cacheDelete(lap.id);
    if (rewritten) {
      if (session.captureManifestFile) clearCaptureManifestCache(session.captureManifestFile);
      clearSessionCaptureCache();
      await keepDashboardFacts(session.id);
    }
    await control.onStep?.("published");
    return { derived, replacedFiles };
  } catch (error) {
    // An error after the commit was sent does not say whether it was saved. Cleanup deletes the files if it was not.
    if (rewritten && !commitSent) await discardBundle(session.id, rewritten);
    throw error;
  }
}

async function sessionWithoutLapFiles(sessionId: number): Promise<RecordedSession | null> {
  const session = await readRecordedSession(sessionId);
  return session?.gameId === "f1-2025" && lacksLapFiles(session) ? session : null;
}

async function cutLapFiles(sessionId: number, control: RecordingPassControl): Promise<ReplacedRecording | null> {
  const session = await sessionWithoutLapFiles(sessionId);
  if (!session) return null;
  const signature = await recordingSignature(session);
  const read = await readRecording(session, {}, control, "always");
  const { replacedFiles } = await publishRecordingPass({ session, signature, version: null, read, control, writeDerived: async () => undefined });
  return { sessionId, files: replacedFiles };
}

/** The maintenance lock of this thread does not hold off the main thread, so other threads need its lease. */
async function cutLapFilesUnderLease(sessionId: number, onStep: RecordingPassControl["onStep"]): Promise<ReplacedRecording | null> {
  const lease = await acquireRecordingLease();
  if (!lease) throw new Error("The recordings are in use");
  try {
    return await cutLapFiles(sessionId, { signal: lease.signal, onStep });
  } finally {
    lease.release();
  }
}

/**
 * Cuts new lap files after a reprocess moved the laps of a session that has no other recording. On the main thread the
 * caller holds the maintenance lock.
 */
export async function rebuildLapFiles(sessionId: number, onStep?: RecordingPassControl["onStep"]): Promise<void> {
  if (!await sessionWithoutLapFiles(sessionId)) return;
  const replaced = await (recordingOwner()
    ? cutLapFilesUnderLease(sessionId, onStep)
    : cutLapFiles(sessionId, { signal: new AbortController().signal, onStep }));
  if (replaced) scheduleReplacedRecordingRemoval(replaced);
}

/** True when a pass failed because of the recording itself, so trying again cannot help before the file changes. */
export function isDamagedRecording(error: unknown): boolean {
  if (error instanceof RecordingChangedError) return false;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === undefined || code === "ENOENT" || String(code).startsWith("Z_");
}
