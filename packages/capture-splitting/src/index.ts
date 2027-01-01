import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { basename, join } from "node:path";
import { createGunzip } from "node:zlib";
import { Effect, Schema } from "effect";
import {
  iterateSessionCaptureRecordsAsync,
  PARSER_ANCHOR_INTERVAL, PARSER_BOOTSTRAP_VERSION, type SessionCaptureRecord,
} from "@raceiq/capture-formats/session/framing";
import { detectStoredEncoding, readStoredFile, storedFileHasDecodedLength, type StoredEncoding } from "@raceiq/capture-formats/session/stored-file";
import { MAX_CAPTURE_MANIFEST_BYTES, MAX_CANDIDATE_SUFFIX_FRAMES, LapProvenanceFields, TRAILING_CONTEXT_GAME_IDS, ManifestSchema, PublishedManifestSchema, type PublishedManifest, type GameId, type LapWindow, type Progress } from "./contract";
import { openCaptureArchive } from "./archive";
import { CaptureMemberWriter, isContextMarker, isHeldBack, isSourceNote } from "./capture-member-writer";
import { isNextLapWindow } from "./prepare";
import { SplitFailure } from "./split-failure";
import { matchesNativeRecord } from "./streaming";
const STATEFUL_GAME_IDS = new Set<GameId>(["ac-evo", "ams2", "f1-2025", "iracing", "gt7", "raceroom"]);

interface SplitOptions {
  readonly sourcePath: string;
  readonly outputDirectory: string;
  readonly gameId: GameId;
  readonly sourceRevision: string;
  readonly lapWindows: readonly LapWindow[];
  readonly onProgress?: (progress: Progress) => void;
}

const parseError = (e: unknown) => {
  const ioCode = e instanceof Error && "code" in e && typeof e.code === "string" && e.code.startsWith("E");
  return new SplitFailure(
    ioCode ? "IO" : "FORMAT",
    e instanceof Error ? e.message : String(e),
    { cause: e },
  );
};
const source = async function* (path: string, encoding: StoredEncoding, signal: AbortSignal, consumed?: { bytes: number }): AsyncGenerator<Uint8Array> {
  const input = encoding === "zstd" || encoding === "compact" ? Readable.from(readStoredFile(path)) : createReadStream(path);
  const stream = encoding === "gzip" ? input.pipe(createGunzip()) : input;
  const abort = () => stream.destroy(signal.reason instanceof Error ? signal.reason : new Error("Split interrupted"));
  signal.addEventListener("abort", abort, { once: true });
  try {
    for await (const chunk of stream) {
      if (signal.aborted) throw signal.reason;
      if (consumed) consumed.bytes += chunk.byteLength;
      yield chunk as Buffer;
    }
  } finally {
    signal.removeEventListener("abort", abort);
    input.destroy();
    if (stream !== input) stream.destroy();
  }
};

const readSourceEncoding = async (path: string, code: "FORMAT" | "VERIFY", tooShort: string): Promise<StoredEncoding> => {
  const probe = await open(path, "r");
  const magic = Buffer.alloc(16);
  try {
    const { bytesRead } = await probe.read(magic, 0, magic.length, 0);
    if (bytesRead < 2) throw new SplitFailure(code, tooShort);
  } finally { await probe.close(); }
  return detectStoredEncoding(magic);
};

const validateParserCheckpoint = (gameId: GameId, { lapId, parserCheckpoint }: LapWindow): void => {
  const stateful = STATEFUL_GAME_IDS.has(gameId);
  if (parserCheckpoint === undefined) {
    if (stateful) throw new SplitFailure("GAME", `parser checkpoint required for ${gameId} lap ${lapId}`);
    return;
  }
  if (!stateful || !(parserCheckpoint instanceof Uint8Array) || parserCheckpoint.byteLength === 0) {
    throw new SplitFailure("GAME", `invalid parser checkpoint for ${gameId} lap ${lapId}`);
  }
};

