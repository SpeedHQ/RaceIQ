import type { ImportedPacketWindow } from "@raceiq/game-sdk/games/types";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { kMaxLength } from "node:buffer";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { MOTEC_SESSION_SOURCE } from "@raceiq/shared/integrations/motec";
import { gunzipBuffer, META_FRAME_MAGIC, iterateSessionFrameRecords, readFramePrefix, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { decodeMotecSourceArchive, type MotecOffsetEncoding } from "../motec/source-archive";
import { realpath, stat } from "node:fs/promises";
import { resolve, dirname, basename, relative, isAbsolute, sep } from "node:path";
import { MAX_CAPTURE_MANIFEST_BYTES, ManifestSchema, PublishedManifestSchema, type ArchiveChunk, type ArchiveManifest, type Chunk, type LiveArchiveSnapshot, type Manifest, type PublishedManifest } from "@raceiq/capture-splitting";
import { openCaptureArchive, openLiveCaptureMember } from "@raceiq/capture-splitting";
import { Schema } from "effect";
import { parseLd } from "@raceiq/game-sdk/motec/ld";
import { parseLdxBeacons } from "../motec/ldx";
import { resolveMotecTarget } from "../motec/targets";
import { holdRecordingOpen } from "./open-recordings";
import { countSourceFrameScanned, recordLmuOpponentIndexMetrics } from "./test-instrumentation";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import {
  containsSparseCaptureFrames,
  encodeMetaFrame,
  encodeFrameLength,
  encodeParserBootstrapFrame,
  encodeSegmentBoundaryFrame,
  encodeSegmentContextFrame,
  encodeSegmentContextEndFrame,
  encodeSessionClockAnchor,
  readFrameStreamStart,
  SPARSE_CAPTURE_FORMAT_MAGIC,
  SPARSE_CAPTURE_FORMAT_VERSION,
} from "@raceiq/capture-formats/session/framing";
import { isCompactCaptureFile, iterateCompactCaptureChunks, readCompactCaptureBytes } from "@raceiq/capture-formats/session/compact-reader";
import { decodeStoredBytes, openStoredStream, storedFileHasDecodedLength, streamFromIterable } from "@raceiq/capture-formats/session/stored-file";
import { isLmuSparseFrame } from "@raceiq/capture-formats/session/lmu-sparse";
import { isKunosSparseFrame } from "@raceiq/capture-formats/session/kunos-sparse";
import { isGenericSparseFrame } from "@raceiq/capture-formats/session/generic-sparse";
import { isLMUPartitionCompanion, isLMUPartitionPrimary } from "@raceiq/capture-formats/lmu/partition-format";
import { getLMUCompanionVersion, getLMUPartitionKey, getLMUPartitionSourceLength, restoreLMUSourceFrame } from "@raceiq/capture-formats/lmu/partition";
import { assertCaptureRecordLength, CaptureRecordParser } from "./capture-record-parser";
import { LmuOpponentAdmissionError, readLmuOpponentRetention } from "./lmu-companion";

interface SessionCaptureFrameRecord { readonly offset: number; readonly prefixOffset: number; readonly length: number; readonly frameIndex: number; readonly frame: Buffer; }
interface SessionCaptureFrameIndex {
  readonly records: readonly SessionCaptureFrameRecord[];
  readonly byOffset: ReadonlyMap<number, SessionCaptureFrameRecord>;
}
export interface SessionCaptureSource {
  rawFile: string;
  source: string | null;
  gameId: GameId;
  carId: string;
  trackId: string;
  captureFormatVersion?: number | null;
  buffer?: Buffer;
  artifact?: { archivePath: string; entryName: string; manifest: ArchiveManifest; liveSnapshot?: LiveArchiveSnapshot };
}
const importedNativeValues = new WeakMap<TelemetryPacket, Readonly<Record<string, unknown>>>();
export function attachImportedNativeValues(
  packets: readonly TelemetryPacket[],
  values: readonly Readonly<Record<string, unknown>>[] | undefined,
): void {
  if (!values) return;
  for (let index = 0; index < Math.min(packets.length, values.length); index++) {
    importedNativeValues.set(packets[index]!, values[index]!);
  }
}
export function importedNativeValuesFor(packet: TelemetryPacket): Readonly<Record<string, unknown>> | undefined {
  return importedNativeValues.get(packet);
}
export function cloneSessionPacket(packet: TelemetryPacket): TelemetryPacket {
  const clone = { ...packet };
  const values = importedNativeValues.get(packet);
  if (values) importedNativeValues.set(clone, values);
  return clone;
}

export interface SessionCapturePart {
  readonly capture: SessionCaptureSource;
  readonly chunk: Chunk | ArchiveChunk;
  readonly manifestPath?: string;
  readonly manifestSourceRevision?: string;
}
export type LoadedSessionSource =
  | { kind: "capture"; buffer: Buffer; frameIndex: SessionCaptureFrameIndex }
  | { kind: "packets"; packets: TelemetryPacket[]; offsetEncoding: MotecOffsetEncoding };


async function checkSessionCaptureAdmission(admission?: () => Promise<boolean>): Promise<void> {
  if (admission && !(await admission())) throw new LmuOpponentAdmissionError();
}

interface CacheEntry { size: number; mtimeMs: number; dev: number; ino: number; loaded: LoadedSessionSource }
interface SessionCaptureFile {
  readonly size: number;
  readonly lastModified: number;
  slice(start?: number, end?: number): Blob;
  stream(): ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
}
type CaptureFileFactory = (path: string) => SessionCaptureFile;
let captureFileFactory: CaptureFileFactory = (path) => Bun.file(path);
const cache = new Map<string, CacheEntry>();
const MAX_ENTRIES = 2;

async function readCaptureManifest(
  path: string,
  size: number,
  admission?: () => Promise<boolean>,
): Promise<Buffer> {
  const file = captureFileFactory(path);
  if (!admission) return Buffer.from(await file.arrayBuffer());
  const stored = Buffer.allocUnsafe(size);
  for (let offset = 0; offset < size; offset += 64 * 1024) {
    await checkSessionCaptureAdmission(admission);
    const length = Math.min(64 * 1024, size - offset);
    const chunk = Buffer.from(await file.slice(offset, offset + length).arrayBuffer());
    if (chunk.length !== length) throw new Error("Capture manifest changed during read");
    chunk.copy(stored, offset);
  }
  await checkSessionCaptureAdmission(admission);
  return stored;
}
export function indexCaptureFrames(buffer: Buffer): SessionCaptureFrameIndex {
  const records: SessionCaptureFrameRecord[] = [];
  const byOffset = new Map<number, SessionCaptureFrameRecord>();
  let frameIndex = 0;
  for (const { offset, prefixOffset, frame } of iterateSessionFrameRecords(buffer, readFrameStreamStart(buffer), { skipMetaFrames: true, strict: true })) {
    countSourceFrameScanned();
    const record = { offset, prefixOffset: prefixOffset ?? offset, length: frame.length, frameIndex, frame };
    records.push(record);
    byOffset.set(offset, record);
    byOffset.set(record.prefixOffset, record);
    frameIndex++;
  }
  return { records, byOffset };
}
export function clearSessionCaptureCache(rawFile?: string): void {
  if (rawFile === undefined) {
    cache.clear();
    return;
  }
  const prefix = `${rawFile}\0`;
  for (const cacheKey of cache.keys()) {
    if (cacheKey.startsWith(prefix)) cache.delete(cacheKey);
  }
}
export function setCaptureFileFactoryForTest(factory: CaptureFileFactory | null): void {
  captureFileFactory = factory ?? ((path) => Bun.file(path));
}
function captureFileFromBuffer(buffer: Buffer): SessionCaptureFile {
  return {
    size: buffer.byteLength,
    lastModified: 0,
    slice(start = 0, end = buffer.byteLength) {
      return new Blob([new Uint8Array(buffer.subarray(start, end))]);
    },
    stream() {
      let offset = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= buffer.byteLength) { controller.close(); return; }
          const end = Math.min(offset + 64 * 1024, buffer.byteLength);
          controller.enqueue(buffer.subarray(offset, end));
          offset = end;
        },
      });
    },
    arrayBuffer: async () => {
      const copy = new Uint8Array(buffer.byteLength);
      copy.set(buffer);
      return copy.buffer;
    },
  };
}
function openSourceFile(source: SessionCaptureSource): SessionCaptureFile {
  return source.buffer ? captureFileFromBuffer(source.buffer) : captureFileFactory(source.rawFile);
}
function key(source: SessionCaptureSource): string {
  const member = source.artifact?.manifest.chunks.find((chunk) => chunk.entryName === source.artifact!.entryName);
  const live = source.artifact?.liveSnapshot;
  return `${source.rawFile}\0${source.source ?? ""}\0${source.gameId}\0${source.carId}\0${source.trackId}\0${source.captureFormatVersion ?? ""}\0${source.artifact?.archivePath ?? ""}\0${source.artifact?.entryName ?? ""}\0${live ? `${live.captureEpoch}:${live.generation}:${live.member.id}:${live.member.memberOffset}:${live.member.compressedByteLength}:${live.member.byteLength}` : `${member?.memberOffset}:${member?.compressedByteLength}:${member?.byteLength}`}`;
}
async function streamForSource(source: SessionCaptureSource, file: SessionCaptureFile): Promise<ReadableStream<Uint8Array>> {
  if (!source.artifact) return openStoredStream(file);
  const archive = source.artifact.liveSnapshot
    ? await openLiveCaptureMember(source.artifact.archivePath, source.artifact.liveSnapshot)
    : await openCaptureArchive(source.artifact.archivePath, source.artifact.manifest);
  return streamFromIterable(archive.readEntry(source.artifact.entryName));
}
const sparseEligibilityCache = new Map<string, { signature: string; sparse: boolean }>();
export async function isSparseCaptureFile(rawFile: string, info?: Stats): Promise<boolean> {
  const metadata = info ?? await stat(rawFile);
  const signature = `${metadata.dev}:${metadata.ino}:${metadata.size}:${metadata.mtimeMs}`;
  const cached = sparseEligibilityCache.get(rawFile);
  if (cached?.signature === signature) return cached.sparse;
  const file = captureFileFactory(rawFile);
  const sparse = await isCompactCaptureFile(file) || await hasSparseCaptureFormat(await openStoredStream(file));
  if (sparseEligibilityCache.size >= 512) sparseEligibilityCache.clear();
  sparseEligibilityCache.set(rawFile, { signature, sparse });
  return sparse;
}
async function hasSparseCaptureFormat(stream: ReadableStream<Uint8Array>, admission?: () => Promise<boolean>): Promise<boolean> {
  const reader = stream.getReader();
  let pending = Buffer.alloc(0);
  try {
    while (true) {
      while (pending.length >= 4) {
        if (pending.readUInt32LE(0) === META_FRAME_MAGIC) {
          if (pending.length < 8) break;
          const length = pending.readUInt32LE(4);
          assertCaptureRecordLength(length);
          if (pending.length < 8 + length) break;
          if (length === 8 &&
              pending.readUInt32LE(8) === SPARSE_CAPTURE_FORMAT_MAGIC &&
              pending.readUInt32LE(12) === SPARSE_CAPTURE_FORMAT_VERSION) return true;
          pending = pending.subarray(8 + length);
          continue;
        }
        const framePrefix = readFramePrefix(pending, 0);
        if (!framePrefix || framePrefix.length === 0) return false;
        assertCaptureRecordLength(framePrefix.length);
        if (pending.length < framePrefix.prefixBytes + framePrefix.length) break;
        const frame = pending.subarray(framePrefix.prefixBytes, framePrefix.prefixBytes + framePrefix.length);
        if (isLmuSparseFrame(frame) || isKunosSparseFrame(frame) || isGenericSparseFrame(frame)) return true;
        pending = pending.subarray(framePrefix.prefixBytes + framePrefix.length);
      }
      const next = await reader.read();
      if (next.done) return false;
      await checkSessionCaptureAdmission(admission);
      pending = Buffer.concat([pending, Buffer.from(next.value)]);
    }
  } finally {
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
}
function escapesDirectory(relativePath: string): boolean {
  return relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath);
}

