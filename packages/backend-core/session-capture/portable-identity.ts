import type { Row, Transaction } from "@libsql/client/sqlite3";
import { createHash, randomUUID, type Hash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { client, readClient, readDb } from "@raceiq/db";
import { laps, sessions, lapGuidReconciliation, liveCaptures, liveCaptureMembers, nativeOriginalSourceClosures } from "@raceiq/db/schema";
import { bindAuthoritativeLapGuidInTransaction } from "@raceiq/db/lap-guid";
import { bindOriginalActivityNativeSourceHash, readOriginalActivitySourceProof, registerVerifiedPortableOriginalInTransaction, retainOriginalLapIdentityInTransaction, type OriginalActivitySourceProof } from "@raceiq/db/original-activity-queries";
import { DASHBOARD_PROCESSOR_VERSION } from "../db/dashboard-summary-queries";
import { dashboardDurationAttribution } from "@raceiq/shared/dashboard-input";
import { withDatabaseTransaction } from "@raceiq/db/write-coordination";
import { resolveRecordingGameDirectory } from "@raceiq/runtime-config/recording-directory";
import type { GameId } from "@raceiq/shared/games/ids";
import { LAP_CLASSIFICATIONS } from "@raceiq/shared/racing/lap-classification";
import { containsSparseCaptureFrames, decompressIfGzipSync, encodeFrameLength, encodeMetaFrame,
  encodeSessionMetadataRecord, encodeSparseCaptureFormatFrame,
  iterateSessionCaptureRecords, MAX_DECOMPRESSED_CAPTURE_BYTES,
  type PortableCaptureIdentity, type PortableLapIdentity, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { decodeStoredBytes } from "@raceiq/capture-formats/session/stored-file";
import { iterateOriginalCapturePartRecords, loadCaptureManifest, resolveLiveLapCaptureArtifact, type SessionCapturePart, type SessionCaptureSource } from "./source-loader";
import type { ImportedLap } from "./import-pipeline";
import { markDashboardCaptureCheckpoint, processDashboardSession } from "./dashboard-processor";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { beginSessionSourceMutation, SessionSourceMutationActiveError } from "./source-mutation-activity";
import { readOnlineRecordingSource, tryBeginOnlineRecordingSourceMutation } from "@raceiq/db/online-recording-source-queries";
import { Schema } from "effect";
import { LiveArchiveMemberSchema, updateNativeRecordDigest, type PublishedManifest } from "@raceiq/capture-splitting";
import { detectGameIdFromBuffer } from "./import-capture";
import { stintSchema } from "./portable-metadata";
import { recordedCaptureFrameClock, recordedCaptureClockAnchor } from "./frame-time";

const finite = z.number().finite();
const count = z.number().int().nonnegative().safe();
const attribution = z.enum(["Self", "Other", "Mixed", "Unknown"]);
const lapClassificationSchema = z.enum(LAP_CLASSIFICATIONS).nullable();
const clockAnchorSchema = z.object({ frameTimeMs: count, utcTimeMs: count.max(8_640_000_000_000_000) }).strict();
const durationSchema = z.object({
  status: z.enum(["available", "unavailable"]),
  elapsedSeconds: finite.nonnegative().nullable(),
  attribution: z.object({ selfSeconds: finite.nonnegative(), otherSeconds: finite.nonnegative(), unknownSeconds: finite.nonnegative(),
    selfObserved: z.boolean(), coverage: z.enum(["complete", "partial", "unavailable"]) }).strict().nullable(),
}).strict().refine((value) => (value.status === "available") === (value.elapsedSeconds !== null)
  && (value.attribution === null || ((value.attribution.selfObserved || value.attribution.selfSeconds === 0)
    && (value.attribution.coverage !== "complete" || value.attribution.unknownSeconds === 0))), "Invalid original duration facts");
const lapSchema = z.object({ lapGuid: z.string().uuid().nullable(), lapNumber: count, lapTime: finite, isValid: z.boolean(), invalidReason: z.string().nullable(),
  lapGuidStatus: z.enum(["resolved", "held_ambiguous"]),
  classification: lapClassificationSchema.default(null),
  rawByteOffset: count, rawFrameCount: count.positive(), sectorTimes: z.array(finite).nullable(), recordedAt: z.string().nullable(), finishedAt: z.string().datetime({ offset: true }).refine((value) => value.endsWith("Z") || value.endsWith("+00:00")).nullable().optional(), createdAt: z.string().min(1),
  trailingContextFrameCount: count.max(1).optional(),
  totalTimeMs: z.number().int().safe().nullable(), sectorTimesMs: z.array(z.number().int().safe()).nullable(),
  driverAttribution: attribution.nullable(), driverAttributionStints: z.array(stintSchema).nullable(), sourceClockDomain: z.string().nullable(), sourceLapStartMs: finite.nullable(), sourceLapEndMs: finite.nullable() }).strict()
  .refine((lap) => lap.rawFrameCount > (lap.trailingContextFrameCount ?? 0), "Portable lap has no owned frames");
const identitySchema = z.object({ schemaVersion: z.literal(1), originalActivityId: z.string().min(1).nullable(), sourceRevision: z.string().min(1).nullable(), ownerUserId: z.string().min(1).nullable(),
  sourceAuthorUserId: z.string().nullable(), sourceAuthorDisplayName: z.string().nullable(), ownership: z.enum(["mine", "others"]),
  representation: z.object({ coordinates: z.literal("capture-byte-v1"), contentHash: z.string().regex(/^sha256:[a-f0-9]{64}$/), kind: z.enum(["original", "partial", "downsample"]) }).strict(),
  originalSource: z.object({ coordinates: z.literal("native-record-v1"), sourceRevision: z.string().min(1), originalLapGuids: z.array(z.string().uuid()), sourceRecordCount: count,
    nativeRecordHash: z.string().regex(/^sha256:[a-f0-9]{64}$/) }).strict().nullable(),
  session: z.object({ createdAt: z.string().min(1), sessionType: z.string().nullable(), driverAttribution: attribution.nullable(), driverAttributionStints: z.array(stintSchema).nullable(),
    frameClock: z.enum(["capture_utc", "unknown"]).optional(), clockAnchor: clockAnchorSchema.nullable().optional(), duration: durationSchema.nullable().optional() }).strict(),
  laps: z.array(lapSchema),
}).strict();
interface NativeSourceSummary { sourceRecordCount: number; nativeRecordHash: string; clockAnchor: { frameTimeMs: number; utcTimeMs: number } | null }
function digest(bytes: Buffer): string { return `sha256:${createHash("sha256").update(bytes).digest("hex")}`; }
function nativeSourceSummary(bytes: Buffer): NativeSourceSummary {
  const hash = createHash("sha256");
  let sourceRecordCount = 0;
  let clockAnchor: NativeSourceSummary["clockAnchor"] = null;
  for (const record of iterateSessionCaptureRecords(bytes, undefined, { strict: true })) {
    updateNativeRecordDigest(hash, record);
    sourceRecordCount++;
    if (record.kind === "clock-anchor") clockAnchor = { frameTimeMs: record.frameTimeMs, utcTimeMs: record.utcTimeMs };
  }
  return { sourceRecordCount, nativeRecordHash: `sha256:${hash.digest("hex")}`, clockAnchor };
}
function writeNativeRecord(record: SessionCaptureRecord, output: Buffer, offset: number): number {
  if (record.kind === "frame") {
    const prefix = encodeFrameLength(record.frame.length, record.frameTimeMs);
    const length = prefix.length + record.frame.length;
    if (offset + length > output.length) throw new Error("Original native source exceeds its closed byte coverage");
    prefix.copy(output, offset);
    record.frame.copy(output, offset + prefix.length);
    return length;
  }
  const marker = encodeSessionMetadataRecord(record);
  if (offset + marker.length > output.length) throw new Error("Original native source exceeds its closed byte coverage");
  marker.copy(output, offset);
  return marker.length;
}

type OriginalCaptureWindow = {
  rawByteOffset: number; rawFrameCount: number; ownedFrameCount?: number; trailingContextFrameCount?: number;
  captureChunkId?: string; sourceFrameStart?: number; sourceFrameCount?: number;
};
interface OriginalCapture { bytes: Buffer; windows: Map<number, OriginalCaptureWindow>; sourceWindows: Map<string, OriginalCaptureWindow> }
type SessionRow = typeof sessions.$inferSelect;
type LapRow = typeof laps.$inferSelect;
type PartChunk = SessionCapturePart["chunk"];

/** What proves a session holds a complete original, before any source bytes are read. */
interface OriginalCaptureProof {
  identity: Pick<OriginalActivitySourceProof, "originalActivityId" | "sourceRevision" | "origin">;
  proof: OriginalActivitySourceProof | null;
  nativeClosure: typeof nativeOriginalSourceClosures.$inferSelect | null | undefined;
  nativeClosureMatches: boolean;
  forReprocess: boolean;
}
interface OriginalPartsSource {
  parts: SessionCapturePart[];
  sourceByteLength: number;
  sourceRecordCount: number;
  genuineNativeClosure: boolean;
  nativeWireCoordinates: boolean;
}
interface OriginalPartsMeasure {
  outputLength: number;
  readonly nativeHash: Hash;
  readonly windows: Map<number, OriginalCaptureWindow>;
  readonly sourceWindows: Map<string, OriginalCaptureWindow>;
}

async function resolveOriginalProof(session: SessionRow, proof: OriginalActivitySourceProof | null, forReprocess: boolean): Promise<OriginalCaptureProof | null> {
  const reprocessesNative = forReprocess && session.nativeCaptureOrigin;
  const nativeClosure = reprocessesNative
    ? await readDb.select().from(nativeOriginalSourceClosures).where(eq(nativeOriginalSourceClosures.sessionId, session.id)).get()
    : null;
  const nativeClosureMatches = nativeClosure != null && nativeClosure.originalActivityId === session.originalActivityId &&
    nativeClosure.sourceRevision === session.originalSourceRevision && nativeClosure.gapCount === 0;
  if (reprocessesNative && !nativeClosureMatches) return null;
  const identity = proof ?? (reprocessesNative && session.originalActivityId && session.originalSourceRevision
    ? { originalActivityId: session.originalActivityId, sourceRevision: session.originalSourceRevision, origin: "native_capture" as const }
    : null);
  return identity && { identity, proof, nativeClosure, nativeClosureMatches, forReprocess };
}

function trailingContextFrames(row: LapRow, owned?: number, knownTrailing = 0): number {
  const value = row.sourceFrameCount === null ? knownTrailing : (row.rawFrameCount ?? 0) - row.sourceFrameCount;
  if (value !== 0 && value !== 1) throw new Error("Original lap ownership window changed");
  if (owned !== undefined && row.rawFrameCount !== owned + value) throw new Error("Original lap ownership window changed");
  return value;
}

async function loadUnsplitOriginal(rawFile: string | null, rows: readonly LapRow[], retainedHash: unknown): Promise<OriginalCapture | null> {
  if (!rawFile || !/\.bin(?:\.gz)?$/.test(rawFile)) return null;
  const bytes = decodeStoredBytes(await readFile(rawFile));
  if (retainedHash !== nativeSourceSummary(bytes).nativeRecordHash) return null;
  const windows = new Map<number, OriginalCaptureWindow>();
  const sourceWindows = new Map<string, OriginalCaptureWindow>();
  for (const row of rows) {
    if (row.rawByteOffset === null || row.rawFrameCount === null) return null;
    const window = { rawByteOffset: row.rawByteOffset, rawFrameCount: row.rawFrameCount,
      ownedFrameCount: row.sourceFrameCount ?? row.rawFrameCount, trailingContextFrameCount: trailingContextFrames(row) };
    windows.set(row.id, window);
    if (row.lapGuid) sourceWindows.set(row.lapGuid.toLowerCase(), window);
  }
  return { bytes, windows, sourceWindows };
}

function originalCaptureBase(session: SessionRow): Omit<SessionCaptureSource, "rawFile"> & { gameId: GameId } {
  return { source: session.source, gameId: session.gameId as GameId, carId: session.carId, trackId: session.trackId, captureFormatVersion: session.captureFormatVersion };
}

async function readLiveOriginalParts(session: SessionRow, { identity }: OriginalCaptureProof): Promise<OriginalPartsSource | null> {
  const base = originalCaptureBase(session);
  const capture = await readDb.select().from(liveCaptures).where(eq(liveCaptures.sessionId, session.id)).get();
  if (!capture || capture.status !== "sealed" || capture.captureEpoch !== identity.sourceRevision ||
      capture.sourceDurableWatermark !== capture.sourceByteLength || capture.metadataDurableWatermark !== capture.sourceByteLength) return null;
  const { sourceByteLength, sourceRecordCount } = capture;
  const members = await readDb.select({ descriptor: liveCaptureMembers.descriptor }).from(liveCaptureMembers)
    .where(eq(liveCaptureMembers.captureEpoch, capture.captureEpoch)).orderBy(liveCaptureMembers.generation).all();
  const parts: SessionCapturePart[] = [];
  for (const value of members) {
    const member = Schema.decodeSync(Schema.fromJsonString(LiveArchiveMemberSchema))(value.descriptor);
    const artifact = resolveLiveLapCaptureArtifact(capture.archivePath, {
      version: 5, gameId: base.gameId, captureEpoch: capture.captureEpoch, attempt: capture.attempt,
      generation: capture.generation, committedArchiveLength: capture.committedArchiveLength,
      sourceDurableWatermark: capture.sourceDurableWatermark, metadataDurableWatermark: capture.metadataDurableWatermark,
      sourceRevision: capture.captureEpoch, sourceByteLength, sourceRecordCount, archiveFile: "capture.bin.gz", sealed: true, member,
    });
    parts.push({ capture: { ...base, rawFile: artifact.path, artifact: artifact.artifact }, chunk: artifact.chunk });
  }
  return { parts, sourceByteLength, sourceRecordCount, nativeWireCoordinates: false,
    genuineNativeClosure: session.nativeCaptureOrigin && identity.origin === "native_capture" };
}

function manifestPart(manifestFile: string, manifest: PublishedManifest, chunk: PartChunk, base: Omit<SessionCaptureSource, "rawFile">): SessionCapturePart {
  const directory = dirname(manifestFile);
  const capture = manifest.version === 4 && "entryName" in chunk
    ? { ...base, rawFile: join(directory, manifest.archiveFile),
      artifact: { archivePath: join(directory, manifest.archiveFile), entryName: chunk.entryName, manifest } }
    : { ...base, rawFile: join(directory, "path" in chunk ? chunk.path : "") };
  return { capture, chunk, manifestPath: manifestFile, manifestSourceRevision: manifest.sourceRevision };
}

async function readManifestOriginalParts(session: SessionRow, { identity, nativeClosureMatches }: OriginalCaptureProof): Promise<OriginalPartsSource | null> {
  const manifestFile = session.captureManifestFile;
  if (!manifestFile) return null;
  const base = originalCaptureBase(session);
  const manifest = await loadCaptureManifest(manifestFile);
  if ((session.captureLayoutVersion === 1 && manifest.version !== 3) ||
      (session.captureLayoutVersion === 2 && manifest.version !== 4) || manifest.gameId !== base.gameId) return null;
  const nativeWireCoordinates = manifest.version === 3 && manifest.sourceCoordinates === "native-wire-v1";
  const genuineNativeClosure = session.nativeCaptureOrigin && identity.origin === "native_capture" && nativeWireCoordinates &&
    (manifest.sourceClosed === true || nativeClosureMatches) &&
    manifest.originalActivityId === identity.originalActivityId && manifest.sourceRevision === identity.sourceRevision;
  return { parts: manifest.chunks.map((chunk) => manifestPart(manifestFile, manifest, chunk, base)),
    sourceByteLength: manifest.sourceByteLength, sourceRecordCount: manifest.sourceRecordCount, genuineNativeClosure, nativeWireCoordinates };
}

function originalPartGuids(parts: readonly SessionCapturePart[]): string[] | null {
  const guids = parts.filter((part) => part.chunk.kind === "lap").map((part) => part.chunk.lapGuid?.toLowerCase()).sort();
  if (guids.some((guid) => !guid) || new Set(guids).size !== guids.length) return null;
  return guids as string[];
}

function coversOriginalLaps({ identity, proof, nativeClosure, forReprocess }: OriginalCaptureProof, partGuids: readonly string[]): boolean {
  if (proof && (forReprocess
    ? proof.originalLapGuids.some((guid) => !partGuids.includes(guid.toLowerCase()))
    : JSON.stringify(partGuids) !== JSON.stringify(proof.originalLapGuids.map((guid) => guid.toLowerCase()).sort()))) return false;
  return !forReprocess || identity.origin !== "native_capture" || nativeClosure?.lapCount === partGuids.length;
}

function addOwnedLapWindow(measure: OriginalPartsMeasure, chunk: PartChunk, guid: string, row: LapRow | undefined): boolean {
  const trailingFrames = chunk.trailingContextFrameCount ?? 0;
  const chunkWindow = { captureChunkId: chunk.id, sourceFrameStart: chunk.sourceStart, sourceFrameCount: chunk.ownedFrameCount! };
  measure.sourceWindows.set(guid, { rawByteOffset: measure.outputLength, rawFrameCount: chunk.ownedFrameCount! + trailingFrames,
    ownedFrameCount: chunk.ownedFrameCount!, trailingContextFrameCount: trailingFrames, ...chunkWindow });
  if (!row) return true;
  if (row.rawFrameCount === null) return false;
  measure.windows.set(row.id, { rawByteOffset: measure.outputLength, rawFrameCount: row.rawFrameCount,
    ownedFrameCount: row.sourceFrameCount ?? chunk.ownedFrameCount!,
    trailingContextFrameCount: trailingContextFrames(row, chunk.ownedFrameCount, trailingFrames), ...chunkWindow });
  return true;
}

function nativeRecordLength(record: SessionCaptureRecord): number {
  return record.kind === "frame" ? record.frame.length + (record.frameTimeMs === undefined ? 4 : 12)
    : encodeSessionMetadataRecord(record).length;
}

async function measureOriginalPart(measure: OriginalPartsMeasure, part: SessionCapturePart, rows: readonly LapRow[], nativeWireCoordinates: boolean): Promise<boolean> {
  const chunk = part.chunk;
  const guid = chunk.kind === "lap" ? chunk.lapGuid?.toLowerCase() : undefined;
  if (chunk.kind === "lap" && (!guid || chunk.ownedFrameByteOffset == null || chunk.ownedFrameCount == null)) return false;
  const row = guid ? rows.find((candidate) => candidate.lapGuid?.toLowerCase() === guid) : undefined;
  let wireLength = 0;
  for await (const record of iterateOriginalCapturePartRecords(part)) {
    if (record.kind === "frame" && guid && record.offset === chunk.ownedFrameByteOffset
      && !addOwnedLapWindow(measure, chunk, guid, row)) return false;
    updateNativeRecordDigest(measure.nativeHash, record);
    const length = nativeRecordLength(record);
    wireLength += length;
    measure.outputLength += length;
    if (!Number.isSafeInteger(measure.outputLength) || measure.outputLength > MAX_DECOMPRESSED_CAPTURE_BYTES) return false;
  }
  return !nativeWireCoordinates || wireLength === chunk.sourceByteEnd - chunk.sourceByteStart;
}

/** Size/hash pass keeps decompression streaming; the complete result is allocated only once, by the copy pass. */
async function measureOriginalParts(source: OriginalPartsSource, rows: readonly LapRow[], lapPartCount: number, headerLength: number): Promise<OriginalPartsMeasure | null> {
  const { parts, sourceByteLength, sourceRecordCount } = source;
  const measure: OriginalPartsMeasure = { outputLength: headerLength, nativeHash: createHash("sha256"), windows: new Map(), sourceWindows: new Map() };
  let sourceOrdinal = 0;
  let sourceOffset = parts[0]?.chunk.sourceByteStart ?? sourceByteLength;
  for (const part of parts) {
    const { chunk } = part;
    if (chunk.sourceStart !== sourceOrdinal || chunk.sourceByteStart !== sourceOffset || chunk.sourceEnd - chunk.sourceStart !== chunk.recordCount) return null;
    if (!await measureOriginalPart(measure, part, rows, source.nativeWireCoordinates)) return null;
    sourceOrdinal = chunk.sourceEnd;
    sourceOffset = chunk.sourceByteEnd;
  }
  if (sourceOrdinal !== sourceRecordCount || sourceOffset !== sourceByteLength ||
      measure.windows.size !== rows.length || measure.sourceWindows.size !== lapPartCount) return null;
  return measure;
}

async function copyOriginalParts(parts: readonly SessionCapturePart[], header: Buffer, outputLength: number, nativeRecordHash: string): Promise<Buffer | null> {
  const output = Buffer.allocUnsafe(outputLength);
  header.copy(output);
  let offset = header.length;
  const copiedHash = createHash("sha256");
  for (const part of parts) {
    for await (const record of iterateOriginalCapturePartRecords(part)) {
      updateNativeRecordDigest(copiedHash, record);
      offset += writeNativeRecord(record, output, offset);
    }
  }
  return offset === output.length && `sha256:${copiedHash.digest("hex")}` === nativeRecordHash ? output : null;
}

async function loadOriginalFromParts(source: OriginalPartsSource, original: OriginalCaptureProof, rows: readonly LapRow[], retainedHash: unknown): Promise<OriginalCapture & { nativeRecordHash: string } | null> {
  if (typeof retainedHash !== "string" && !source.genuineNativeClosure) return null;
  const partGuids = originalPartGuids(source.parts);
  if (!partGuids || !coversOriginalLaps(original, partGuids)) return null;
  const header = Buffer.concat([encodeMetaFrame(), encodeSparseCaptureFormatFrame()]);
  const measure = await measureOriginalParts(source, rows, partGuids.length, header.length);
  if (!measure) return null;
  const nativeRecordHash = `sha256:${measure.nativeHash.digest("hex")}`;
  if (typeof retainedHash === "string" && retainedHash !== nativeRecordHash) return null;
  const bytes = await copyOriginalParts(source.parts, header, measure.outputLength, nativeRecordHash);
  return bytes && { bytes, windows: measure.windows, sourceWindows: measure.sourceWindows, nativeRecordHash };
}

export async function loadFullOriginalPortableCapture(
  sessionId: number,
  options: { forReprocess?: boolean } = {},
): Promise<OriginalCapture | null> {
  const proof = await readOriginalActivitySourceProof(sessionId, {
    includeBorrowed: true, allowDeletedOriginalLaps: options.forReprocess,
  });
  const session = await readDb.select().from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!session || session.downsampledFrequencyHz !== null) return null;
  const original = await resolveOriginalProof(session, proof, options.forReprocess === true);
  if (!original) return null;
  const rows = await readDb.select().from(laps).where(eq(laps.sessionId, sessionId)).all();
  const retained = await readClient.execute({ sql: "SELECT native_source_hash FROM original_activity_sources WHERE original_activity_id=?", args: [original.identity.originalActivityId] });
  const retainedHash = retained.rows[0]?.native_source_hash;
  if (session.captureLayoutVersion !== 1 && session.captureLayoutVersion !== 2 && session.captureLayoutVersion !== 3) {
    return loadUnsplitOriginal(session.rawFile, rows, retainedHash);
  }
  const source = session.captureLayoutVersion === 3
    ? await readLiveOriginalParts(session, original) : await readManifestOriginalParts(session, original);
  const loaded = source && await loadOriginalFromParts(source, original, rows, retainedHash);
  if (!loaded) return null;
  const { nativeRecordHash, ...capture } = loaded;
  if (!options.forReprocess) await bindOriginalActivityNativeSourceHash(sessionId, nativeRecordHash);
  return capture;
}

async function readOriginalDuration(session: typeof sessions.$inferSelect): Promise<PortableCaptureIdentity["session"]["duration"]> {
  if (session.verifiedOriginalDurationJson !== null) return durationSchema.parse(JSON.parse(session.verifiedOriginalDurationJson));
  const measured = await readClient.execute({ sql: `SELECT d.duration_status,d.elapsed_seconds,d.duration_attribution_json
        FROM dashboard_session_summaries d JOIN dashboard_summary_state st ON st.session_id=d.session_id
        WHERE d.session_id=? AND d.source_revision=st.source_revision AND st.published_revision=st.source_revision
          AND st.processor_version=? AND st.metadata_dirty=0 AND st.capture_dirty=0 AND st.deleted=0`,
  args: [session.id, DASHBOARD_PROCESSOR_VERSION] });
  const row = measured.rows[0];
  if (!row || (row.duration_status !== "available" && row.duration_status !== "unavailable")) return null;
  return durationSchema.parse({ status: row.duration_status, elapsedSeconds: row.elapsed_seconds,
    attribution: dashboardDurationAttribution(row.duration_attribution_json) });
}

/** Exact saved identity/native attribution; no name/time matching or new IDs on export. */
export async function buildPortableCaptureIdentity(sessionId: number, bytes: Buffer,
  exportedWindows: readonly { lapId: number; rawByteOffset: number; rawFrameCount: number; trailingContextFrameCount?: number }[]): Promise<PortableCaptureIdentity> {
  const session = await readDb.select().from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!session) throw new Error("Original session disappeared during export");
  const rows = await readDb.select().from(laps).where(eq(laps.sessionId, sessionId)).all();
  const reconciliation = await readDb.select({ lapId: lapGuidReconciliation.lapId, lapGuid: lapGuidReconciliation.lapGuid,
    sourceGuid: lapGuidReconciliation.sourceGuid, status: lapGuidReconciliation.status }).from(lapGuidReconciliation)
    .innerJoin(laps, eq(laps.id, lapGuidReconciliation.lapId)).where(eq(laps.sessionId, sessionId)).all();
  const reconciledById = new Map(reconciliation.map((row) => [row.lapId, row]));
  const proof = await readOriginalActivitySourceProof(sessionId, { includeBorrowed: true });
  const metadata: PortableLapIdentity[] = exportedWindows.map((window) => {
    const lap = rows.find((row) => row.id === window.lapId);
    if (!lap) throw new Error("Original lap disappeared during export");
    const resolved = reconciledById.get(lap.id);
    const lapGuidStatus = resolved?.status === "resolved" && resolved.lapGuid === lap.lapGuid
      && (resolved.sourceGuid === null || resolved.sourceGuid === lap.lapGuid) ? "resolved" : "held_ambiguous";
    return { lapGuid: lap.lapGuid, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, invalidReason: lap.invalidReason, classification: lap.classification,
      lapGuidStatus,
      rawByteOffset: window.rawByteOffset, rawFrameCount: window.rawFrameCount, sectorTimes: lap.sectorTimes, recordedAt: lap.recordedAt, finishedAt: lap.sourceFinishedAt, createdAt: lap.createdAt,
      ...(window.trailingContextFrameCount === undefined ? {} : { trailingContextFrameCount: window.trailingContextFrameCount }),
      totalTimeMs: lap.totalTimeMs, sectorTimesMs: lap.sectorTimesMs,
      driverAttribution: lap.driverAttribution, driverAttributionStints: lap.driverAttributionStints,
      sourceClockDomain: lap.sourceClockDomain, sourceLapStartMs: lap.sourceLapStartMs, sourceLapEndMs: lap.sourceLapEndMs };
  });
  const guids = metadata.map((lap) => lap.lapGuid).sort();
  const retained = proof ? await readClient.execute({ sql: "SELECT native_source_hash FROM original_activity_sources WHERE original_activity_id=?", args: [proof.originalActivityId] }) : null;
  const nativeSource = inspectPortableWindows(bytes, metadata);
  const complete = proof !== null && retained?.rows[0]?.native_source_hash === nativeSource.nativeRecordHash
    && guids.length === proof.originalLapGuids.length && guids.every((guid, index) => guid === proof.originalLapGuids[index]);
  const duration = complete ? await readOriginalDuration(session) : null;
  const identity: PortableCaptureIdentity = {
    schemaVersion: 1, originalActivityId: session.originalActivityId, ownerUserId: session.ownerUserId,
    sourceRevision: session.originalSourceRevision ?? proof?.sourceRevision ?? null,
    // A full relay remains the original author's source, not the exporting viewer's capture.
    sourceAuthorUserId: session.sourceAuthorUserId, sourceAuthorDisplayName: session.sourceAuthorDisplayName, ownership: complete ? "mine" : session.ownership,
    representation: { coordinates: "capture-byte-v1", contentHash: digest(bytes), kind: session.downsampledFrequencyHz !== null ? "downsample" : complete ? "original" : "partial" },
    originalSource: complete ? { coordinates: "native-record-v1", sourceRevision: proof.sourceRevision, originalLapGuids: proof.originalLapGuids,
      sourceRecordCount: nativeSource.sourceRecordCount, nativeRecordHash: nativeSource.nativeRecordHash } : null,
    session: { createdAt: session.createdAt, sessionType: session.sessionType, driverAttribution: session.driverAttribution, driverAttributionStints: session.driverAttributionStints,
      frameClock: recordedCaptureFrameClock(session), clockAnchor: nativeSource.clockAnchor ?? recordedCaptureClockAnchor(session.captureClockAnchorJson), duration },
    laps: metadata,
  };
  return validatePortableCoverage(identitySchema.parse(identity), nativeSource);
}