const validateLapWindows = (gameId: GameId, windows: readonly LapWindow[]): void => {
  const lapIds = new Set<string>();
  let prior = -1;
  for (const window of windows) {
    if (!isNextLapWindow(window, lapIds, prior)) {
      throw new SplitFailure("FORMAT", "lap windows must have unique identities, ordered offsets, and valid frame counts");
    }
    validateParserCheckpoint(gameId, window);
    const trailingContextFrameCount = window.trailingContextFrameCount ?? 0;
    if (!Number.isSafeInteger(trailingContextFrameCount) || trailingContextFrameCount < 0 || trailingContextFrameCount > 1) {
      throw new SplitFailure("FORMAT", "at most one trailing context frame is supported");
    }
    lapIds.add(window.lapId); prior = window.startByteOffset;
  }
};

/** Follows the source through the lap windows and decides which lap owns each frame. */
class LapWindowCursor {
  /** Finished lap that may still take the next frame as its completion context. */
  trailingLap: LapWindow | null = null;
  private readonly windows: readonly LapWindow[];
  private index = 0;
  private remaining = 0;
  private endOffset = -1;

  constructor(windows: readonly LapWindow[]) {
    this.windows = windows;
  }

  /** End the current lap one frame early when the next lap starts on its last frame, and return the shortened lap. */
  endAtSharedFrame(record: SessionCaptureRecord): LapWindow | null {
    if (!this.remaining) return null;
    if (isSourceNote(record)) return null;
    if (record.kind !== "frame") throw new SplitFailure("FORMAT", "lap window crosses a parser or segment boundary");
    const next = this.windows[this.index + 1];
    if (!next || record.offset < next.startByteOffset) return null;
    const current = this.windows[this.index]!;
    if (record.offset !== next.startByteOffset || this.remaining !== 1 || current.frameCount < 2) {
      throw new SplitFailure("FORMAT", "lap windows overlap beyond one shared frame");
    }
    this.remaining = 0;
    this.endOffset = record.offset;
    this.trailingLap = current;
    this.index++;
    return current;
  }

  awaitsTrailingFrame(): boolean {
    return this.trailingLap !== null && this.trailingLap.trailingContextFrameCount === 1;
  }

  startsWindow(record: SessionCaptureRecord): boolean {
    return record.kind === "frame" && this.index < this.windows.length && record.offset === this.windows[this.index]!.startByteOffset;
  }

  ownerOf(record: SessionCaptureRecord): LapWindow | null {
    if (this.remaining && isSourceNote(record)) return this.windows[this.index]!;
    if (record.kind !== "frame" || this.index >= this.windows.length) return null;
    const window = this.windows[this.index]!;
    if (this.remaining) return window;
    if (record.offset > window.startByteOffset) throw new SplitFailure("FORMAT", "lap window start is not aligned to a source frame");
    if (record.offset < window.startByteOffset) return null;
    if (record.offset < this.endOffset) throw new SplitFailure("FORMAT", "lap windows overlap");
    this.remaining = window.frameCount;
    return window;
  }

  countOwned(lap: LapWindow, record: SessionCaptureRecord): void {
    if (record.kind !== "frame" || --this.remaining > 0) return;
    this.endOffset = record.endOffset;
    this.trailingLap = lap;
    this.index++;
  }

  assertComplete(): void {
    if (this.index !== this.windows.length || this.remaining) throw new SplitFailure("FORMAT", "lap window extends past source");
  }
}

const endsTrailingContext = (record: SessionCaptureRecord): boolean =>
  record.kind === "frame" || record.kind === "segment-boundary" || record.kind === "parser-bootstrap" || isContextMarker(record);

/** Copy the completion frame into the finished lap when it has one, then release the records held back for it. */
const settleTrailingLap = async (
  trailingLap: LapWindow, record: SessionCaptureRecord, cursor: LapWindowCursor, writer: CaptureMemberWriter,
): Promise<void> => {
  const startsWindow = cursor.startsWindow(record);
  if (record.kind === "frame" && writer.isLapOpen(trailingLap.lapId) && (startsWindow || cursor.awaitsTrailingFrame())) {
    await writer.writeFrame(record);
    writer.updateLap(trailingLap.lapId, { trailingContextFrameCount: 1 });
  } else if (startsWindow || !endsTrailingContext(record)) return;
  cursor.trailingLap = null;
  await writer.writeHeldBackRecords();
};