async function readStandaloneManifest(source: SessionCaptureSource, admission?: () => Promise<boolean>): Promise<Manifest> {
  const manifestInfo = await stat(source.rawFile);
  if (manifestInfo.size > MAX_CAPTURE_MANIFEST_BYTES) throw new Error("Capture manifest exceeds size limit");
  const stored = await readCaptureManifest(source.rawFile, manifestInfo.size, admission);
  await checkSessionCaptureAdmission(admission);
  const manifest = Schema.decodeUnknownSync(ManifestSchema)(JSON.parse(stored.toString("utf8")));
  if (manifest.version !== 3 || manifest.sourceCoordinates !== "native-wire-v1") throw new Error("Standalone session manifest lacks native-wire source coordinates");
  if (manifest.gameId !== source.gameId) throw new Error("Session source manifest game does not match replay game");
  return manifest;
}

async function resolveCompanionSource(
  source: SessionCaptureSource,
  manifest: Manifest,
  directory: string,
  admission?: () => Promise<boolean>,
): Promise<SessionCaptureSource | null> {
  if (manifest.gameId !== "lmu") return null;
  const retention = await readLmuOpponentRetention(source.rawFile, { admission });
  const companion = manifest.opponentCompanion;
  if (manifest.opponentRetention !== "retained" || !companion || retention.opponentAvailability !== "complete") return null;
  const rawFile = await realpath(resolve(directory, companion.file));
  if (basename(companion.file) !== companion.file || escapesDirectory(relative(directory, rawFile))) {
    throw new Error("Opponent companion path escapes capture directory");
  }
  return { ...source, rawFile, artifact: undefined };
}