interface PortableWindowCursor {
  readonly windows: readonly PortableLapIdentity[];
  nextWindow: number;
  ownedRemaining: number;
  trailingRemaining: number;
}

function openPortableWindow(cursor: PortableWindowCursor, lap: PortableLapIdentity): void {
  if (cursor.ownedRemaining > 0) throw new Error("Portable lap frame windows overlap");
  const trailing = lap.trailingContextFrameCount ?? 0;
  if (trailing !== 0 && trailing !== 1) throw new Error("Invalid portable completion context");
  cursor.trailingRemaining = trailing;
  cursor.ownedRemaining = lap.rawFrameCount - trailing;
  if (cursor.ownedRemaining <= 0) throw new Error("Portable lap has no owned frames");
  cursor.nextWindow++;
}

/** Lap offsets may start at the ACC Broadcast records that prefix their first frame. */
function recordStartOffset(record: SessionCaptureRecord): number {
  return record.kind === "frame" ? record.prefixOffset ?? record.offset : record.offset;
}

function acceptPortableRecord(cursor: PortableWindowCursor, record: SessionCaptureRecord): void {
  if (record.kind === "acc-broadcast" || record.kind === "acc-broadcast-malformed") return;
  const next = cursor.windows[cursor.nextWindow];
  if (next && next.rawByteOffset < recordStartOffset(record)) throw new Error("Portable lap frame window is missing");
  if (record.kind !== "frame") {
    if (cursor.ownedRemaining > 0 || cursor.trailingRemaining > 0) throw new Error("Portable lap crosses a source boundary");
    return;
  }
  if (cursor.ownedRemaining === 0 && cursor.trailingRemaining > 0) cursor.trailingRemaining--;
  if (next && (next.rawByteOffset === record.offset || next.rawByteOffset === record.prefixOffset)) openPortableWindow(cursor, next);
  if (cursor.ownedRemaining > 0) cursor.ownedRemaining--;
}