const splitRecords = async (options: SplitOptions, encoding: StoredEncoding, writer: CaptureMemberWriter, signal: AbortSignal): Promise<void> => {
  const cursor = new LapWindowCursor(options.lapWindows);
  for await (const record of iterateSessionCaptureRecordsAsync(source(options.sourcePath, encoding, signal), { strict: true })) {
    if (signal.aborted) throw signal.reason;
    const shortened = cursor.endAtSharedFrame(record);
    if (shortened) writer.updateLap(shortened.lapId, { ownedFrameCount: shortened.frameCount - 1 });
    if (isHeldBack(record) && cursor.awaitsTrailingFrame()) {
      writer.holdBack(record);
      continue;
    }
    const lap = cursor.ownerOf(record);
    if (cursor.trailingLap) await settleTrailingLap(cursor.trailingLap, record, cursor, writer);
    await writer.openMember(lap, record);
    await writer.writeRecord(lap, record);
    if (lap) cursor.countOwned(lap, record);
    options.onProgress?.({
      phase: "write", records: writer.recordCount, frames: writer.frameCount, bytes: writer.outputBytes,
      completedLapArtifacts: writer.completedLaps, totalLapArtifacts: options.lapWindows.length,
    });
  }
  await writer.writeHeldBackRecords();
  await writer.closeMember();
  cursor.assertComplete();
};

const publishManifest = async (
  options: SplitOptions, sourceByteLength: number, writer: CaptureMemberWriter, signal: AbortSignal,
): Promise<PublishedManifest> => {
  const manifest = Schema.decodeSync(ManifestSchema)({
    version: 3, gameId: options.gameId, sourceRevision: options.sourceRevision,
    sourceByteLength, sourceRecordCount: writer.recordCount, chunks: writer.chunks,
  });
  const manifestJSON = JSON.stringify(manifest);
  if (Buffer.byteLength(manifestJSON) > MAX_CAPTURE_MANIFEST_BYTES) throw new SplitFailure("VERIFY", "Capture manifest exceeds 16 MiB limit");
  await Effect.runPromise(verifyManifest(
    options.sourcePath, options.outputDirectory, manifest,
    { sourceRevision: options.sourceRevision, gameId: options.gameId },
    (records, frames, bytes) => options.onProgress?.({
      phase: "verify", records, frames, bytes,
      completedLapArtifacts: writer.completedLaps, totalLapArtifacts: options.lapWindows.length,
    }),
  ), { signal });
  signal.throwIfAborted();
  const manifestHandle = await open(join(options.outputDirectory, "manifest.json"), "wx");
  try {
    await manifestHandle.writeFile(manifestJSON);
    await manifestHandle.sync();
  } finally { await manifestHandle.close(); }
  return manifest;
};

/** Split decoded capture records in one streaming pass. */
export const splitCapture = (options: SplitOptions): Effect.Effect<PublishedManifest, SplitFailure> => Effect.tryPromise({
  try: async (signal) => {
    const fileInfo = await stat(options.sourcePath);
    const encoding = await readSourceEncoding(options.sourcePath, "FORMAT", "capture is too short");
    await mkdir(options.outputDirectory, { recursive: true });
    validateLapWindows(options.gameId, options.lapWindows);
    const writer = new CaptureMemberWriter(options.outputDirectory, options.gameId, options.sourceRevision, signal);
    try {
      await splitRecords(options, encoding, writer, signal);
      return await publishManifest(options, fileInfo.size, writer, signal);
    } catch (error) {
      await writer.abandon();
      throw error instanceof SplitFailure ? error : parseError(error);
    }
  },
  catch: (e) => e instanceof SplitFailure ? e : new SplitFailure("IO", e instanceof Error ? e.message : String(e), { cause: e }),
});

type PublishedChunk = PublishedManifest["chunks"][number];
type RecordIterator = AsyncIterator<SessionCaptureRecord, number>;
type VerifyProgress = (records: number, frames: number, bytes: number) => void;

/** Reads source records in order and lets a member hand back records that belong to the next one. */
class SourceRecordReader {
  readonly returned: SessionCaptureRecord[] = [];
  lookahead: IteratorResult<SessionCaptureRecord, number>;
  private readonly iterator: RecordIterator;
  private readonly signal: AbortSignal;
  private readonly onProgress: VerifyProgress | undefined;
  private records = 0;
  private frames = 0;

  constructor(iterator: RecordIterator, first: IteratorResult<SessionCaptureRecord, number>, signal: AbortSignal, onProgress: VerifyProgress | undefined) {
    this.iterator = iterator;
    this.lookahead = first;
    this.signal = signal;
    this.onProgress = onProgress;
  }