/** Restores opponent data from the companion capture into partitioned LMU primaries. */
class CompanionJoiner {
  private readonly source: SessionCaptureSource | null;
  private readonly admission: (() => Promise<boolean>) | undefined;
  private iterator: AsyncIterator<SessionCaptureRecord> | null = null;
  private pending: Extract<SessionCaptureRecord, { kind: "frame" }> | null = null;
  private failed = false;
  // After skipped chunks, the next primary seeks its content-bound pair instead of reading pairs in order.
  private seeking = false;
  // Companion records pair 1:1 with partition primaries, so the skipped source ordinal is the usual pair index.
  private skipFrames = 0;
  // A companion stores its primary's key in its own version's digest, so the key is derived per companion version met.
  private keyVersion = 0;
  private primaryKey: string | null = null;

  constructor(source: SessionCaptureSource | null, admission: (() => Promise<boolean>) | undefined) {
    this.source = source;
    this.admission = admission;
  }

  /** Empty chunks hold no companion frames, so they leave the position as it is. */
  seekPast(chunk: Chunk): void {
    if (chunk.recordCount === 0) return;
    this.seeking = true;
    this.skipFrames = chunk.sourceEnd;
  }

  /** The record's restored frame, or null when it is not a frame. */
  async joinRecord(record: SessionCaptureRecord): Promise<Buffer | null> {
    return record.kind === "frame" ? this.join(record.frame) : null;
  }

  private async join(primary: Buffer): Promise<Buffer> {
    if (!this.source || this.failed || !isLMUPartitionPrimary(primary)) return primary;
    this.keyVersion = 0;
    this.primaryKey = null;
    try {
      while (!this.pending) {
        const next = await this.openIterator(this.source).next();
        if (!next.done) this.holdIfPaired(primary, next.value);
        else if (!this.rescanFromStart()) return this.giveUp(primary);
      }
      return this.restore(primary, this.pending);
    } catch (error) {
      if (error instanceof LmuOpponentAdmissionError) throw error;
      return this.giveUp(primary);
    }
  }

  close(): Promise<unknown> | undefined {
    return this.iterator?.return?.();
  }

  private openIterator(source: SessionCaptureSource): AsyncIterator<SessionCaptureRecord> {
    if (!this.iterator) recordLmuOpponentIndexMetrics({ companionOpens: 1 });
    return this.iterator ??= iterateSessionCaptureRecordsFromSource(
      source,
      // Companion records are the other half of a primary frame already counted, not extra source frames.
      { strict: true, allowLegacyFullFrames: true, admission: this.admission, skipFrames: this.seeking ? this.skipFrames : 0, countScannedFrames: false },
    );
  }

  /** Unpaired primaries can make the skip overshoot the companion's end. */
  private rescanFromStart(): boolean {
    if (!this.seeking || this.skipFrames <= 0) return false;
    this.skipFrames = 0;
    this.iterator = null;
    return true;
  }

  private holdIfPaired(primary: Buffer, record: SessionCaptureRecord): void {
    if (record.kind !== "frame") return;
    if (this.seeking && !this.pairedKey(primary, record.frame)) return;
    this.seeking = false;
    this.pending = record;
  }