function inspectPortableWindows(bytes: Buffer, laps: readonly PortableLapIdentity[]): NativeSourceSummary {
  if (!containsSparseCaptureFrames(bytes)) throw new Error("Portable capture content identity mismatch");
  const cursor: PortableWindowCursor = {
    windows: [...laps].sort((a, b) => a.rawByteOffset - b.rawByteOffset), nextWindow: 0, ownedRemaining: 0, trailingRemaining: 0,
  };
  const hash = createHash("sha256");
  let recordCount = 0;
  let clockAnchor: NativeSourceSummary["clockAnchor"] = null;
  for (const record of iterateSessionCaptureRecords(bytes, undefined, { strict: true })) {
    updateNativeRecordDigest(hash, record);
    recordCount++;
    if (record.kind === "clock-anchor") clockAnchor = { frameTimeMs: record.frameTimeMs, utcTimeMs: record.utcTimeMs };
    acceptPortableRecord(cursor, record);
  }
  if (cursor.ownedRemaining > 0 || cursor.trailingRemaining > 0 || cursor.nextWindow !== cursor.windows.length) throw new Error("Portable lap frame window is truncated or missing");
  const nativeRecordHash = `sha256:${hash.digest("hex")}`;
  return { sourceRecordCount: recordCount, nativeRecordHash, clockAnchor };
}