  async read(): Promise<SessionCaptureRecord | null> {
    this.signal.throwIfAborted();
    if (this.returned.length > 0) return this.returned.shift()!;
    if (this.lookahead.done) return null;
    const value = this.lookahead.value;
    this.lookahead = await this.iterator.next();
    this.signal.throwIfAborted();
    this.records++;
    if (value.kind === "frame") this.frames++;
    this.onProgress?.(this.records, this.frames, value.endOffset);
    return value;
  }
}

interface Verification {
  readonly manifest: PublishedManifest;
  readonly source: SourceRecordReader;
  readonly seenLapIds: Set<string>;
  readonly verifiesTrailingContext: boolean;
  readonly recentSourceFrames: SessionCaptureRecord[];
  expectedOrdinal: number;
}

interface VerifiedMember {
  readonly chunk: PublishedChunk;
  readonly path: string;
  /** Where source records begin, when the member may carry copied native context before them. */
  readonly nativePrefixOffset: number | undefined;
  readonly iterator: RecordIterator;
  next: IteratorResult<SessionCaptureRecord, number>;
  records: number;
  frames: number;
  firstFrameOffset: number | undefined;
}

const isSha256 = (hash: string): boolean => /^[0-9a-f]{64}$/.test(hash);

const hasValidRange = (chunk: PublishedChunk): boolean =>
  chunk.recordCount >= 1 && chunk.sourceEnd - chunk.sourceStart === chunk.recordCount &&
  chunk.sourceStart === chunk.firstOrdinal && chunk.sourceByteEnd > chunk.sourceByteStart;

const hasNewLapIdentity = (chunk: PublishedChunk, seenLapIds: ReadonlySet<string>): boolean =>
  !!chunk.lapId && chunk.lapNumber !== undefined && !seenLapIds.has(chunk.lapId) &&
  chunk.ownedFrameByteOffset !== undefined && chunk.ownedFrameCount !== undefined;

const hasValidLapContext = (chunk: PublishedChunk, gameId: GameId, maxTrailingFrames: number): boolean =>
  STATEFUL_GAME_IDS.has(gameId) === (chunk.parserBootstrapHash !== undefined) &&
  (chunk.parserBootstrapHash === undefined || isSha256(chunk.parserBootstrapHash)) &&
  (chunk.trailingContextFrameCount ?? 0) <= maxTrailingFrames;

const hasLapFields = (chunk: PublishedChunk): boolean =>
  chunk.lapId !== undefined || chunk.lapNumber !== undefined ||
  chunk.ownedFrameByteOffset !== undefined || chunk.ownedFrameCount !== undefined;

const hasValidAuxiliaryContext = (manifest: PublishedManifest, chunk: PublishedChunk, nativePrefixOffset: number | undefined, maxTrailingFrames: number): boolean => {
  if (nativePrefixOffset === undefined) {
    // A RaceRoom auxiliary part keeps a copy of the frame that opens the next lap.
    const keepsBoundaryFrame = manifest.version === 3 && manifest.gameId === "raceroom" && chunk.trailingContextFrameCount === 1;
    return chunk.parserBootstrapHash === undefined && (chunk.trailingContextFrameCount === undefined || keepsBoundaryFrame);
  }
  return (chunk.parserBootstrapHash === undefined || isSha256(chunk.parserBootstrapHash)) &&
    (chunk.trailingContextFrameCount ?? 0) <= maxTrailingFrames;
};