  private restore(primary: Buffer, companion: { frame: Buffer }): Buffer {
    const key = this.pairedKey(primary, companion.frame);
    if (!key) return this.giveUp(primary);
    const restored = restoreLMUSourceFrame(primary, companion.frame, key);
    this.pending = null;
    return restored;
  }

  private giveUp(primary: Buffer): Buffer {
    this.failed = true;
    return primary;
  }

  private pairedKey(primary: Buffer, companion: Buffer): string | null {
    if (!isLMUPartitionCompanion(companion)) return null;
    const version = getLMUCompanionVersion(companion);
    if (version !== this.keyVersion) {
      this.keyVersion = version;
      this.primaryKey = getLMUPartitionKey(primary, version);
    }
    return this.primaryKey !== null && getLMUPartitionKey(companion) === this.primaryKey ? this.primaryKey : null;
  }
}

function assertContiguousChunk(chunk: Chunk, ordinal: number, sourceByteOffset: number): void {
  if (chunk.firstOrdinal !== ordinal || chunk.sourceStart !== ordinal || chunk.sourceEnd !== ordinal + chunk.recordCount ||
      chunk.sourceByteStart !== sourceByteOffset || chunk.sourceByteEnd < chunk.sourceByteStart) {
    throw new Error(`Manifest chunk ${chunk.id} has discontinuous source coordinates`);
  }
  if (chunk.sourceRecordByteOffset === undefined) throw new Error(`Manifest chunk ${chunk.id} lacks sourceRecordByteOffset`);
}

async function resolveManifestChunk(directory: string, chunk: Chunk): Promise<string> {
  const resolvedPath = await realpath(resolve(directory, chunk.path));
  if (!basename(chunk.path).endsWith(".bin")) throw new Error(`Manifest chunk ${chunk.id} is not a BIN artifact`);
  if (isAbsolute(chunk.path) || escapesDirectory(relative(directory, resolvedPath))) throw new Error("Manifest chunk path escapes capture directory");
  if (!await storedFileHasDecodedLength(resolvedPath, chunk.byteLength)) throw new Error(`Manifest chunk ${chunk.id} byte length mismatch`);
  if (chunk.recordCount === 0 && chunk.sourceByteEnd !== chunk.sourceByteStart) throw new Error(`Manifest chunk ${chunk.id} has bytes without source records`);
  return resolvedPath;
}

function assertChunkComplete(chunk: Chunk, emitted: number, virtualOffset: number): void {
  if (emitted !== chunk.recordCount || virtualOffset !== chunk.sourceByteEnd) {
    throw new Error(`Manifest chunk ${chunk.id} source coordinate mismatch`);
  }
}

/** Returns false for the parser context stored before the chunk's own source records. */
function isChunkSourceRecord(chunk: Chunk, recordOffset: number, emitted: number): boolean {
  const start = chunk.sourceRecordByteOffset!;
  if (recordOffset < start) return false;
  if (emitted === 0 && recordOffset !== start) throw new Error(`Manifest chunk ${chunk.id} sourceRecordByteOffset is not record-aligned`);
  return true;
}

function sourceWireLength(record: SessionCaptureRecord): number {
  if (record.kind !== "frame") return record.endOffset - record.offset;
  const sourceFrameLength = getLMUPartitionSourceLength(record.frame) ?? record.frame.length;
  return encodeFrameLength(sourceFrameLength, record.frameTimeMs).length + sourceFrameLength;
}

/** Moves a chunk record to its offset in the original source; `frame` is null for other records. */
function atSourceOffset(record: SessionCaptureRecord, frame: Buffer | null, offset: number, endOffset: number): SessionCaptureRecord {
  if (record.kind !== "frame") return { ...record, offset, endOffset };
  if (record.prefixOffset !== undefined) record.prefixOffset += offset - record.offset;
  return { ...record, offset, endOffset, frame: frame! };
}

interface ManifestIterationOptions {
  admission?: () => Promise<boolean>;
  onCompletionTail?: (record: Extract<SessionCaptureRecord, { kind: "frame" }>) => void;
  countScannedFrames?: boolean;
}

/** Reads one chunk file: its records at their source offsets, then the frames it declares after them for `onCompletionTail`. */
async function* iterateChunkRecords(
  chunkSource: SessionCaptureSource,
  chunk: Chunk,
  companion: CompanionJoiner,
  { admission, onCompletionTail, countScannedFrames }: ManifestIterationOptions,
): AsyncGenerator<SessionCaptureRecord> {
  let emitted = 0;
  let tailFrames = onCompletionTail ? chunk.trailingContextFrameCount ?? 0 : 0;
  let virtualOffset = chunk.sourceByteStart;
  for await (const record of iterateSessionCaptureRecordsFromSource(chunkSource, { strict: true, admission, countScannedFrames })) {
    if (!isChunkSourceRecord(chunk, record.offset, emitted)) continue;
    if (emitted < chunk.recordCount) {
      const frame = await companion.joinRecord(record);
      const endOffset = virtualOffset + sourceWireLength(record);
      yield atSourceOffset(record, frame, virtualOffset, endOffset);
      virtualOffset = endOffset;
      emitted++;
      continue;
    }
    if (tailFrames <= 0) break;
    if (record.kind !== "frame") continue;
    onCompletionTail?.(record);
    tailFrames--;
  }
  assertChunkComplete(chunk, emitted, virtualOffset);
}