function adoptCapturedClockAnchor(session: PortableCaptureIdentity["session"], captured: NativeSourceSummary["clockAnchor"]): void {
  const savedAnchor = session.clockAnchor;
  if (captured) {
    if (savedAnchor && (savedAnchor.frameTimeMs !== captured.frameTimeMs || savedAnchor.utcTimeMs !== captured.utcTimeMs)) {
      throw new Error("Portable clock anchor conflicts with captured source metadata");
    }
    session.clockAnchor = captured;
  }
  if (session.frameClock === "capture_utc" && session.clockAnchor
    && session.clockAnchor.frameTimeMs !== session.clockAnchor.utcTimeMs) throw new Error("Portable UTC frame-clock mapping conflicts with its source anchor");
}
function validateLapIdentities(laps: readonly PortableLapIdentity[]): Set<string> {
  const guids = new Set<string>();
  for (const lap of laps) {
    if (lap.lapGuid !== null && (lap.lapGuid !== lap.lapGuid.toLowerCase() || guids.has(lap.lapGuid))) throw new Error("Duplicate or noncanonical portable lap GUID");
    if (lap.lapGuid) guids.add(lap.lapGuid);
    if (lap.sourceLapStartMs !== null && lap.sourceLapEndMs !== null && lap.sourceLapEndMs < lap.sourceLapStartMs) throw new Error("Portable native lap interval is invalid");
  }
  return guids;
}
function hasCompleteOriginalSource(identity: PortableCaptureIdentity, nativeSource: NativeSourceSummary, guids: ReadonlySet<string>): boolean {
  const source = identity.originalSource;
  if (!identity.originalActivityId || identity.ownership !== "mine" || !source) return false;
  return source.sourceRecordCount === nativeSource.sourceRecordCount
    && source.nativeRecordHash === nativeSource.nativeRecordHash
    && identity.sourceRevision === source.sourceRevision
    && guids.size === identity.laps.length && source.originalLapGuids.length === guids.size
    && identity.laps.every((lap) => lap.lapGuidStatus === "resolved")
    && new Set(source.originalLapGuids).size === guids.size && source.originalLapGuids.every((guid) => guids.has(guid));
}
function validatePortableCoverage(identity: PortableCaptureIdentity, nativeSource: NativeSourceSummary): PortableCaptureIdentity {
  adoptCapturedClockAnchor(identity.session, nativeSource.clockAnchor);
  const guids = validateLapIdentities(identity.laps);
  if (identity.representation.kind === "original") {
    if (!hasCompleteOriginalSource(identity, nativeSource, guids)) throw new Error("Portable original source membership is incomplete");
  } else {
    if (identity.originalSource !== null) throw new Error("Transformed portable capture cannot claim complete original coverage");
    if (identity.laps.length === 0) throw new Error("Empty portable capture requires complete original source proof");
    if (identity.session.duration != null) throw new Error("Partial portable capture cannot replace original duration facts");
  }
  return identity;
}

