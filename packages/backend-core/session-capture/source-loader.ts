import type { ImportedPacketWindow } from "@raceiq/game-sdk/games/types";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { MOTEC_SESSION_SOURCE } from "@raceiq/shared/integrations/motec";
import { gunzipBuffer, META_FRAME_MAGIC, SEGMENT_BOUNDARY_MAGIC, SEGMENT_BOUNDARY_VERSION, SEGMENT_CONTEXT_MAGIC, SEGMENT_CONTEXT_VERSION, SEGMENT_CONTEXT_END_MAGIC, iterateSessionFrameRecords, readFramePrefix, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { ACC_BROADCAST_CAPTURE_MAGIC, decodeAccBroadcastCaptureRecord } from "@raceiq/capture-formats/acc/broadcast-capture";
import { decodeMotecSourceArchive, type MotecOffsetEncoding } from "../motec/source-archive";
import { realpath, stat } from "node:fs/promises";
import { resolve, dirname, basename, relative, isAbsolute, sep } from "node:path";
import { MAX_CAPTURE_MANIFEST_BYTES, ManifestSchema, PublishedManifestSchema, type ArchiveChunk, type ArchiveManifest, type Chunk, type LiveArchiveSnapshot, type PublishedManifest } from "@raceiq/capture-splitting";
import { openCaptureArchive, openLiveCaptureMember } from "@raceiq/capture-splitting";
import { Schema } from "effect";
import { parseLd } from "@raceiq/game-sdk/motec/ld";
import { parseLdxBeacons } from "../motec/ldx";
import { resolveMotecTarget } from "../motec/targets";
import { countSourceFrameScanned } from "./test-instrumentation";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import {
  containsSparseCaptureFrames,
  encodeMetaFrame,
  encodeFrameLength,
  encodeParserBootstrapFrame,
  encodeSegmentBoundaryFrame,
  encodeSegmentContextFrame,
  encodeSegmentContextEndFrame,
  readFrameStreamStart,
  decodeParserBootstrapPayload,
  decodeSessionClockAnchorPayload,
  SPARSE_CAPTURE_FORMAT_MAGIC,
  SPARSE_CAPTURE_FORMAT_VERSION,
} from "@raceiq/capture-formats/session/framing";
import { decodeLmuSparseFrame, isLmuSparseFrame, lmuSparseSourceIdentity } from "@raceiq/capture-formats/session/lmu-sparse";
import { decodeKunosSparseFrame, isKunosSparseFrame, kunosSourceMagic } from "@raceiq/capture-formats/session/kunos-sparse";
import { decodeGenericSparseFrame, genericFrameIdentity, isGenericSparseFrame } from "@raceiq/capture-formats/session/generic-sparse";
import { isLMUPartitionCompanion, isLMUPartitionPrimary } from "@raceiq/capture-formats/lmu/partition-format";
import { getLMUCompanionVersion, getLMUPartitionKey, getLMUPartitionSourceLength, restoreLMUSourceFrame } from "@raceiq/capture-formats/lmu/partition";
import { LmuOpponentAdmissionError, readLmuOpponentRetention } from "./lmu-companion";

export interface SessionCaptureFrameRecord { readonly offset: number; readonly prefixOffset: number; readonly length: number; readonly frameIndex: number; readonly frame: Buffer; }
export interface SessionCaptureFrameIndex {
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
export interface SessionCaptureFile {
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
const MAX_CAPTURE_RECORD_BYTES = 16 * 1024 * 1024;
function assertCaptureRecordLength(length: number): void {
  if (length > MAX_CAPTURE_RECORD_BYTES) {
    throw new Error(`Capture record length ${length} exceeds 16 MiB limit`);
  }
}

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
function compatibleLmuCheckpointIdentity(frame: Buffer): string | null {
  const identity = lmuSparseSourceIdentity(frame);
  return identity === "lmu-source-2" || identity === "lmu-source-3" ? "lmu-native" : identity;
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
function key(source: SessionCaptureSource): string {
  const member = source.artifact?.manifest.chunks.find((chunk) => chunk.entryName === source.artifact!.entryName);
  const live = source.artifact?.liveSnapshot;
  return `${source.rawFile}\0${source.source ?? ""}\0${source.gameId}\0${source.carId}\0${source.trackId}\0${source.captureFormatVersion ?? ""}\0${source.artifact?.archivePath ?? ""}\0${source.artifact?.entryName ?? ""}\0${live ? `${live.captureEpoch}:${live.generation}:${live.member.id}:${live.member.memberOffset}:${live.member.compressedByteLength}:${live.member.byteLength}` : `${member?.memberOffset}:${member?.compressedByteLength}:${member?.byteLength}`}`;
}
async function streamForSource(source: SessionCaptureSource, file: SessionCaptureFile): Promise<{ stream: ReadableStream<Uint8Array>; gzip: boolean }> {
  if (!source.artifact) {
    const magic = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    return { stream: file.stream(), gzip: magic[0] === 0x1f && magic[1] === 0x8b };
  }
  const archive = source.artifact.liveSnapshot
    ? await openLiveCaptureMember(source.artifact.archivePath, source.artifact.liveSnapshot)
    : await openCaptureArchive(source.artifact.archivePath, source.artifact.manifest);
  const iterable = archive.readEntry(source.artifact.entryName);
  const iterator = iterable[Symbol.asyncIterator]();
  return {
    gzip: false,
    stream: new ReadableStream<Uint8Array>({
      async pull(controller) {
        const item = await iterator.next();
        if (item.done) controller.close(); else controller.enqueue(item.value);
      },
      async cancel() { await iterator.return?.(); },
    }),
  };
}
const sparseEligibilityCache = new Map<string, { signature: string; sparse: boolean }>();
export async function isSparseCaptureFile(rawFile: string, info?: Stats): Promise<boolean> {
  const metadata = info ?? await stat(rawFile);
  const signature = `${metadata.dev}:${metadata.ino}:${metadata.size}:${metadata.mtimeMs}`;
  const cached = sparseEligibilityCache.get(rawFile);
  if (cached?.signature === signature) return cached.sparse;
  const sparse = await hasSparseCaptureFormat(captureFileFactory(rawFile));
  if (sparseEligibilityCache.size >= 512) sparseEligibilityCache.clear();
  sparseEligibilityCache.set(rawFile, { signature, sparse });
  return sparse;
}
async function hasSparseCaptureFormat(
  file: SessionCaptureFile,
  streamOverride?: ReadableStream<Uint8Array>,
  compressedOverride?: boolean,
  admission?: () => Promise<boolean>,
): Promise<boolean> {
  const prefix = streamOverride ? new Uint8Array() : new Uint8Array(await file.slice(0, 2).arrayBuffer());
  let stream = streamOverride ?? file.stream();
  if (compressedOverride ?? (prefix[0] === 0x1f && prefix[1] === 0x8b)) {
    const decompressor = new DecompressionStream("gzip");
    stream = stream.pipeThrough(decompressor as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  }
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
async function* iterateStandaloneManifest(
  source: SessionCaptureSource,
  options: { admission?: () => Promise<boolean>; fromOffset?: number } = {},
): AsyncGenerator<SessionCaptureRecord> {
  const manifestInfo = await stat(source.rawFile);
  if (manifestInfo.size > MAX_CAPTURE_MANIFEST_BYTES) throw new Error("Capture manifest exceeds size limit");
  const stored = await readCaptureManifest(source.rawFile, manifestInfo.size, options.admission);
  await checkSessionCaptureAdmission(options.admission);
  const manifest = Schema.decodeUnknownSync(ManifestSchema)(JSON.parse(stored.toString("utf8")));
  if (manifest.version !== 3 || manifest.sourceCoordinates !== "native-wire-v1") throw new Error("Standalone session manifest lacks native-wire source coordinates");
  if (manifest.gameId !== source.gameId) throw new Error("Session source manifest game does not match replay game");
  const directory = await realpath(dirname(source.rawFile));
  let ordinal = 0;
  let sourceByteOffset = 12;
  let companionSource: SessionCaptureSource | null = null;
  // Assigned inside joinCompanion; the assertion keeps control flow from narrowing it to null for the final cleanup.
  let companionIterator = null as AsyncIterator<SessionCaptureRecord> | null;
  let companionPending: SessionCaptureRecord | null = null;
  let companionFailed = false;
  // After skipped chunks, the next primary seeks its content-bound pair instead of reading pairs in order.
  let companionSeek = false;
  // Companion records pair 1:1 with partition primaries, so the skipped source ordinal is the usual pair index.
  let companionSkip = 0;
  const retention = manifest.gameId === "lmu"
    ? await readLmuOpponentRetention(source.rawFile, { admission: options.admission })
    : null;
  if (manifest.gameId === "lmu" && manifest.opponentRetention === "retained" &&
      manifest.opponentCompanion && retention?.opponentAvailability === "complete") {
    const companionPath = resolve(directory, manifest.opponentCompanion.file);
    const resolvedCompanionPath = await realpath(companionPath);
    const companionRelative = relative(directory, resolvedCompanionPath);
    if (basename(manifest.opponentCompanion.file) !== manifest.opponentCompanion.file ||
        companionRelative === ".." || companionRelative.startsWith(`..${sep}`) || isAbsolute(companionRelative)) {
      throw new Error("Opponent companion path escapes capture directory");
    }
    companionSource = { ...source, rawFile: resolvedCompanionPath, artifact: undefined };
  }
  const joinCompanion = async (primary: Buffer): Promise<Buffer> => {
    if (!companionSource || companionFailed || !isLMUPartitionPrimary(primary)) return primary;
    // A companion stores its primary's key in its own version's digest, so the key is derived per companion version met.
    let keyVersion = 0;
    let primaryKey: string | null = null;
    const pairedKey = (companion: Buffer): string | null => {
      if (!isLMUPartitionCompanion(companion)) return null;
      const version = getLMUCompanionVersion(companion);
      if (version !== keyVersion) {
        keyVersion = version;
        primaryKey = getLMUPartitionKey(primary, version);
      }
      return primaryKey !== null && getLMUPartitionKey(companion) === primaryKey ? primaryKey : null;
    };
    try {
      while (!companionPending) {
        companionIterator ??= iterateSessionCaptureRecordsFromSource(
          companionSource,
          // Companion records are the other half of a primary frame already counted, not extra source frames.
          { strict: true, allowLegacyFullFrames: true, admission: options.admission, skipFrames: companionSeek ? companionSkip : 0, countScannedFrames: false },
        );
        const next = await companionIterator.next();
        if (next.done) {
          if (companionSeek && companionSkip > 0) {
            // Unpaired primaries made the skip overshoot; rescan the companion from its start.
            companionSkip = 0;
            companionIterator = null;
            continue;
          }
          companionFailed = true;
          return primary;
        }
        if (next.value.kind !== "frame") continue;
        if (companionSeek && !pairedKey(next.value.frame)) continue;
        companionSeek = false;
        companionPending = next.value;
      }
      const key = companionPending.kind === "frame" ? pairedKey(companionPending.frame) : null;
      if (companionPending.kind !== "frame" || !key) {
        companionFailed = true;
        return primary;
      }
      const restored = restoreLMUSourceFrame(primary, companionPending.frame, key);
      companionPending = null;
      return restored;
    } catch (error) {
      if (error instanceof LmuOpponentAdmissionError) throw error;
      companionFailed = true;
      return primary;
    }
  };
  try {
    for (const chunk of manifest.chunks) {
      await checkSessionCaptureAdmission(options.admission);
    if (chunk.firstOrdinal !== ordinal || chunk.sourceStart !== ordinal || chunk.sourceEnd !== ordinal + chunk.recordCount ||
        chunk.sourceByteStart !== sourceByteOffset || chunk.sourceByteEnd < chunk.sourceByteStart) {
      throw new Error(`Manifest chunk ${chunk.id} has discontinuous source coordinates`);
    }
    if (chunk.sourceRecordByteOffset === undefined) throw new Error(`Manifest chunk ${chunk.id} lacks sourceRecordByteOffset`);
    const path = resolve(directory, chunk.path);
    const resolvedPath = await realpath(path);
    const pathWithinDirectory = relative(directory, resolvedPath);
    if (!basename(chunk.path).endsWith(".bin")) throw new Error(`Manifest chunk ${chunk.id} is not a BIN artifact`);
    if (isAbsolute(chunk.path) || pathWithinDirectory === ".." || pathWithinDirectory.startsWith(`..${sep}`) || isAbsolute(pathWithinDirectory)) {
      throw new Error("Manifest chunk path escapes capture directory");
    }
    const chunkInfo = await stat(resolvedPath);
    if (chunkInfo.size !== chunk.byteLength) throw new Error(`Manifest chunk ${chunk.id} byte length mismatch`);
    if (chunk.recordCount === 0) {
      if (chunk.sourceByteEnd !== chunk.sourceByteStart) throw new Error(`Manifest chunk ${chunk.id} has bytes without source records`);
      ordinal = chunk.sourceEnd;
      sourceByteOffset = chunk.sourceByteEnd;
      continue;
    }
    if (options.fromOffset !== undefined && chunk.sourceByteEnd <= options.fromOffset) {
      ordinal = chunk.sourceEnd;
      sourceByteOffset = chunk.sourceByteEnd;
      companionSeek = true;
      companionSkip = chunk.sourceEnd;
      continue;
    }
    let emitted = 0;
    let virtualOffset = chunk.sourceByteStart;
    let foundStart = false;
    const chunkSource = { ...source, rawFile: resolvedPath, artifact: undefined };
    for await (const record of iterateSessionCaptureRecordsFromSource(chunkSource, { strict: true, admission: options.admission })) {
      if (record.offset < chunk.sourceRecordByteOffset) continue;
      if (!foundStart) {
        if (record.offset !== chunk.sourceRecordByteOffset) throw new Error(`Manifest chunk ${chunk.id} sourceRecordByteOffset is not record-aligned`);
        foundStart = true;
      }
      if (emitted >= chunk.recordCount) break;
      const frame = record.kind === "frame" ? await joinCompanion(record.frame) : null;
      const sourceFrameLength = record.kind === "frame"
        ? getLMUPartitionSourceLength(record.frame) ?? record.frame.length
        : 0;
      const wireLength = record.kind === "frame"
        ? encodeFrameLength(sourceFrameLength, record.frameTimeMs).length + sourceFrameLength
        : record.endOffset - record.offset;
      if (record.kind === "frame" && record.prefixOffset !== undefined) record.prefixOffset += virtualOffset - record.offset;
      yield record.kind === "frame"
        ? { ...record, offset: virtualOffset, endOffset: virtualOffset + wireLength, frame: frame! }
        : { ...record, offset: virtualOffset, endOffset: virtualOffset + wireLength };
      virtualOffset += wireLength;
      emitted++;
    }
    if (!foundStart && chunk.recordCount !== 0 || emitted !== chunk.recordCount || virtualOffset !== chunk.sourceByteEnd) {
      throw new Error(`Manifest chunk ${chunk.id} source coordinate mismatch`);
    }
    ordinal = chunk.sourceEnd;
    sourceByteOffset = chunk.sourceByteEnd;
    }
  } finally {
    await companionIterator?.return?.();
  }
  if (ordinal !== manifest.sourceRecordCount || sourceByteOffset !== manifest.sourceByteLength) throw new Error("Session source manifest totals do not match chunk coordinates");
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
    /** Standalone manifests only: chunks ending at or before this source offset are skipped unread. */
    fromOffset?: number;
    /** Drop this many leading frame records; their sparse deltas are decoded only to continue a chain. */
    skipFrames?: number;
    countScannedFrames?: boolean;
  } = {},
): AsyncGenerator<SessionCaptureRecord> {
  await checkSessionCaptureAdmission(options.admission);
  if (source.rawFile.endsWith("manifest.json") && source.buffer === undefined) {
    yield* iterateStandaloneManifest(source, { admission: options.admission, fromOffset: options.fromOffset });
    return;
  }
  if (source.rawFile.toLowerCase().endsWith(".ibt")) throw new Error("Original IBT sources are packet-index captures, not BIN frames");

  const file = source.buffer ? captureFileFromBuffer(source.buffer) : captureFileFactory(source.rawFile);
  if (!options.allowLegacyFullFrames && source.captureFormatVersion !== 1) {
    // Persisted converted captures can contain only full checkpoints; match buffered replay eligibility.
    const first = await streamForSource(source, file);
    if (!await hasSparseCaptureFormat(file, first.stream, first.gzip, options.admission)) {
      throw new Error("Legacy full-frame captures are not supported; provide a sparse RaceIQ capture.");
    }
  }
  const selected = await streamForSource(source, file);
  let stream = selected.stream as ReadableStream<Uint8Array>;
  if (selected.gzip) {
    const decompressor = new DecompressionStream("gzip");
    const byteDecompressor = decompressor as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
    stream = stream.pipeThrough(byteDecompressor);
  }

  const reader = stream.getReader();
  let pending = Buffer.alloc(0);
  let offset = 0;
  let initialized = false;
  let prefixOffset: number | undefined;
  let previous: Buffer | null = null;
  let checkpointOffset = -1;
  let checkpointIdentity: string | null = null;
  let sawFrame = false;
  let sawClockAnchor = false;
  const skipFrames = options.skipFrames ?? 0;
  let skipped = 0;
  // Skipped deltas since the last decoded frame, replayed only when a later frame needs the chain.
  const deferred: { payload: Buffer; frameOffset: number }[] = [];
  const decodeSparse = (payload: Buffer, frameOffset: number): Buffer => {
    const lmuDelta = isLmuSparseFrame(payload);
    const genericDelta = isGenericSparseFrame(payload);
    const kunosDelta = !lmuDelta && !genericDelta;
    if (!previous) throw new Error(`Invalid sparse checkpoint at ${frameOffset}`);
    if (lmuDelta && checkpointIdentity !== compatibleLmuCheckpointIdentity(previous)) throw new Error(`Invalid LMU sparse checkpoint identity at ${frameOffset}`);
    if (kunosDelta && (!checkpointIdentity || !checkpointIdentity.startsWith("kunos-") || Number(checkpointIdentity.slice(6)) !== kunosSourceMagic(previous))) {
      throw new Error(`Invalid Kunos sparse checkpoint identity at ${frameOffset}`);
    }
    if (genericDelta && (!checkpointIdentity || genericFrameIdentity(previous) !== checkpointIdentity)) {
      throw new Error(`Invalid generic sparse checkpoint identity at ${frameOffset}`);
    }
    const frame = genericDelta ? decodeGenericSparseFrame(payload, previous)
      : lmuDelta ? decodeLmuSparseFrame(payload, previous) : decodeKunosSparseFrame(payload, previous);
    if (lmuDelta) {
      const lmuIdentity = compatibleLmuCheckpointIdentity(frame);
      if (lmuIdentity === null || lmuIdentity !== checkpointIdentity) throw new Error(`Invalid LMU sparse frame at ${frameOffset}`);
    }
    if (kunosDelta && kunosSourceMagic(frame) !== Number(checkpointIdentity!.slice(6))) {
      throw new Error(`Invalid Kunos sparse frame identity at ${frameOffset}`);
    }
    return frame;
  };
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      await checkSessionCaptureAdmission(options.admission);
      pending = pending.length === 0
        ? Buffer.from(next.value)
        : Buffer.concat([pending, next.value]);

      if (!initialized) {
        if (pending.length < 8) continue;
        if (pending.readUInt32LE(0) === META_FRAME_MAGIC) {
          const metaLength = pending.readUInt32LE(4);
          if (options.strict && metaLength !== 4) throw new Error("Invalid canonical capture header");
          assertCaptureRecordLength(metaLength);
          if (pending.length < 8 + metaLength) continue;
          pending = pending.subarray(8 + metaLength);
          offset = 8 + metaLength;
        }
        initialized = true;
      }

      while (pending.length >= 4) {
        const frameLength = pending.readUInt32LE(0);
        if (frameLength === META_FRAME_MAGIC) {
          if (pending.length < 8) break;
          const metaLength = pending.readUInt32LE(4);
          assertCaptureRecordLength(metaLength);
          if (pending.length < 8 + metaLength) break;
          const metaPayload = pending.subarray(8, 8 + metaLength);
          const magic = metaLength >= 4 ? metaPayload.readUInt32LE(0) : null;
          const version = metaLength >= 8 ? metaPayload.readUInt32LE(4) : null;
          const anchor = decodeSessionClockAnchorPayload(metaPayload);
          if (anchor) {
            if (sawFrame || sawClockAnchor) throw new Error("Invalid or misplaced session clock anchor");
            sawClockAnchor = true;
            yield { ...anchor, offset, endOffset: offset + 8 + metaLength };
          } else if (magic === ACC_BROADCAST_CAPTURE_MAGIC) {
            prefixOffset ??= offset;
            try {
              yield { kind: "acc-broadcast", offset, endOffset: offset + 8 + metaLength, bytes: pending.subarray(0, 8 + metaLength), batch: decodeAccBroadcastCaptureRecord(metaPayload) };
            } catch (error) {
              yield { kind: "acc-broadcast-malformed", offset, endOffset: offset + 8 + metaLength, bytes: pending.subarray(0, 8 + metaLength), reason: error instanceof Error ? error.message : "invalid ACCB record" };
            }
          } else if (metaLength === 8 && magic === SEGMENT_BOUNDARY_MAGIC && version === SEGMENT_BOUNDARY_VERSION) {
            previous = null;
            deferred.length = 0;
            checkpointOffset = -1;
            checkpointIdentity = null;
            prefixOffset = undefined;
            yield { kind: "segment-boundary", offset, endOffset: offset + 8 + metaLength };
          } else if (metaLength === 8 && magic === SEGMENT_CONTEXT_MAGIC && version === SEGMENT_CONTEXT_VERSION) {
            prefixOffset = undefined;
            yield { kind: "segment-context", offset, endOffset: offset + 8 + metaLength };
          } else if (metaLength === 8 && magic === SEGMENT_CONTEXT_END_MAGIC && version === SEGMENT_CONTEXT_VERSION) {
            previous = null;
            deferred.length = 0;
            checkpointOffset = -1;
            checkpointIdentity = null;
            prefixOffset = undefined;
            yield { kind: "segment-context-end", offset, endOffset: offset + 8 + metaLength };
          } else if (metaLength === 8 && magic === SPARSE_CAPTURE_FORMAT_MAGIC && version === SPARSE_CAPTURE_FORMAT_VERSION) {
            // Format markers do not change native frame or opponent-source state.
          } else {
            const bootstrap = decodeParserBootstrapPayload(metaPayload);
            if (bootstrap) {
              previous = null;
              deferred.length = 0;
              checkpointOffset = -1;
              checkpointIdentity = null;
              yield { ...bootstrap, offset, endOffset: offset + 8 + metaLength };
            } else {
              prefixOffset ??= offset;
              yield { kind: "metadata", offset, endOffset: offset + 8 + metaLength, bytes: pending.subarray(0, 8 + metaLength) };
              if (options.strict && (metaLength === 8 || !(offset === 0 && metaLength === 4))) throw new Error(`Unknown capture metadata at ${offset}`);
            }
          }
          pending = pending.subarray(8 + metaLength);
          offset += 8 + metaLength;
          continue;
        }
        sawFrame = true;
        assertCaptureRecordLength(frameLength & 0x7fffffff);
        if ((frameLength & 0x80000000) !== 0 && pending.length < 12) break;
        const prefix = readFramePrefix(pending, 0);
        if (!prefix) {
          if (options.strict) throw new Error(`Invalid capture frame prefix at ${offset}`);
          break;
        }
        const payloadLength = prefix.length;
        if (pending.length < prefix.prefixBytes + payloadLength) break;
        const frameOffset = offset;
        const payload = pending.subarray(prefix.prefixBytes, prefix.prefixBytes + payloadLength);
        pending = pending.subarray(prefix.prefixBytes + payloadLength);
        offset += prefix.prefixBytes + payloadLength;
        let frame: Buffer = payload;
        const genericDelta = isGenericSparseFrame(payload);
        if (genericDelta || isLmuSparseFrame(payload) || isKunosSparseFrame(payload)) {
          const backDistance = genericDelta
            ? (payload.length >= 9 ? payload.readUInt32LE(5) : 0)
            : (payload.length >= 8 ? payload.readUInt32LE(4) : 0);
          if (!previous || checkpointOffset < 0 || backDistance <= 0 ||
              backDistance !== frameOffset - checkpointOffset) {
            throw new Error(`Invalid sparse checkpoint at ${frameOffset}`);
          }
          if (skipped < skipFrames) {
            deferred.push({ payload, frameOffset });
            skipped++;
            prefixOffset = undefined;
            continue;
          }
          for (const entry of deferred) previous = decodeSparse(entry.payload, entry.frameOffset);
          deferred.length = 0;
          frame = decodeSparse(payload, frameOffset);
        } else {
          deferred.length = 0;
          const lmuIdentity = compatibleLmuCheckpointIdentity(payload);
          const magic = kunosSourceMagic(payload);
          checkpointIdentity = lmuIdentity ?? (magic ? `kunos-${magic}` : genericFrameIdentity(payload));
          checkpointOffset = checkpointIdentity ? frameOffset : -1;
        }
        previous = frame;
        if (skipped < skipFrames) {
          skipped++;
          prefixOffset = undefined;
          continue;
        }
        if (options.countScannedFrames !== false) countSourceFrameScanned();
        const record: Extract<SessionCaptureRecord, { kind: "frame" }> = { kind: "frame", offset: frameOffset, endOffset: offset, frame };
        if (prefixOffset !== undefined) record.prefixOffset = prefixOffset;
        if (prefix.frameTimeMs !== undefined) record.frameTimeMs = prefix.frameTimeMs;
        prefixOffset = undefined;
        yield record;
      }
    }
    if (options.strict && (!initialized || pending.length !== 0)) throw new Error(`Truncated capture record at ${offset}`);
  } finally {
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
    const storedBytes = Buffer.from(await file.arrayBuffer());
    bytes = storedBytes[0] === 0x1f && storedBytes[1] === 0x8b ? gunzipSync(storedBytes) : storedBytes;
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
export interface ResolvedCaptureArtifact {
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
export async function resolveCaptureContextArtifact(manifestPath: string, chunkId: string): Promise<ResolvedCaptureArtifact> {
  return resolvePublishedCaptureArtifact(manifestPath, chunkId, false);
}
async function resolvePublishedCaptureArtifact(manifestPath: string, chunkId: string, lapOnly: boolean, expectedLapId?: number, reference?: CaptureArtifactReference): Promise<ResolvedCaptureArtifact> {
  const absoluteManifest = resolve(manifestPath);
  const manifest = await loadCaptureManifest(absoluteManifest);
  if (reference && !((reference.captureLayoutVersion === 1 && manifest.version === 3) ||
      (reference.captureLayoutVersion === 2 && manifest.version === 4))) {
    throw new Error("Capture layout version does not match manifest version");
  }
  const manifestIdentity = `${absoluteManifest}\0${manifestCache.get(absoluteManifest)!.key}\0${chunkId}`;
  const chunk = manifest.chunks.find((candidate) => candidate.id === chunkId && (!lapOnly || candidate.kind === "lap"));
  if (!chunk) throw new Error(`Capture manifest ${absoluteManifest} has no ${lapOnly ? "lap " : ""}chunk ${chunkId}`);
  // Reprocessed rows can use the immutable chunk only when its original GUID still matches.
  const lapGuidMatches = Boolean(reference?.lapGuid && chunk.lapGuid &&
    reference.lapGuid.toLowerCase() === chunk.lapGuid.toLowerCase());
  if (expectedLapId != null && chunk.lapId !== String(expectedLapId) && !lapGuidMatches) {
    throw new Error(`Capture chunk ${chunkId} lap ID mismatch: expected ${expectedLapId}, got ${chunk.lapId}`);
  }
  if (reference?.lapGuid && chunk.lapGuid && reference.lapGuid.toLowerCase() !== chunk.lapGuid.toLowerCase()) {
    throw new Error(`Capture chunk ${chunkId} original GUID disagrees with its lap record`);
  }
  if (lapOnly && (!chunk.lapId || chunk.ownedFrameByteOffset == null || chunk.ownedFrameCount == null)) throw new Error(`Capture manifest lap chunk ${chunkId} is missing owned frame window`);
  if (manifest.version === 4) {
    const path = resolve(dirname(absoluteManifest), manifest.archiveFile);
    if (reference && (!reference.captureArchiveFile || resolve(reference.captureArchiveFile) !== path)) throw new Error("Capture archive reference does not match manifest archive");
    const relativePath = relative(dirname(absoluteManifest), path);
    if (relativePath !== manifest.archiveFile || isAbsolute(relativePath)) throw new Error("Capture archive must be the manifest sibling capture.bin.gz");
    const [realDir, realPath] = await Promise.all([realpath(dirname(absoluteManifest)), realpath(path)]);
    const realRelative = relative(realDir, realPath);
    if (realRelative !== manifest.archiveFile || isAbsolute(realRelative)) throw new Error("Capture archive escapes manifest directory");
    await openCaptureArchive(path, manifest);
    return { path, artifact: { archivePath: path, entryName: (chunk as ArchiveChunk).entryName, manifest }, manifest, chunk, publicationIdentity: manifestIdentity };
  }
  const legacy = chunk as Chunk;
  if (isAbsolute(legacy.path)) throw new Error(`Capture chunk path must be relative: ${legacy.path}`);
  const path = resolve(dirname(absoluteManifest), legacy.path);
  const rel = relative(dirname(absoluteManifest), path);
  if (rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(rel)) throw new Error(`Capture chunk path escapes manifest directory: ${legacy.path}`);
  const file = Bun.file(path);
  if (!await file.exists()) throw new Error(`Capture chunk ${chunkId} is missing: ${path}`);
  const [realManifestDir, realChunkPath] = await Promise.all([realpath(dirname(absoluteManifest)), realpath(path)]);
  const realRelative = relative(realManifestDir, realChunkPath);
  if (realRelative === ".." || realRelative.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(realRelative)) throw new Error(`Capture chunk path escapes manifest directory: ${legacy.path}`);
  if (file.size !== legacy.byteLength) throw new Error(`Capture chunk ${chunkId} size mismatch: expected ${legacy.byteLength}, got ${file.size}`);
  return { path, manifest, chunk, publicationIdentity: `${manifestIdentity}\0${path}:${file.size}:${file.lastModified}` };
}
export async function loadSessionCapture(source: SessionCaptureSource): Promise<Buffer> {
  const loaded = await loadSessionSource(source); if (loaded.kind === "packets") throw new Error("Session source contains canonical packets, not BIN frames"); return loaded.buffer;
}

/** Original records only; synthetic member priming and trailing duplicates are excluded. */
export async function* iterateOriginalCapturePartRecords(part: SessionCapturePart): AsyncGenerator<SessionCaptureRecord> {
  let capture = part.capture;
  let chunk = part.chunk;
  if (part.manifestPath) {
    const resolved = await resolveCaptureContextArtifact(part.manifestPath, chunk.id);
    if (resolved.manifest.sourceRevision !== part.manifestSourceRevision ||
        resolved.chunk.sourceStart !== chunk.sourceStart || resolved.chunk.sourceEnd !== chunk.sourceEnd ||
        resolved.chunk.sourceByteStart !== chunk.sourceByteStart || resolved.chunk.sourceByteEnd !== chunk.sourceByteEnd ||
        resolved.chunk.recordCount !== chunk.recordCount || resolved.chunk.parserBootstrapHash !== chunk.parserBootstrapHash) {
      throw new Error("Original capture source changed");
    }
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
      if (record.kind !== "parser-bootstrap" || createHash("sha256").update(record.payload).digest("hex") !== chunk.parserBootstrapHash) {
        throw new Error("Original capture parser context is unavailable");
      }
      continue;
    }
    first = false;
    if (count === chunk.recordCount) break;
    count++;
    yield record;
  }
  if (count !== chunk.recordCount) throw new Error("Original capture record coverage is incomplete");
}
