import { createHash, randomUUID } from "node:crypto";
import { open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import { ManifestSchema, type Chunk, type Manifest } from "@raceiq/capture-splitting";
import type { GameId } from "@raceiq/shared/games/ids";
import { CompactCaptureEncoder } from "@raceiq/capture-formats/session/compact-writer";
import { encodeFrameLength, encodeParserBootstrapFrame, encodeSparseCaptureFormatFrame, META_FRAME_BYTES, PARSER_BOOTSTRAP_VERSION, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { RunningChecksum } from "@raceiq/shared/platform/runtime/checksum";
import type { CaptureFrameRecord } from "./capture-lap-detection";
import type { RecordedLap, RecordPlacement } from "./recorded-lap-cursor";
import { iterateSessionCaptureRecordsFromSource } from "./source-loader";

/** A lap as the new files hold it. */
interface BundledLap {
  lapId: number;
  chunkId: string;
  /** Position in the frames of the recording, which no longer depends on how a file encodes them. */
  startOffset: number;
  frameCount: number;
  firstFrame: number;
}

export interface CaptureBundle {
  manifest: Manifest;
  laps: readonly BundledLap[];
  storedBytes: number;
}

/** Every lap file starts like the files of a live recording, so its decoded bytes work in exports. */
const FILE_HEADER_BYTES = META_FRAME_BYTES + encodeSparseCaptureFormatFrame().length;

interface WrittenFile {
  name: string;
  recordsChecksum: bigint;
}

/** Size of the record in the coordinates that manifests and laps use. */
function recordedLength(record: SessionCaptureRecord): number {
  return record.kind === "frame"
    ? encodeFrameLength(record.frame.length, record.frameTimeMs).length + record.frame.length
    : record.endOffset - record.offset;
}

function recordBytes(record: SessionCaptureRecord): Uint8Array {
  if (record.kind === "frame") return record.frame;
  if ("payload" in record) return record.payload;
  return "bytes" in record ? record.bytes : new Uint8Array();
}

function addRecord(sum: RunningChecksum, record: SessionCaptureRecord): void {
  const time = record.kind === "frame" ? record.frameTimeMs : undefined;
  sum.update(`${record.kind}:${record.offset}:${record.endOffset}:${time}:`).update(recordBytes(record));
}

/** One file of the bundle while it is written. */
class BundleFile {
  readonly id: string;
  readonly lap: RecordedLap | null;
  storedBytes = 0;
  /** Frames of the lap itself, without the ones after it. */
  ownedFrames = 0;
  private readonly file: FileHandle;
  private readonly encoder = new CompactCaptureEncoder();
  private readonly checksum = new RunningChecksum();
  private readonly firstOrdinal: number;
  private readonly sourceByteStart: number;
  private localOffset = FILE_HEADER_BYTES;
  private sourceRecordByteOffset = FILE_HEADER_BYTES;
  private ownedFrameByteOffset: number | undefined;
  private records = 0;
  private sourceBytes = 0;
  private trailingFrames = 0;
  private closed = false;
  private bootstrapHash: string | undefined;
  private firstTimestamp: number | undefined;
  private lastTimestamp: number | undefined;

  private constructor(id: string, file: FileHandle, lap: RecordedLap | null, firstOrdinal: number, sourceByteStart: number) {
    this.id = id;
    this.file = file;
    this.lap = lap;
    this.firstOrdinal = firstOrdinal;
    this.sourceByteStart = sourceByteStart;
  }

  static async create(directory: string, lap: RecordedLap | null, firstOrdinal: number, sourceByteStart: number): Promise<BundleFile> {
    const id = randomUUID();
    return new BundleFile(id, await open(join(directory, `${id}.bin`), "wx"), lap, firstOrdinal, sourceByteStart);
  }

  get name(): string { return `${this.id}.bin`; }

  async writeParserState(gameId: GameId, payload: Uint8Array): Promise<void> {
    const length = encodeParserBootstrapFrame(gameId, payload).length;
    this.bootstrapHash = createHash("sha256").update(payload).digest("hex");
    await this.write({ kind: "parser-bootstrap", gameId, formatVersion: PARSER_BOOTSTRAP_VERSION, payload: Buffer.from(payload), offset: 0, endOffset: 0 }, length);
    this.sourceRecordByteOffset = this.localOffset;
  }

  async writeRecord(record: SessionCaptureRecord, startsLap: boolean): Promise<void> {
    if (startsLap) this.ownedFrameByteOffset = this.localOffset;
    if (record.kind === "frame") {
      this.ownedFrames++;
      this.firstTimestamp ??= record.frameTimeMs;
      this.lastTimestamp = record.frameTimeMs ?? this.lastTimestamp;
    }
    const length = recordedLength(record);
    this.records++;
    this.sourceBytes += length;
    await this.write(record, length);
  }

  async writeTrailingFrame(record: CaptureFrameRecord): Promise<void> {
    this.trailingFrames++;
    await this.write(record, recordedLength(record));
  }

  async finish(): Promise<WrittenFile> {
    await this.writeBytes(this.encoder.finish({ sourceByteLength: this.localOffset }));
    await this.file.sync();
    await this.close();
    return { name: this.name, recordsChecksum: this.checksum.digest() };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.file.close();
  }

  describe(): Chunk {
    const { lap } = this;
    return {
      id: this.id,
      kind: lap ? "lap" : "auxiliary",
      ...(lap ? { lapId: String(lap.lapId), lapNumber: lap.lapNumber } : {}),
      path: this.name,
      byteLength: this.localOffset,
      firstOrdinal: this.firstOrdinal,
      recordCount: this.records,
      sourceStart: this.firstOrdinal,
      sourceEnd: this.firstOrdinal + this.records,
      sourceByteStart: this.sourceByteStart,
      sourceByteEnd: this.sourceByteStart + this.sourceBytes,
      sourceRecordByteOffset: this.sourceRecordByteOffset,
      ...(this.firstTimestamp === undefined ? {} : { firstTimestamp: this.firstTimestamp }),
      ...(this.lastTimestamp === undefined ? {} : { lastTimestamp: this.lastTimestamp }),
      ...(lap ? { ownedFrameByteOffset: this.ownedFrameByteOffset, ownedFrameCount: this.ownedFrames, trailingContextFrameCount: this.trailingFrames } : {}),
      ...(this.bootstrapHash ? { parserBootstrapHash: this.bootstrapHash } : {}),
    };
  }

  private async write(record: SessionCaptureRecord, length: number): Promise<void> {
    const local = { ...record, offset: this.localOffset, endOffset: this.localOffset + length };
    if (local.kind === "frame") delete local.prefixOffset;
    this.localOffset += length;
    addRecord(this.checksum, local);
    const chunk = this.encoder.append(local);
    if (chunk) await this.writeBytes(chunk);
  }

  private async writeBytes(bytes: Buffer): Promise<void> {
    await this.file.appendFile(bytes);
    this.storedBytes += bytes.length;
  }
}

/** Writes a recording as one compact file per lap, plus files for what lies between laps. */
export class CaptureBundleWriter {
  private readonly directory: string;
  private readonly gameId: GameId;
  private readonly chunks: Chunk[] = [];
  private readonly files: WrittenFile[] = [];
  private readonly laps: { file: BundleFile; lap: RecordedLap; startOffset: number; firstFrame: number }[] = [];
  private current: BundleFile | null = null;
  /** The lap that just ended. Its file still takes the next frame, which can hold the finish time. */
  private ended: BundleFile | null = null;
  private sourceBytes = META_FRAME_BYTES;
  private records = 0;
  private frames = 0;
  private inContext = false;
  private storedBytes = 0;
  private readonly checksum = new RunningChecksum();

  constructor(directory: string, gameId: GameId) {
    this.directory = directory;
    this.gameId = gameId;
  }

  /** `checkpoint` gives the parser state before this record. */
  async append(record: SessionCaptureRecord, { lap, startsLap }: RecordPlacement, checkpoint: () => Uint8Array | null): Promise<void> {
    this.leaveLap(lap);
    if (record.kind === "frame") await this.closeEnded([record]);
    else if (record.kind === "segment-boundary" || record.kind === "parser-bootstrap") await this.closeEnded([]);
    if (startsLap) await this.closeCurrent();
    const file = this.current ??= await this.createFile(lap, checkpoint);
    if (startsLap) this.laps.push({ file, lap: lap!, startOffset: this.sourceBytes, firstFrame: this.frames });
    await file.writeRecord(record, startsLap);
    const endOffset = this.sourceBytes + recordedLength(record);
    addRecord(this.checksum, { ...record, offset: this.sourceBytes, endOffset });
    this.sourceBytes = endOffset;
    this.records++;
    if (record.kind === "segment-context") this.inContext = true;
    else if (record.kind === "segment-context-end" || record.kind === "segment-boundary" || record.kind === "parser-bootstrap") this.inContext = false;
    else if (record.kind === "frame" && !this.inContext) this.frames++;
  }

  /** `tail` holds what the recording kept after its last lap without counting it as recorded. */
  async finish(sourceRevision: string, tail: readonly CaptureFrameRecord[]): Promise<CaptureBundle> {
    this.leaveLap(null);
    await this.closeEnded(tail);
    await this.closeCurrent();
    const manifest = Schema.decodeSync(ManifestSchema)({
      version: 3, gameId: this.gameId, sourceRevision,
      sourceByteLength: this.sourceBytes, sourceRecordCount: this.records,
      sourceCoordinates: "native-wire-v1", chunks: this.chunks,
    });
    const laps = this.laps.map(({ file, lap, startOffset, firstFrame }) => (
      { lapId: lap.lapId, chunkId: file.id, startOffset, frameCount: file.ownedFrames, firstFrame }
    ));
    return { manifest, laps, storedBytes: this.storedBytes };
  }

  /** Reads every file back and compares it with what the recording held. */
  async verify(admission: () => Promise<boolean>): Promise<void> {
    for (const { name, recordsChecksum } of this.files) {
      const source = { rawFile: join(this.directory, name), source: null, gameId: this.gameId, carId: "", trackId: "", captureFormatVersion: 1 };
      const sum = new RunningChecksum();
      for await (const record of iterateSessionCaptureRecordsFromSource(source, { strict: true, countScannedFrames: false, admission })) addRecord(sum, record);
      if (sum.digest() !== recordsChecksum) throw new Error(`New capture file ${name} does not match its recording`);
    }
  }

  /** Reads the whole recording through its saved manifest, as the app will, and looks up where each lap starts. */
  async verifyManifest(manifestPath: string, laps: readonly BundledLap[], admission: () => Promise<boolean>): Promise<void> {
    const source = { rawFile: manifestPath, source: null, gameId: this.gameId, carId: "", trackId: "", captureFormatVersion: 1 };
    const starts = new Set(laps.map(({ startOffset }) => startOffset));
    const sum = new RunningChecksum();
    for await (const record of iterateSessionCaptureRecordsFromSource(source, { countScannedFrames: false, admission })) {
      addRecord(sum, record);
      starts.delete(record.offset);
    }
    if (sum.digest() !== this.checksum.digest() || starts.size > 0) throw new Error("New capture manifest does not match its recording");
  }

  /** Releases the files of a bundle that is given up. */
  async abandon(): Promise<void> {
    const { current, ended } = this;
    this.current = null;
    this.ended = null;
    await current?.close();
    await ended?.close();
  }

  private leaveLap(lap: RecordedLap | null): void {
    if (!this.current?.lap || this.current.lap === lap) return;
    this.ended = this.current;
    this.current = null;
  }

  private async createFile(lap: RecordedLap | null, checkpoint: () => Uint8Array | null): Promise<BundleFile> {
    const file = await BundleFile.create(this.directory, lap, this.records, this.sourceBytes);
    this.current = file;
    const state = this.records > 0 ? checkpoint() : null;
    if (state) await file.writeParserState(this.gameId, state);
    return file;
  }

  private async closeEnded(trailing: readonly CaptureFrameRecord[]): Promise<void> {
    const { ended } = this;
    if (!ended) return;
    for (const frame of trailing) await ended.writeTrailingFrame(frame);
    await this.publish(ended);
    this.ended = null;
  }

  private async closeCurrent(): Promise<void> {
    if (!this.current) return;
    await this.publish(this.current);
    this.current = null;
  }

  private async publish(file: BundleFile): Promise<void> {
    this.files.push(await file.finish());
    this.chunks.push(file.describe());
    this.storedBytes += file.storedBytes;
  }
}