export function validatePortableCaptureIdentity(bytes: Buffer, input: unknown): PortableCaptureIdentity {
  const identity = identitySchema.parse(input);
  if (digest(bytes) !== identity.representation.contentHash) throw new Error("Portable capture content identity mismatch");
  return validatePortableCoverage(identity, inspectPortableWindows(bytes, identity.laps));
}

async function insertPortableLap(tx: Transaction, sessionId: number, lap: PortableLapIdentity, identity: PortableCaptureIdentity): Promise<number> {
  const inserted = await tx.execute({ sql: `INSERT INTO laps(session_id,lap_number,lap_time,is_valid,invalid_reason,raw_byte_offset,raw_frame_count,source_frame_count,sector_times,recorded_at,source_finished_at,created_at,driver_attribution,driver_attribution_stints,source_clock_domain,source_lap_start_ms,source_lap_end_ms,total_time_ms,sector_times_ms,classification)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`, args: [sessionId, lap.lapNumber, lap.lapTime, lap.isValid ? 1 : 0, lap.invalidReason, lap.rawByteOffset, lap.rawFrameCount,
      lap.rawFrameCount - (lap.trailingContextFrameCount ?? 0), lap.sectorTimes === null ? null : JSON.stringify(lap.sectorTimes), lap.recordedAt, lap.finishedAt ?? null, lap.createdAt, lap.driverAttribution, lap.driverAttributionStints === null ? null : JSON.stringify(lap.driverAttributionStints), lap.sourceClockDomain, lap.sourceLapStartMs, lap.sourceLapEndMs,
      lap.totalTimeMs, lap.sectorTimesMs === null ? null : JSON.stringify(lap.sectorTimesMs), lap.classification ?? null] });
  const lapId = Number(inserted.rows[0]!.id);
  if (lap.lapGuid && lap.lapGuidStatus === "resolved") {
    await bindAuthoritativeLapGuidInTransaction(tx, lapId, lap.lapGuid);
  } else {
    await tx.execute({ sql: "UPDATE laps SET lap_guid=? WHERE id=?", args: [lap.lapGuid, lapId] });
    await tx.execute({ sql: "INSERT INTO lap_guid_reconciliation(lap_id,lap_guid,status) VALUES(?,?,'held_ambiguous')", args: [lapId, lap.lapGuid] });
  }
  if (lap.lapGuid) await retainOriginalLapIdentityInTransaction(tx, lap.lapGuid, identity.originalActivityId, identity.ownerUserId, identity.sourceRevision);
  return lapId;
}