async function* iterateStandaloneManifest(
  source: SessionCaptureSource,
  options: ManifestIterationOptions & { fromOffset?: number } = {},
): AsyncGenerator<SessionCaptureRecord> {
  const manifest = await readStandaloneManifest(source, options.admission);
  const directory = await realpath(dirname(source.rawFile));
  const companion = new CompanionJoiner(await resolveCompanionSource(source, manifest, directory, options.admission), options.admission);
  const fromOffset = options.fromOffset ?? -1;
  const finalLapId = options.onCompletionTail && manifest.chunks.findLast((chunk) => chunk.kind === "lap")?.id;
  let ordinal = 0;
  let sourceByteOffset = 12;
  const releases = [source.rawFile, ...manifest.chunks.map((chunk) => resolve(dirname(source.rawFile), chunk.path))].map(holdRecordingOpen);
  try {
    for (const chunk of manifest.chunks) {
      await checkSessionCaptureAdmission(options.admission);
      assertContiguousChunk(chunk, ordinal, sourceByteOffset);
      const rawFile = await resolveManifestChunk(directory, chunk);
      ordinal = chunk.sourceEnd;
      sourceByteOffset = chunk.sourceByteEnd;
      if (chunk.recordCount === 0 || chunk.sourceByteEnd <= fromOffset) {
        companion.seekPast(chunk);
        continue;
      }
      const onCompletionTail = chunk.id === finalLapId ? options.onCompletionTail : undefined;
      yield* iterateChunkRecords({ ...source, rawFile, artifact: undefined }, chunk, companion, { ...options, onCompletionTail });
    }
  } finally {
    for (const release of releases) release();
    await companion.close();
  }
  if (ordinal !== manifest.sourceRecordCount || sourceByteOffset !== manifest.sourceByteLength) throw new Error("Session source manifest totals do not match chunk coordinates");
}

async function openCaptureStream(
  source: SessionCaptureSource,
  options: { allowLegacyFullFrames?: boolean; admission?: () => Promise<boolean> },
): Promise<ReadableStream<Uint8Array>> {
  const file = openSourceFile(source);
  if (!options.allowLegacyFullFrames && source.captureFormatVersion !== 1) {
    // Persisted converted captures can contain only full checkpoints; match buffered replay eligibility.
    if (!await hasSparseCaptureFormat(await streamForSource(source, file), options.admission)) {
      throw new Error("Legacy full-frame captures are not supported; provide a sparse RaceIQ capture.");
    }
  }
  return streamForSource(source, file);
}

async function* iterateCompactRecords(
  rawFile: string,
  file: ReturnType<typeof captureFileFactory>,
  options: { strict?: boolean; admission?: () => Promise<boolean>; fromOffset?: number; skipFrames?: number; countScannedFrames?: boolean },
): AsyncGenerator<SessionCaptureRecord> {
  const { fromOffset, skipFrames } = options;
  const beforeChunk = () => checkSessionCaptureAdmission(options.admission);
  const release = holdRecordingOpen(rawFile);
  try {
    for await (const records of iterateCompactCaptureChunks(file, { fromOffset, skipFrames, beforeChunk })) {
      for (const record of records) {
        if (record.kind === "frame" && options.countScannedFrames !== false) countSourceFrameScanned();
        yield record;
        if (options.strict && record.kind === "metadata") throw new Error(`Unknown capture metadata at ${record.offset}`);
      }
    }
  } finally {
    release();
  }
}

/**
 * Iterate capture records without materializing the compressed or decompressed
 * session. Report offsets in the decompressed stream, matching lap metadata.
 */
export async function* iterateSessionCaptureRecordsFromSource(
  source: SessionCaptureSource,
  options: {
    strict?: boolean;
    allowLegacyFullFrames?: boolean;
    admission?: () => Promise<boolean>;
    /** Manifests and compact captures only: chunks ending at or before this source offset are skipped unread. */
    fromOffset?: number;
    /** Drop this many leading frame records; their sparse deltas are decoded only to continue a chain. */
    skipFrames?: number;
    countScannedFrames?: boolean;
    /** Manifests only: gets the frames the final lap file declares after its lap; they are not session records. */
    onCompletionTail?: (record: Extract<SessionCaptureRecord, { kind: "frame" }>) => void;
  } = {},
): AsyncGenerator<SessionCaptureRecord> {
  await checkSessionCaptureAdmission(options.admission);
  if (source.rawFile.endsWith("manifest.json") && source.buffer === undefined) {
    yield* iterateStandaloneManifest(source, { admission: options.admission, fromOffset: options.fromOffset, onCompletionTail: options.onCompletionTail, countScannedFrames: options.countScannedFrames });
    return;
  }
  if (source.rawFile.toLowerCase().endsWith(".ibt")) throw new Error("Original IBT sources are packet-index captures, not BIN frames");

  const file = openSourceFile(source);
  if (!source.artifact && await isCompactCaptureFile(file)) {
    yield* iterateCompactRecords(source.rawFile, file, options);
    return;
  }
  const reader = (await openCaptureStream(source, options)).getReader();
  const parser = new CaptureRecordParser(options);
  const release = holdRecordingOpen(source.rawFile);
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      await checkSessionCaptureAdmission(options.admission);
      parser.append(next.value);
      for (let record = parser.next(); record; record = parser.next()) yield record;
    }
    parser.finish();
  } finally {
    release();
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
}