const isLapGuid = (value: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const hasProvenance = (chunk: PublishedChunk): boolean =>
  (Object.keys(LapProvenanceFields) as (keyof typeof LapProvenanceFields)[]).some((field) => chunk[field] !== undefined);

const hasValidProvenance = (chunk: PublishedChunk): boolean =>
  !hasProvenance(chunk) || (
    (chunk.lapGuid === undefined || isLapGuid(chunk.lapGuid)) &&
    chunk.originalActivityId?.trim() !== "" && chunk.originalSourceRevision?.trim() !== "" &&
    chunk.sourceCoverageStart !== undefined && chunk.sourceCoverageEnd !== undefined &&
    chunk.sourceCoverageEnd > chunk.sourceCoverageStart && chunk.sourceCoverageComplete !== undefined && !!chunk.sourceRevision
  );

const verifyMemberOwner = ({ manifest, seenLapIds }: Verification, chunk: PublishedChunk, path: string, nativePrefixOffset: number | undefined): void => {
  const maxTrailingFrames = nativePrefixOffset === undefined ? 1 : MAX_CANDIDATE_SUFFIX_FRAMES;
  if (chunk.kind === "lap") {
    if (!hasNewLapIdentity(chunk, seenLapIds) || !hasValidLapContext(chunk, manifest.gameId, maxTrailingFrames) || !hasValidProvenance(chunk)) {
      throw new SplitFailure("VERIFY", `invalid or duplicate lap chunk: ${path}`);
    }
    seenLapIds.add(chunk.lapId!);
  } else if (hasLapFields(chunk) || hasProvenance(chunk) || !hasValidAuxiliaryContext(manifest, chunk, nativePrefixOffset, maxTrailingFrames)) {
    throw new SplitFailure("VERIFY", `auxiliary chunk has lap metadata: ${path}`);
  }
};

const verifyMemberMetadata = (state: Verification, chunk: PublishedChunk, path: string, nativePrefixOffset: number | undefined): void => {
  if ((state.manifest.version === 3 && basename(path) !== path) || !hasValidRange(chunk)) {
    throw new SplitFailure("VERIFY", `invalid chunk range: ${path}`);
  }
  verifyMemberOwner(state, chunk, path, nativePrefixOffset);
  if (chunk.firstOrdinal !== state.expectedOrdinal) throw new SplitFailure("VERIFY", `ordinal gap or overlap at ${state.expectedOrdinal}`);
};

/** Check the parser state stored ahead of the member's records and return where it ends. */
const verifyParserBootstrap = async (member: VerifiedMember, gameId: GameId): Promise<number | undefined> => {
  const { chunk, nativePrefixOffset } = member;
  if (chunk.parserBootstrapHash === undefined) return undefined;
  if (member.next.done || member.next.value.kind !== "parser-bootstrap" ||
      member.next.value.gameId !== gameId ||
      (nativePrefixOffset !== undefined && member.next.value.formatVersion !== PARSER_BOOTSTRAP_VERSION) ||
      createHash("sha256").update(member.next.value.payload).digest("hex") !== chunk.parserBootstrapHash) {
    throw new SplitFailure("VERIFY", `parser bootstrap mismatch: ${member.path}`);
  }
  const endOffset = member.next.value.endOffset;
  member.next = await member.iterator.next();
  return endOffset;
};

/** Rotation copies the native frames immediately preceding the new source range. */
const verifyParserContext = async (
  member: VerifiedMember, recentSourceFrames: readonly SessionCaptureRecord[], bootstrapEndOffset: number,
): Promise<void> => {
  if (member.next.done || member.next.value.kind !== "segment-context") {
    if (bootstrapEndOffset !== member.nativePrefixOffset) throw new SplitFailure("VERIFY", `invalid parser bootstrap boundary: ${member.path}`);
    return;
  }
  const contextFrames: SessionCaptureRecord[] = [];
  member.next = await member.iterator.next();
  while (!member.next.done && member.next.value.kind === "frame") {
    if (contextFrames.length === recentSourceFrames.length) {
      throw new SplitFailure("VERIFY", `parser context exceeds source history: ${member.path}`);
    }
    contextFrames.push(member.next.value);
    member.next = await member.iterator.next();
  }
  verifyContextFrames(member, contextFrames, recentSourceFrames);
  member.next = await member.iterator.next();
};

const verifyContextFrames = (
  { next, nativePrefixOffset, path }: VerifiedMember, contextFrames: readonly SessionCaptureRecord[], recentSourceFrames: readonly SessionCaptureRecord[],
): void => {
  if (contextFrames.length === 0 || next.done || next.value.kind !== "segment-context-end" ||
      next.value.endOffset !== nativePrefixOffset) {
    throw new SplitFailure("VERIFY", `invalid parser context boundary: ${path}`);
  }
  const expectedContext = recentSourceFrames.slice(-contextFrames.length);
  if (!contextFrames.every((record, index) => matchesNativeRecord(record, expectedContext[index]!))) {
    throw new SplitFailure("VERIFY", `parser context does not match source: ${path}`);
  }
};

const rememberSourceFrame = (state: Verification, frame: SessionCaptureRecord): void => {
  if (!state.verifiesTrailingContext) return;
  state.recentSourceFrames.push(frame);
  if (state.recentSourceFrames.length > PARSER_ANCHOR_INTERVAL) state.recentSourceFrames.shift();
};

/** Compare every source record in the member's byte range with the member's own records. */
const verifySourceRange = async (state: Verification, member: VerifiedMember): Promise<void> => {
  const { chunk } = member;
  while (true) {
    const original = await state.source.read();
    if (!original) return;
    if (original.offset >= chunk.sourceByteEnd) {
      state.source.returned.unshift(original);
      return;
    }
    if (original.offset < chunk.sourceByteStart || member.next.done ||
        !matchesNativeRecord(member.next.value, original)) {
      throw new SplitFailure("VERIFY", `record or timestamp mismatch at ordinal ${state.expectedOrdinal}`);
    }
    if (original.kind === "frame") {
      member.frames++;
      member.firstFrameOffset ??= member.next.value.offset;
      rememberSourceFrame(state, original);
    }
    member.records++;
    state.expectedOrdinal++;
    member.next = await member.iterator.next();
  }
};

const verifyMemberCounts = ({ chunk, path, records, frames, firstFrameOffset }: VerifiedMember, expectedOrdinal: number): void => {
  if (records !== chunk.recordCount || expectedOrdinal !== chunk.sourceEnd) {
    throw new SplitFailure("VERIFY", `record count mismatch: ${path}`);
  }
  if (chunk.kind === "lap" && (frames !== chunk.ownedFrameCount || firstFrameOffset !== chunk.ownedFrameByteOffset)) {
    throw new SplitFailure("VERIFY", `owned frame window mismatch: ${path}`);
  }
};

const matchesTrailingFrame = (next: VerifiedMember["next"], original: SessionCaptureRecord, sourceByteEnd: number): boolean =>
  original.kind === "frame" && original.offset >= sourceByteEnd &&
  !next.done && next.value.kind === "frame" && matchesNativeRecord(next.value, original);

/** Compare copied completion frames with the source, then return those source records to their owner. */
const verifyTrailingContext = async (source: SourceRecordReader, member: VerifiedMember): Promise<void> => {
  const { chunk } = member;
  const deferredSourceRecords: SessionCaptureRecord[] = [];
  for (let index = 0; index < (chunk.trailingContextFrameCount ?? 0); index++) {
    let original = await source.read();
    while (original && isHeldBack(original)) {
      deferredSourceRecords.push(original);
      original = await source.read();
    }
    if (!original || !matchesTrailingFrame(member.next, original, chunk.sourceByteEnd)) {
      throw new SplitFailure("VERIFY", `trailing context mismatch: ${member.path}`);
    }
    deferredSourceRecords.push(original);
    member.next = await member.iterator.next();
  }
  source.returned.unshift(...deferredSourceRecords);
};

const verifyMember = async (state: Verification, member: VerifiedMember): Promise<void> => {
  const bootstrapEndOffset = await verifyParserBootstrap(member, state.manifest.gameId);
  if (member.nativePrefixOffset !== undefined && bootstrapEndOffset !== undefined) {
    await verifyParserContext(member, state.recentSourceFrames, bootstrapEndOffset);
  }
  await verifySourceRange(state, member);
  verifyMemberCounts(member, state.expectedOrdinal);
  await verifyTrailingContext(state.source, member);
  if (!member.next.done) throw new SplitFailure("VERIFY", `unexpected output record: ${member.path}`);
};

const verifyMembers = async (state: Verification, outputDirectory: string): Promise<void> => {
  const { manifest, verifiesTrailingContext } = state;
  const archive = manifest.version === 4 ? await openCaptureArchive(join(outputDirectory, manifest.archiveFile), manifest) : null;
  for (const chunk of [...manifest.chunks].sort((a, b) => a.firstOrdinal - b.firstOrdinal)) {
    const path = "entryName" in chunk ? chunk.entryName : chunk.path;
    const nativePrefixOffset = verifiesTrailingContext && "sourceRecordByteOffset" in chunk ? chunk.sourceRecordByteOffset : undefined;
    verifyMemberMetadata(state, chunk, path, nativePrefixOffset);
    const outputPath = join(outputDirectory, path);
    const outputStream = Readable.from(archive ? archive.readEntry(path) : readStoredFile(outputPath));
    const iterator = iterateSessionCaptureRecordsAsync(outputStream, { strict: true })[Symbol.asyncIterator]();
    try {
      await verifyMember(state, {
        chunk, path, nativePrefixOffset, iterator, next: await iterator.next(),
        records: 0, frames: 0, firstFrameOffset: undefined,
      });
    } finally {
      await iterator.return(0);
    }
    if (manifest.version === 3 && !await storedFileHasDecodedLength(outputPath, chunk.byteLength)) {
      throw new SplitFailure("VERIFY", `byte length mismatch: ${path}`);
    }
  }
};

const verifySourceExhausted = ({ manifest, source: { lookahead, returned }, expectedOrdinal }: Verification, consumedBytes: number): void => {
  if (expectedOrdinal !== manifest.sourceRecordCount || returned.length !== 0 || !lookahead.done) {
    throw new SplitFailure("VERIFY", "source record count mismatch");
  }
  if (lookahead.value !== consumedBytes) throw new SplitFailure("VERIFY", "source bytes were not completely consumed");
};

const verifySource = async (
  sourcePath: string, outputDirectory: string, manifest: PublishedManifest, onProgress: VerifyProgress | undefined, signal: AbortSignal,
): Promise<void> => {
  const sourceInfo = await stat(sourcePath);
  // The split records the stored size, and the source may be compressed after that.
  if (sourceInfo.size !== manifest.sourceByteLength && !await storedFileHasDecodedLength(sourcePath, manifest.sourceByteLength)) throw new SplitFailure("VERIFY", "source byte length mismatch");
  const encoding = await readSourceEncoding(sourcePath, "VERIFY", "source is too short");
  const consumed = { bytes: 0 };
  const iterator = iterateSessionCaptureRecordsAsync(source(sourcePath, encoding, signal, consumed), { strict: true })[Symbol.asyncIterator]();
  try {
    const state: Verification = {
      manifest,
      source: new SourceRecordReader(iterator, await iterator.next(), signal, onProgress),
      seenLapIds: new Set<string>(),
      verifiesTrailingContext: manifest.version === 3 && manifest.sourceCoordinates === "native-wire-v1" &&
        TRAILING_CONTEXT_GAME_IDS.has(manifest.gameId),
      recentSourceFrames: [],
      expectedOrdinal: 0,
    };
    await verifyMembers(state, outputDirectory);
    verifySourceExhausted(state, consumed.bytes);
  } finally {
    await iterator.return(0);
  }
};

export const verifyManifest = (
  sourcePath: string,
  outputDirectory: string,
  input: unknown,
  expected?: { sourceRevision?: string; gameId?: GameId },
  onProgress?: (records: number, frames: number, bytes: number) => void,
): Effect.Effect<PublishedManifest, SplitFailure> => Schema.decodeUnknownEffect(PublishedManifestSchema)(input).pipe(
  Effect.mapError((error) => new SplitFailure("VERIFY", "invalid manifest", { cause: error })),
  Effect.flatMap((manifest) => Effect.tryPromise({
    try: async (signal) => {
      if (expected?.sourceRevision !== undefined && manifest.sourceRevision !== expected.sourceRevision) {
        throw new SplitFailure("VERIFY", "source revision mismatch");
      }
      if (expected?.gameId !== undefined && manifest.gameId !== expected.gameId) {
        throw new SplitFailure("VERIFY", "game id mismatch");
      }
      await verifySource(sourcePath, outputDirectory, manifest, onProgress, signal);
      return manifest;
    },
    catch: (e) => e instanceof SplitFailure ? e : new SplitFailure("VERIFY", e instanceof Error ? e.message : String(e), { cause: e }),
  })),
);

export const splitCapturePromise = (options: SplitOptions): Promise<PublishedManifest> => Effect.runPromise(splitCapture(options));
export * from "./split-failure";
export { prepareSplitWindows, type DetectedLapWindow } from "./prepare";
export * from "./contract";
export * from "./archive";
export * from "./streaming";
export * from "./streaming-state";
export * from "./streaming-host";
export * from "./protocol";
export * from "./live-worker";