async function registerPortableOriginal(tx: Transaction, sessionId: number, identity: PortableCaptureIdentity): Promise<boolean> {
  if (identity.representation.kind !== "original" || !identity.originalSource || !identity.originalActivityId) return false;
  await registerVerifiedPortableOriginalInTransaction(tx, sessionId, {
    schemaVersion: 1, originalActivityId: identity.originalActivityId, sourceRevision: identity.originalSource.sourceRevision,
    originalLapGuids: identity.originalSource.originalLapGuids, ownerUserId: identity.ownerUserId, coverage: "complete", origin: "verified_portable",
  }, identity.originalSource.nativeRecordHash);
  return true;
}

async function preservePortableSourceFacts(tx: Transaction, sessionId: number, identity: PortableCaptureIdentity): Promise<void> {
  const duration = identity.representation.kind === "original" && identity.originalSource ? identity.session.duration : null;
  const prior = (await tx.execute({ sql: "SELECT native_capture_origin,capture_format_version,capture_frame_clock,capture_clock_anchor_json FROM sessions WHERE id=?", args: [sessionId] })).rows[0];
  const priorAnchor = recordedCaptureClockAnchor(prior?.capture_clock_anchor_json);
  const incomingAnchor = identity.session.clockAnchor;
  const utcClock = prior?.capture_frame_clock === "capture_utc" || (prior?.native_capture_origin === 1 && prior.capture_format_version === 1)
    || identity.session.frameClock === "capture_utc";
  if (incomingAnchor && ((priorAnchor && priorAnchor.utcTimeMs - priorAnchor.frameTimeMs !== incomingAnchor.utcTimeMs - incomingAnchor.frameTimeMs)
    || (utcClock && incomingAnchor.utcTimeMs !== incomingAnchor.frameTimeMs))) throw new Error("Portable clock mapping conflicts with retained original source");
  if (utcClock && priorAnchor && priorAnchor.utcTimeMs !== priorAnchor.frameTimeMs) throw new Error("Portable UTC frame clock conflicts with retained source anchor");
  await tx.execute({ sql: `UPDATE sessions SET capture_frame_clock=COALESCE(?,capture_frame_clock),
    capture_clock_anchor_json=COALESCE(capture_clock_anchor_json,?),
    verified_original_duration_json=COALESCE(?,verified_original_duration_json) WHERE id=?`,
    args: [identity.session.frameClock === "capture_utc" ? "capture_utc" : null,
      identity.session.clockAnchor == null ? null : JSON.stringify(identity.session.clockAnchor), duration == null ? null : JSON.stringify(duration), sessionId] });
}

type PortableImportContext = { gameId: GameId; carId: string; trackId: string; ownership?: "mine" | "others" };
interface PortableImportJob {
  readonly identity: PortableCaptureIdentity;
  readonly context: PortableImportContext;
  readonly path: string;
  readonly admittedSessionIds: ReadonlySet<number>;
  markActive(sessionId: number): void;
  /** Whether a session row now points at the written source file. */
  used: boolean;
}
interface ExistingPortableLap { row: Row; lap: PortableLapIdentity }
interface PortableCaptureRegistration { packetCount: number; laps: ImportedLap[]; sessionIds: readonly number[] }
interface RegisteredPortableCapture extends PortableCaptureRegistration { releaseSourceMutations(): void }