export async function* iterateSessionCaptureFrames(
  source: SessionCaptureSource,
): AsyncGenerator<{ offset: number; prefixOffset: number; frame: Buffer; frameTimeMs?: number }> {
  for await (const record of iterateSessionCaptureRecordsFromSource(source)) {
    if (record.kind === "frame") yield { ...record, prefixOffset: record.prefixOffset ?? record.offset };
  }
}
export async function* iterateImportedPackets(source: SessionCaptureSource, window?: ImportedPacketWindow): AsyncGenerator<TelemetryPacket> {
  if (source.gameId !== "iracing" || source.source !== "ibt") throw new Error("IBT source requires an iRacing session marked 'ibt'");
  const game = getServerGame(source.gameId);
  if (!game.iterateImportedSource) throw new Error("iRacing IBT source loader is unavailable");
  for await (const { packet, nativeValues } of game.iterateImportedSource(source.rawFile, window)) {
    importedNativeValues.set(packet, nativeValues);
    yield packet;
  }
}

export async function loadSessionSource(source: SessionCaptureSource): Promise<LoadedSessionSource> {
  const actualPath = source.artifact?.archivePath ?? source.rawFile;
  const liveSnapshot = source.artifact?.liveSnapshot;
  const info = liveSnapshot ? null : await stat(actualPath);
  const cacheKey = key(source);
  const hit = cache.get(cacheKey);
  if (hit && (!info || hit.size === info.size && hit.mtimeMs === info.mtimeMs && hit.dev === info.dev && hit.ino === info.ino)) return hit.loaded;
  if (source.rawFile.toLowerCase().endsWith(".ibt")) throw new Error("Use the IBT packet iterator for original recordings");
  if (source.rawFile.endsWith("manifest.json")) {
    const records: Buffer[] = [encodeMetaFrame()];
    const frameRecords: SessionCaptureFrameRecord[] = [];
    let frameIndex = 0;
    for await (const record of iterateSessionCaptureRecordsFromSource(source, { strict: true })) {
      if (record.kind === "frame") {
        records.push(encodeFrameLength(record.frame.length, record.frameTimeMs), record.frame);
        frameRecords.push({ offset: record.offset, prefixOffset: record.prefixOffset ?? record.offset, length: record.endOffset - record.offset, frameIndex: frameIndex++, frame: record.frame });
      } else if (record.kind === "parser-bootstrap") records.push(encodeParserBootstrapFrame(record.gameId, record.payload));
      else if (record.kind === "segment-boundary") records.push(encodeSegmentBoundaryFrame());
      else if (record.kind === "segment-context") records.push(encodeSegmentContextFrame());
      else if (record.kind === "segment-context-end") records.push(encodeSegmentContextEndFrame());
      else if (record.kind === "clock-anchor") records.push(encodeSessionClockAnchor(record.frameTimeMs, record.utcTimeMs));
      else if ("bytes" in record) records.push(record.bytes);
    }
    const buffer = Buffer.concat(records);
    const byOffset = new Map<number, SessionCaptureFrameRecord>();
    for (const record of frameRecords) {
      byOffset.set(record.offset, record);
      byOffset.set(record.prefixOffset, record);
    }
    return { kind: "capture", buffer, frameIndex: { records: frameRecords, byOffset } };
  }
  let bytes: Buffer;
  if (source.artifact) {
    const archive = source.artifact.liveSnapshot
      ? await openLiveCaptureMember(source.artifact.archivePath, source.artifact.liveSnapshot)
      : await openCaptureArchive(source.artifact.archivePath, source.artifact.manifest);
    const chunk = source.artifact.manifest.chunks.find((entry) => entry.entryName === source.artifact!.entryName);
    if (!chunk) throw new Error(`Capture archive has no entry ${source.artifact.entryName}`);
    bytes = await archive.readEntryBuffer(source.artifact.entryName, chunk.byteLength);
  } else {
    const file = captureFileFactory(source.rawFile);
    if (await isCompactCaptureFile(file)) {
      bytes = await readCompactCaptureBytes(file);
    } else {
      bytes = decodeStoredBytes(Buffer.from(await file.arrayBuffer()), kMaxLength);
    }
  }
  let loaded: LoadedSessionSource;
  if (source.rawFile.endsWith(".motec.zip")) {
    if (source.source !== MOTEC_SESSION_SOURCE) throw new Error("Session source archive requires source 'motec'");
    const archive = await decodeMotecSourceArchive(bytes); const log = parseLd(archive.ldBytes);
    const beacons = archive.ldxBytes ? parseLdxBeacons(archive.ldxBytes.toString("utf8")) : [];
    const target = resolveMotecTarget(source.gameId);
    const carTrack = target.resolveCarTrack(log, { carId: source.carId, trackId: source.trackId });
    loaded = { kind: "packets", packets: target.convert(log, beacons, carTrack).packets, offsetEncoding: archive.offsetEncoding };
  } else {
const buffer = bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzipBuffer(bytes) : bytes;
    if (source.captureFormatVersion !== 1 && !containsSparseCaptureFrames(buffer)) {
      throw new Error("Legacy full-frame captures are not supported; provide a sparse RaceIQ capture.");
    }
    let frameIndex: SessionCaptureFrameIndex | undefined;
    loaded = {
      kind: "capture",
      buffer,
      get frameIndex() { return frameIndex ??= indexCaptureFrames(buffer); },
    };
  }
  cache.set(cacheKey, { size: info?.size ?? 0, mtimeMs: info?.mtimeMs ?? 0, dev: info?.dev ?? 0, ino: info?.ino ?? 0, loaded });
  while (cache.size > MAX_ENTRIES) { const oldest = cache.keys().next().value; if (oldest) cache.delete(oldest); }
  return loaded;
}
const manifestCache = new Map<string, { key: string; manifest: PublishedManifest }>();
export function clearCaptureManifestCache(manifestPath?: string): void {
  if (manifestPath) manifestCache.delete(resolve(manifestPath));
  else manifestCache.clear();
}
export async function loadCaptureManifest(manifestPath: string): Promise<PublishedManifest> {
  const absoluteManifest = resolve(manifestPath);
  const info = await stat(absoluteManifest);
  if (!info.isFile() || info.size > MAX_CAPTURE_MANIFEST_BYTES) throw new Error("Capture manifest exceeds 16 MiB limit or is not a file");
  const cached = manifestCache.get(absoluteManifest);
  if (cached && cached.key.startsWith(`${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:`)) {
    const archivePath = cached.manifest.version === 4 ? resolve(dirname(absoluteManifest), cached.manifest.archiveFile) : undefined;
    const archiveInfo = archivePath ? await stat(archivePath) : undefined;
    const identity = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${archiveInfo ? `${archiveInfo.dev}:${archiveInfo.ino}:${archiveInfo.size}:${archiveInfo.mtimeMs}` : ""}`;
    if (cached.key === identity) return cached.manifest;
  }
  const raw = JSON.parse(await Bun.file(absoluteManifest).text()) as unknown;
  const parsed = Schema.decodeUnknownSync(PublishedManifestSchema)(raw);
  const archivePath = parsed.version === 4 ? resolve(dirname(absoluteManifest), parsed.archiveFile) : undefined;
  const archiveInfo = archivePath ? await stat(archivePath) : undefined;
  const identity = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${archiveInfo ? `${archiveInfo.dev}:${archiveInfo.ino}:${archiveInfo.size}:${archiveInfo.mtimeMs}` : ""}`;
  if (parsed.version === 4) await openCaptureArchive(archivePath!, parsed);
  manifestCache.set(absoluteManifest, { key: identity, manifest: parsed });
  while (manifestCache.size > MAX_ENTRIES * 8) manifestCache.delete(manifestCache.keys().next().value!);
  return parsed;
}

export function resolveLiveLapCaptureArtifact(
  archivePath: string,
  snapshot: LiveArchiveSnapshot,
): { path: string; artifact: NonNullable<SessionCaptureSource["artifact"]>; chunk: ArchiveChunk; publicationIdentity: string } {
  const { generation: _generation, ...chunk } = snapshot.member;
  const manifest: ArchiveManifest = {
    version: 4, gameId: snapshot.gameId, sourceRevision: snapshot.sourceRevision,
    sourceByteLength: snapshot.sourceByteLength, sourceRecordCount: snapshot.sourceRecordCount,
    archiveFile: snapshot.archiveFile, chunks: [chunk],
  };
  const path = resolve(archivePath);
  return {
    path, artifact: { archivePath: path, entryName: chunk.entryName, manifest, liveSnapshot: snapshot },
    chunk, publicationIdentity: `${snapshot.captureEpoch}\0${snapshot.generation}\0${chunk.id}\0${chunk.memberOffset}:${chunk.compressedByteLength}:${chunk.byteLength}`,
  };
}
interface ResolvedCaptureArtifact {
  path: string;
  artifact?: SessionCaptureSource["artifact"];
  manifest: PublishedManifest;
  chunk: Chunk | ArchiveChunk;
  publicationIdentity: string;
}
interface CaptureArtifactReference {
  captureLayoutVersion?: number | null;
  captureArchiveFile?: string | null;
  lapGuid?: string | null;
}
export async function resolveLapCaptureArtifact(manifestPath: string, chunkId: string, expectedLapId?: number, reference?: CaptureArtifactReference): Promise<ResolvedCaptureArtifact> {
  return resolvePublishedCaptureArtifact(manifestPath, chunkId, true, expectedLapId, reference);
}
/** Apply the same path, symlink, size, and archive checks to actual native context members. */
async function resolveCaptureContextArtifact(manifestPath: string, chunkId: string): Promise<ResolvedCaptureArtifact> {
  return resolvePublishedCaptureArtifact(manifestPath, chunkId, false);
}
function assertManifestLayout(reference: CaptureArtifactReference, version: PublishedManifest["version"]): void {
  if (!((reference.captureLayoutVersion === 1 && version === 3) || (reference.captureLayoutVersion === 2 && version === 4))) {
    throw new Error("Capture layout version does not match manifest version");
  }
}
function assertChunkIdentity(chunk: Chunk | ArchiveChunk, expectedLapId: number | undefined, referenceGuid: string | null | undefined): void {
  const comparesGuid = Boolean(referenceGuid && chunk.lapGuid);
  const guidMatches = comparesGuid && referenceGuid!.toLowerCase() === chunk.lapGuid!.toLowerCase();
  // Reprocessed rows can use the immutable chunk only when its original GUID still matches.
  if (expectedLapId != null && chunk.lapId !== String(expectedLapId) && !guidMatches) {
    throw new Error(`Capture chunk ${chunk.id} lap ID mismatch: expected ${expectedLapId}, got ${chunk.lapId}`);
  }
  if (comparesGuid && !guidMatches) throw new Error(`Capture chunk ${chunk.id} original GUID disagrees with its lap record`);
}
function assertOwnedFrameWindow(chunk: Chunk | ArchiveChunk): void {
  if (!chunk.lapId || chunk.ownedFrameByteOffset == null || chunk.ownedFrameCount == null) throw new Error(`Capture manifest lap chunk ${chunk.id} is missing owned frame window`);
}
async function resolveManifestArchive(manifestDirectory: string, manifest: ArchiveManifest, reference: CaptureArtifactReference | undefined): Promise<string> {
  const path = resolve(manifestDirectory, manifest.archiveFile);
  if (reference && (!reference.captureArchiveFile || resolve(reference.captureArchiveFile) !== path)) throw new Error("Capture archive reference does not match manifest archive");
  const relativePath = relative(manifestDirectory, path);
  if (relativePath !== manifest.archiveFile || isAbsolute(relativePath)) throw new Error("Capture archive must be the manifest sibling capture.bin.gz");
  const [realDir, realPath] = await Promise.all([realpath(manifestDirectory), realpath(path)]);
  const realRelative = relative(realDir, realPath);
  if (realRelative !== manifest.archiveFile || isAbsolute(realRelative)) throw new Error("Capture archive escapes manifest directory");
  await openCaptureArchive(path, manifest);
  return path;
}
async function resolveChunkFile(manifestDirectory: string, chunk: Chunk): Promise<{ path: string; file: ReturnType<typeof Bun.file> }> {
  if (isAbsolute(chunk.path)) throw new Error(`Capture chunk path must be relative: ${chunk.path}`);
  const path = resolve(manifestDirectory, chunk.path);
  if (escapesDirectory(relative(manifestDirectory, path))) throw new Error(`Capture chunk path escapes manifest directory: ${chunk.path}`);
  const file = Bun.file(path);
  if (!await file.exists()) throw new Error(`Capture chunk ${chunk.id} is missing: ${path}`);
  const [realManifestDir, realChunkPath] = await Promise.all([realpath(manifestDirectory), realpath(path)]);
  if (escapesDirectory(relative(realManifestDir, realChunkPath))) throw new Error(`Capture chunk path escapes manifest directory: ${chunk.path}`);
  if (!await storedFileHasDecodedLength(path, chunk.byteLength)) throw new Error(`Capture chunk ${chunk.id} size mismatch: expected ${chunk.byteLength} decoded bytes, stored ${file.size}`);
  return { path, file };
}
async function resolvePublishedCaptureArtifact(manifestPath: string, chunkId: string, lapOnly: boolean, expectedLapId?: number, reference?: CaptureArtifactReference): Promise<ResolvedCaptureArtifact> {
  const absoluteManifest = resolve(manifestPath);
  const manifest = await loadCaptureManifest(absoluteManifest);
  if (reference) assertManifestLayout(reference, manifest.version);
  const manifestIdentity = `${absoluteManifest}\0${manifestCache.get(absoluteManifest)!.key}\0${chunkId}`;
  const chunk = manifest.chunks.find((candidate) => candidate.id === chunkId && (!lapOnly || candidate.kind === "lap"));
  if (!chunk) throw new Error(`Capture manifest ${absoluteManifest} has no ${lapOnly ? "lap " : ""}chunk ${chunkId}`);
  assertChunkIdentity(chunk, expectedLapId, reference?.lapGuid);
  if (lapOnly) assertOwnedFrameWindow(chunk);
  const manifestDirectory = dirname(absoluteManifest);
  if (manifest.version === 4) {
    const path = await resolveManifestArchive(manifestDirectory, manifest, reference);
    return { path, artifact: { archivePath: path, entryName: (chunk as ArchiveChunk).entryName, manifest }, manifest, chunk, publicationIdentity: manifestIdentity };
  }
  const { path, file } = await resolveChunkFile(manifestDirectory, chunk as Chunk);
  return { path, manifest, chunk, publicationIdentity: `${manifestIdentity}\0${path}:${file.size}:${file.lastModified}` };
}
export async function loadSessionCapture(source: SessionCaptureSource): Promise<Buffer> {
  const loaded = await loadSessionSource(source); if (loaded.kind === "packets") throw new Error("Session source contains canonical packets, not BIN frames"); return loaded.buffer;
}

async function resolveUnchangedContextArtifact(part: SessionCapturePart, manifestPath: string): Promise<ResolvedCaptureArtifact> {
  const { chunk } = part;
  const resolved = await resolveCaptureContextArtifact(manifestPath, chunk.id);
  if (resolved.manifest.sourceRevision !== part.manifestSourceRevision ||
      resolved.chunk.sourceStart !== chunk.sourceStart || resolved.chunk.sourceEnd !== chunk.sourceEnd ||
      resolved.chunk.sourceByteStart !== chunk.sourceByteStart || resolved.chunk.sourceByteEnd !== chunk.sourceByteEnd ||
      resolved.chunk.recordCount !== chunk.recordCount || resolved.chunk.parserBootstrapHash !== chunk.parserBootstrapHash) {
    throw new Error("Original capture source changed");
  }
  return resolved;
}

function assertParserContext(record: SessionCaptureRecord, expectedHash: string): void {
  if (record.kind !== "parser-bootstrap" || createHash("sha256").update(record.payload).digest("hex") !== expectedHash) {
    throw new Error("Original capture parser context is unavailable");
  }
}

/** Original records only; synthetic member priming and trailing duplicates are excluded. */
export async function* iterateOriginalCapturePartRecords(part: SessionCapturePart): AsyncGenerator<SessionCaptureRecord> {
  let capture = part.capture;
  let chunk = part.chunk;
  if (part.manifestPath) {
    const resolved = await resolveUnchangedContextArtifact(part, part.manifestPath);
    chunk = resolved.chunk;
    capture = { ...capture, rawFile: resolved.path, artifact: resolved.artifact };
  }
  const explicitStart = "sourceRecordByteOffset" in chunk ? chunk.sourceRecordByteOffset : undefined;
  const start = explicitStart ?? chunk.ownedFrameByteOffset;
  let count = 0;
  let first = true;
  for await (const record of iterateSessionCaptureRecordsFromSource(capture, { strict: true })) {
    if (start !== undefined && record.offset < start) continue;
    if (start === undefined && first && chunk.parserBootstrapHash) {
      first = false;
      assertParserContext(record, chunk.parserBootstrapHash);
      continue;
    }
    first = false;
    if (count === chunk.recordCount) break;
    count++;
    yield record;
  }
  if (count !== chunk.recordCount) throw new Error("Original capture record coverage is incomplete");
}