/** Register preserved rows directly: no detector or timing recomputation, all identity writes atomic. */
export async function importPortableCapture(bytesInput: Buffer, input: unknown, context: PortableImportContext): Promise<RegisteredPortableCapture> {
  return withSessionCaptureMaintenanceLock(() => registerPortableCapture(bytesInput, input, context));
}
function assertPortableGame(bytes: Buffer, identity: PortableCaptureIdentity, gameId: GameId): void {
  const detectedGame = detectGameIdFromBuffer(bytes);
  if (detectedGame === gameId) return;
  // A genuinely empty source has no native packet from which to infer a game.
  // Keep its declared container context; never manufacture a lap or source identity.
  if (identity.laps.length !== 0 || detectedGame !== null) throw new Error("Portable capture game identity cannot be verified");
  for (const record of iterateSessionCaptureRecords(bytes, undefined, { strict: true })) {
    if (record.kind === "frame") throw new Error("Portable capture game identity cannot be verified");
  }
}
async function findLocalOriginalSessions(identity: PortableCaptureIdentity): Promise<Set<number>> {
  const sessionIds = new Set<number>();
  for (const lap of identity.laps) {
    if (!lap.lapGuid) continue;
    const matches = await readDb.select({ sessionId: laps.sessionId }).from(laps).where(eq(laps.lapGuid, lap.lapGuid)).all();
    for (const match of matches) sessionIds.add(match.sessionId);
  }
  if (identity.laps.length === 0 && identity.originalActivityId !== null && identity.sourceRevision !== null) {
    const empty = await readClient.execute({
      sql: `SELECT id FROM sessions WHERE original_activity_id=? AND original_source_revision=? AND owner_user_id IS ?
          AND cloud_import_origin IS NULL AND cloud_import_lap_id IS NULL ORDER BY id`,
      args: [identity.originalActivityId, identity.sourceRevision, identity.ownerUserId],
    });
    for (const row of empty.rows) sessionIds.add(Number(row.id));
  }
  return sessionIds;
}
/** Hold every local original against other writers; sessions deleted meanwhile leave the set. */
async function admitLocalOriginals(sessionIds: Set<number>, releases: Map<number, () => void>): Promise<void> {
  for (const sessionId of sessionIds) {
    const release = beginSessionSourceMutation(sessionId);
    releases.set(sessionId, release);
    if (await tryBeginOnlineRecordingSourceMutation(sessionId)) continue;
    if (await readOnlineRecordingSource(sessionId)) throw new SessionSourceMutationActiveError(sessionId);
    const session = await readDb.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!session) {
      release();
      releases.delete(sessionId);
      sessionIds.delete(sessionId);
    }
  }
}
async function readRetainedOriginal(tx: Transaction, identity: PortableCaptureIdentity): Promise<Row | undefined> {
  if (!identity.originalActivityId) return undefined;
  const retained = (await tx.execute({ sql: "SELECT owner_user_id,claimable,source_revision FROM original_activity_sources WHERE original_activity_id=?", args: [identity.originalActivityId] })).rows[0];
  if (retained && retained.owner_user_id !== identity.ownerUserId) throw new Error("Portable original owner conflicts with retained history");
  if (retained && identity.sourceRevision !== null && retained.source_revision !== identity.sourceRevision) throw new Error("Portable original revision conflicts with retained history");
  return retained;
}
async function resolvePortableOwnership(tx: Transaction, { identity, context }: PortableImportJob): Promise<"mine" | "others"> {
  const local = await tx.execute("SELECT online_user_id FROM local_account_owner WHERE id=1");
  const localOwner = local.rows[0]?.online_user_id ?? null;
  const retained = await readRetainedOriginal(tx, identity);
  const unassignedOwnedOriginal = identity.ownerUserId === null && retained?.claimable === 1;
  const foreignOwner = localOwner !== null && identity.ownerUserId !== null && localOwner !== identity.ownerUserId;
  return identity.ownership === "others" || context.ownership === "others" || foreignOwner
    || (identity.ownerUserId === null && !unassignedOwnedOriginal) ? "others" : "mine";
}
async function assertRetainedLapIdentity(tx: Transaction, lapGuid: string, identity: PortableCaptureIdentity): Promise<void> {
  const known = (await tx.execute({ sql: "SELECT original_activity_id,owner_user_id,source_revision FROM original_activity_source_laps WHERE lap_guid=?", args: [lapGuid] })).rows[0];
  if (!known) return;
  if ((known.original_activity_id !== null && known.original_activity_id !== identity.originalActivityId) || known.owner_user_id !== identity.ownerUserId) {
    throw new Error("Portable lap identity conflicts with retained original ownership");
  }
  if (known.source_revision != null && identity.sourceRevision !== null && known.source_revision !== identity.sourceRevision) throw new Error("Portable original revision conflicts with retained lap identity");
}
function assertMatchesLocalLap(row: Row, lap: PortableLapIdentity, { identity, context }: PortableImportJob): void {
  if (row.owner_user_id !== identity.ownerUserId || row.original_activity_id !== identity.originalActivityId || row.game_id !== context.gameId || row.car_id !== context.carId || row.track_id !== context.trackId) throw new Error("Portable original identity conflicts with local ownership or source");
  if (row.original_source_revision !== null && identity.sourceRevision !== null && row.original_source_revision !== identity.sourceRevision) throw new Error("Portable original revision conflicts with local source");
  if (row.source_finished_at != null && lap.finishedAt != null && row.source_finished_at !== lap.finishedAt) throw new Error("Portable original finish time conflicts with retained source timing");
}
async function findExistingPortableLaps(tx: Transaction, job: PortableImportJob): Promise<ExistingPortableLap[]> {
  const existing: ExistingPortableLap[] = [];
  for (const lap of job.identity.laps) {
    if (!lap.lapGuid) continue;
    await assertRetainedLapIdentity(tx, lap.lapGuid, job.identity);
    const matches = await tx.execute({ sql: `SELECT l.id,l.session_id,l.classification,l.source_finished_at,s.owner_user_id,s.original_activity_id,s.original_source_revision,s.game_id,s.car_id,s.track_id,s.raw_file,s.ownership
        FROM laps l JOIN sessions s ON s.id=l.session_id WHERE l.lap_guid=?`, args: [lap.lapGuid] });
    for (const row of matches.rows) {
      assertMatchesLocalLap(row, lap, job);
      existing.push({ row, lap });
    }
  }
  return existing;
}
async function findEmptyPortableOriginal(tx: Transaction, { identity, context }: PortableImportJob): Promise<number | null> {
  if (identity.laps.length !== 0) return null;
  const empty = await tx.execute({ sql: `SELECT s.id,s.game_id,s.car_id,s.track_id,
          (SELECT COUNT(*) FROM laps l WHERE l.session_id=s.id) AS lap_count
        FROM sessions s WHERE s.original_activity_id=? AND s.original_source_revision=? AND s.owner_user_id IS ?
          AND s.cloud_import_origin IS NULL AND s.cloud_import_lap_id IS NULL ORDER BY s.id`,
    args: [identity.originalActivityId, identity.sourceRevision, identity.ownerUserId] });
  if (empty.rows.length > 1) throw new Error("Portable empty original overlaps multiple local representations");
  const prior = empty.rows[0];
  if (!prior) return null;
  if (Number(prior.lap_count) !== 0 || prior.game_id !== context.gameId || prior.car_id !== context.carId || prior.track_id !== context.trackId) {
    throw new Error("Portable empty original conflicts with retained source context or membership");
  }
  return Number(prior.id);
}
function sessionOfExistingLaps(existing: readonly ExistingPortableLap[]): number | null {
  if (existing.length === 0) return null;
  if (new Set(existing.map(({ row }) => Number(row.session_id))).size !== 1) throw new Error("Portable import overlaps multiple local originals");
  return Number(existing[0]!.row.session_id);
}
async function assertLocalMembership(tx: Transaction, sessionId: number, identity: PortableCaptureIdentity, existingLapCount: number): Promise<void> {
  const full = identity.representation.kind === "original" && identity.originalSource !== null && identity.originalActivityId !== null;
  if (existingLapCount !== identity.laps.length && !full) throw new Error("Partial portable import overlaps incomplete local membership");
  const current = await tx.execute({ sql: `SELECT l.id,l.lap_guid,r.status FROM laps l
        LEFT JOIN lap_guid_reconciliation r ON r.lap_id=l.id WHERE l.session_id=?`, args: [sessionId] });
  const fullGuids = new Set(identity.originalSource?.originalLapGuids ?? []);
  if (full && (new Set(current.rows.map((row) => row.lap_guid)).size !== current.rows.length
    || current.rows.some((row) => typeof row.lap_guid !== "string" || !fullGuids.has(row.lap_guid) || row.status !== "resolved"))) {
    throw new Error("Portable original overlaps unresolved or resegmented local membership");
  }
}
function importedPortableLap(lapId: number, sessionId: number, lap: PortableLapIdentity, classification: ImportedLap["classification"], context: PortableImportContext): ImportedLap {
  return { lapId, sessionId, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, classification, carId: context.carId, trackId: context.trackId };
}
/** Restore source bytes, but never repair ambiguous lap identity or reassign ownership. */
async function restorePortableSource(tx: Transaction, sessionId: number, imported: readonly ImportedLap[], { identity, path }: PortableImportJob): Promise<void> {
  await tx.execute({ sql: `UPDATE sessions SET raw_file=?,capture_layout_version=NULL,capture_manifest_file=NULL,capture_archive_file=NULL,
          downsampled_frequency_hz=NULL,capture_format_version=1 WHERE id=?`, args: [path, sessionId] });
  for (const [index, { lapId }] of imported.entries()) {
    const metadata = identity.laps[index]!;
    await tx.execute({ sql: "UPDATE laps SET raw_byte_offset=?,raw_frame_count=?,capture_chunk_id=NULL,source_frame_start=NULL,source_frame_count=?,source_finished_at=COALESCE(?,source_finished_at) WHERE id=?",
      args: [metadata.rawByteOffset, metadata.rawFrameCount, metadata.rawFrameCount - (metadata.trailingContextFrameCount ?? 0), metadata.finishedAt ?? null, lapId] });
  }
}
async function registerIntoLocalOriginal(tx: Transaction, job: PortableImportJob, sessionId: number, existing: readonly ExistingPortableLap[]): Promise<PortableCaptureRegistration> {
  const { identity, context } = job;
  if (!job.admittedSessionIds.has(sessionId)) throw new SessionSourceMutationActiveError(sessionId);
  job.markActive(sessionId);
  await assertLocalMembership(tx, sessionId, identity, existing.length);
  const imported: ImportedLap[] = [];
  const knownLaps = new Map(existing.map(({ row, lap }) => [lap.lapGuid, row]));
  for (const lap of identity.laps) {
    const known = knownLaps.get(lap.lapGuid);
    const lapId = known ? Number(known.id) : await insertPortableLap(tx, sessionId, lap, identity);
    const classification = known ? lapClassificationSchema.parse(known.classification) : lap.classification ?? null;
    imported.push(importedPortableLap(lapId, sessionId, lap, classification, context));
  }
  if (await registerPortableOriginal(tx, sessionId, identity)) {
    await restorePortableSource(tx, sessionId, imported, job);
    job.used = true;
  }
  await preservePortableSourceFacts(tx, sessionId, identity);
  return { packetCount: 0, laps: imported, sessionIds: [sessionId] };
}
async function registerNewPortableSession(tx: Transaction, job: PortableImportJob, ownership: "mine" | "others"): Promise<PortableCaptureRegistration> {
  const { identity, context, path } = job;
  const inserted = await tx.execute({ sql: `INSERT INTO sessions(car_id,track_id,game_id,session_type,raw_file,capture_format_version,ownership,owner_user_id,original_activity_id,native_capture_origin,source_author_user_id,source_author_display_name,driver_attribution,driver_attribution_stints,created_at,original_source_revision)
      VALUES(?,?,?,?,?,1,?,?,?,0,?,?,?,?,?,?) RETURNING id`, args: [context.carId, context.trackId, context.gameId, identity.session.sessionType, path, ownership, identity.ownerUserId, identity.originalActivityId,
    identity.sourceAuthorUserId, identity.sourceAuthorDisplayName, identity.session.driverAttribution, identity.session.driverAttributionStints === null ? null : JSON.stringify(identity.session.driverAttributionStints), identity.session.createdAt, identity.sourceRevision] });
  const sessionId = Number(inserted.rows[0]!.id);
  job.markActive(sessionId);
  const imported: ImportedLap[] = [];
  for (const lap of identity.laps) {
    const lapId = await insertPortableLap(tx, sessionId, lap, identity);
    imported.push(importedPortableLap(lapId, sessionId, lap, lap.classification ?? null, context));
  }
  await registerPortableOriginal(tx, sessionId, identity);
  await preservePortableSourceFacts(tx, sessionId, identity);
  job.used = true;
  return { packetCount: identity.laps.reduce((sum, lap) => sum + lap.rawFrameCount, 0), laps: imported, sessionIds: [sessionId] };
}
async function registerPortableRows(tx: Transaction, job: PortableImportJob): Promise<PortableCaptureRegistration> {
  const ownership = await resolvePortableOwnership(tx, job);
  const existing = await findExistingPortableLaps(tx, job);
  const sessionId = await findEmptyPortableOriginal(tx, job) ?? sessionOfExistingLaps(existing);
  return sessionId === null ? registerNewPortableSession(tx, job, ownership) : registerIntoLocalOriginal(tx, job, sessionId, existing);
}
async function registerPortableCapture(bytesInput: Buffer, input: unknown, context: PortableImportContext): Promise<RegisteredPortableCapture> {
  const releases = new Map<number, () => void>();
  let handedOff = false;
  const markActive = (sessionId: number) => {
    if (!releases.has(sessionId)) releases.set(sessionId, beginSessionSourceMutation(sessionId));
  };
  const releaseAll = () => {
    for (const release of releases.values()) release();
    releases.clear();
  };
  const bytes = decompressIfGzipSync(bytesInput);
  const identity = validatePortableCaptureIdentity(bytes, input);
  assertPortableGame(bytes, identity, context.gameId);
  const directory = resolveRecordingGameDirectory(context.gameId);
  const path = join(directory, `portable-${randomUUID()}.bin`);
  let admittedSessionIds: Set<number>;
  try {
    admittedSessionIds = await findLocalOriginalSessions(identity);
    if (admittedSessionIds.size > 1) throw new Error("Portable import overlaps multiple local originals");
    await admitLocalOriginals(admittedSessionIds, releases);
    await mkdir(directory, { recursive: true });
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  } catch (error) {
    releaseAll();
    throw error;
  }
  const job: PortableImportJob = { identity, context, path, admittedSessionIds, markActive, used: false };
  let committed = false;
  try {
    const registered = await withDatabaseTransaction(client, (tx) => registerPortableRows(tx, job));
    committed = true;
    if (job.used) {
      for (const sessionId of registered.sessionIds) {
        await markDashboardCaptureCheckpoint(sessionId, true);
        await processDashboardSession(sessionId);
      }
    }
    handedOff = true;
    return { ...registered, releaseSourceMutations: releaseAll };
  } finally {
    if (!handedOff) releaseAll();
    if (!committed || !job.used) {
      // Commit may succeed before transaction cleanup reports a failure.
      const retained = await readDb.select({ id: sessions.id }).from(sessions).where(eq(sessions.rawFile, path)).get();
      if (!retained) await rm(path, { force: true });
    }
}
}
