import { createHash } from "node:crypto";
import { once } from "node:events";
import { open, rm } from "node:fs/promises";
import { finished } from "node:stream/promises";
import { constants as zlibConstants, createZstdCompress, zstdDecompressSync, type ZstdCompress } from "node:zlib";
import { z } from "zod";
import { LMU_MAX_VEHICLES } from "@raceiq/capture-formats/lmu/layout";
import type { LmuCompetitor, LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import {
  createLmuContextDecoder, createLmuContextJsonEncoder, decodeLmuContext, encodeLmuCompetitor, encodeLmuContext, sessionLmuSupplemental,
  type LmuCompetitorWire, type LmuLiveContextWire,
} from "@raceiq/shared/telemetry/lmu-context";
import { captureSequenceSchema, LMU_OPPONENT_INDEX_MAX_ARTIFACT_BYTES, type LmuOpponentLapArtifact } from "./lmu-opponent-index-schema";
import type { LmuOpponentFrame } from "./lmu-opponent-laps";

const MAGIC = Buffer.from("RQOPLAP\0", "latin1");
const VERSION = 1;
const OPPONENT_KIND = 1;
const PLAYER_KIND = 2;
const SEGMENT_TAG = 1;
const END_TAG = 2;
const MAX_JSON_BYTES = 64 * 1024;
/** Consecutive records are near-identical, so even a fast level shrinks a segment several hundredfold. */
const ZSTD_LEVEL = 3;
const COMPRESS_BATCH_BYTES = 64 * 1024;

interface LmuLapBinLimits {
  maxSegmentFrames: number;
  maxSegmentBytes: number;
}

/** About 34 s of LMU frames per segment, and a bound on what decoding holds at once. */
const DEFAULT_LIMITS: LmuLapBinLimits = { maxSegmentFrames: 1024, maxSegmentBytes: 64 * 1024 * 1024 };

type LmuLapBinErrorReason = "corrupt" | "too-large";

export class LmuLapBinError extends Error {
  readonly reason: LmuLapBinErrorReason;
  constructor(reason: LmuLapBinErrorReason, message: string) {
    super(message);
    this.name = "LmuLapBinError";
    this.reason = reason;
  }
}

const corrupt = (message: string) => new LmuLapBinError("corrupt", message);

const count = z.number().int().safe().positive();
const identifier = z.number().int().safe().nonnegative();
const opponentHeaderSchema = z.object({
  sourceRevision: z.string().min(1).max(512),
  opponentLapId: z.string().regex(/^[0-9a-f]{64}$/),
  sessionKey: z.string().min(1).max(2048),
  vehicleId: identifier,
  incarnation: identifier,
  lapNumber: z.number().finite().nullable(),
  startSequence: captureSequenceSchema,
}).strict();
const opponentFooterSchema = z.object({
  endSequence: captureSequenceSchema.nullable(),
  coverage: z.enum(["complete", "partial"]),
  validity: z.enum(["valid", "invalid", "unknown"]),
  frameCount: count,
  segmentCount: count,
}).strict();
const playerHeaderSchema = z.object({ sourceRevision: z.string().min(1).max(512), playerLapId: count }).strict();
const playerFooterSchema = z.object({ frameCount: count, segmentCount: count }).strict();

type LmuOpponentLapHeader = z.infer<typeof opponentHeaderSchema>;
type LmuOpponentLapFooter = z.infer<typeof opponentFooterSchema>;
type LmuPlayerLapHeader = z.infer<typeof playerHeaderSchema>;
type LmuPlayerLapFooter = z.infer<typeof playerFooterSchema>;
type CarIdentity = Pick<LmuCompetitor, "vehicleId" | "incarnation">;

/** The player's scoring entry of one source frame; both key fields come from the acquisition key. */
export interface LmuPlayerScoringRow {
  sessionKey: string;
  captureSequence: string;
  competitor: LmuCompetitor;
}

const isCar = (competitor: LmuCompetitor, car: CarIdentity) =>
  competitor.vehicleId === car.vehicleId && competitor.incarnation === car.incarnation;
const isContextPlayer = (competitor: LmuCompetitor, context: LmuLiveContext) =>
  competitor.isPlayer && competitor.vehicleId === context.playerVehicleId;
const identityOnly = (competitor: LmuCompetitor): LmuCompetitor => ({ ...competitor, channels: {} });

/** What an opponent lap keeps of its frame's context: session readings, the opponent, and the player's identity. */
export function projectLmuOpponentContext(context: LmuLiveContext, opponent: CarIdentity): LmuLiveContext {
  const { competitors, ...shared } = context;
  return {
    ...shared,
    supplemental: sessionLmuSupplemental(context.supplemental),
    ...(competitors ? {
      competitors: competitors.flatMap((entry) => {
        if (isCar(entry, opponent)) return [entry];
        return isContextPlayer(entry, context) ? [identityOnly(entry)] : [];
      }),
    } : {}),
  };
}

function encodeCompetitor(competitor: LmuCompetitor, frame: LmuOpponentFrame): LmuCompetitorWire {
  // Competitors from the decoded context were validated on decode; re-checking them dominates the build.
  if (frame.lmuContext?.competitors === frame.competitors) return encodeLmuCompetitor(competitor);
  const wire = encodeLmuContext({
    schemaVersion: 1,
    key: {
      sessionKey: frame.sessionKey, captureSequence: frame.captureSequence,
      frameTime: frame.lmuContext?.key.frameTime ?? { domain: "wall-clock", milliseconds: frame.frameTime },
    },
    playerVehicleId: competitor.isPlayer ? competitor.vehicleId : null,
    status: frame.lmuContext?.status ?? "active",
    supplemental: [],
    competitors: [competitor],
  });
  const encoded = wire.competitors?.[0];
  if (!encoded) throw new TypeError("LMU competitor codec omitted competitor");
  return encoded;
}

/** Context JSON of one frame with room for one more car, so a full grid does not encode the context per car. */
interface SharedContextJson {
  beforeCars: string;
  player: string | null;
}

/** One source frame as every opponent lap that contains it encodes it. */
class EncodableFrame {
  readonly frame: LmuOpponentFrame;
  readonly frameIndex: number;
  /** JSON fields every opponent's record of this frame starts with. */
  readonly head: string;
  /** Array that consecutive frames share by identity, or null when there is nothing worth referencing. */
  readonly sharedSupplemental: LmuLiveContext["supplemental"] | null;
  private readonly contextJson: ReturnType<typeof createLmuContextJsonEncoder>;
  private readonly playerIndex: number;
  private complete: SharedContextJson | null = null;
  private withoutSupplemental: SharedContextJson | null = null;

  constructor(frame: LmuOpponentFrame, frameIndex: number, contextJson: ReturnType<typeof createLmuContextJsonEncoder>) {
    this.frame = frame;
    this.frameIndex = frameIndex;
    this.contextJson = contextJson;
    this.head = `"frameIndex":${frameIndex},"sessionKey":${JSON.stringify(frame.sessionKey)},` +
      `"captureSequence":${JSON.stringify(frame.captureSequence)},"frameTime":${JSON.stringify(frame.frameTime)}`;
    const context = frame.lmuContext;
    const supplemental = context && sessionLmuSupplemental(context.supplemental);
    this.sharedSupplemental = supplemental?.length && Object.isFrozen(supplemental) ? supplemental : null;
    this.playerIndex = context?.competitors?.findIndex((entry) => isContextPlayer(entry, context)) ?? -1;
  }

  /** JSON of `projectLmuOpponentContext`, with the opponent's channels left to its entries. */
  context(opponent: CarIdentity, omitSupplemental: boolean): string | null {
    const context = this.frame.lmuContext;
    if (!context) return null;
    const { beforeCars, player } = this.sharedJson(context, omitSupplemental);
    if (!context.competitors) return beforeCars;
    const index = context.competitors.findIndex((entry) => isCar(entry, opponent));
    const car = index < 0 ? null : JSON.stringify(identityOnly(context.competitors[index]!));
    const cars = index < this.playerIndex ? [car, player] : [player, car];
    return `${beforeCars}${cars.filter((entry) => entry !== null).join(",")}]}`;
  }

  private sharedJson(context: LmuLiveContext, omitSupplemental: boolean): SharedContextJson {
    const cached = omitSupplemental ? this.withoutSupplemental : this.complete;
    if (cached) return cached;
    const player = context.competitors?.[this.playerIndex];
    const { competitors, ...shared } = context;
    const json = this.contextJson({
      ...shared,
      supplemental: sessionLmuSupplemental(context.supplemental),
      ...(competitors ? { competitors: player ? [identityOnly(player)] : [] } : {}),
    }, { omitSupplemental });
    const playerJson = player ? JSON.stringify(identityOnly(player)) : null;
    const encoded = {
      beforeCars: competitors ? json.slice(0, json.length - (playerJson?.length ?? 0) - "]}".length) : json,
      player: playerJson,
    };
    if (omitSupplemental) this.withoutSupplemental = encoded;
    else this.complete = encoded;
    return encoded;
  }
}

export type LmuEncodableFrame = EncodableFrame;

export function createLmuOpponentFrameEncoder(): (frame: LmuOpponentFrame, frameIndex: number) => LmuEncodableFrame {
  const contextJson = createLmuContextJsonEncoder();
  return (frame, frameIndex) => new EncodableFrame(frame, frameIndex, contextJson);
}

interface OpenSegment {
  /** Records compress as they arrive, so an open lap holds compressor state rather than a whole payload. */
  compressor: ZstdCompress;
  compressed: Buffer[];
  batch: Buffer[];
  batchBytes: number;
  payloadLength: number;
  frameCount: number;
}

function openSegment(): OpenSegment {
  const compressor = createZstdCompress({ params: { [zlibConstants.ZSTD_c_compressionLevel]: ZSTD_LEVEL } });
  const compressed: Buffer[] = [];
  compressor.on("data", (chunk: Buffer) => compressed.push(chunk));
  // Compressor failures surface through `drain` waits and `finished`.
  compressor.on("error", () => undefined);
  return { compressor, compressed, batch: [], batchBytes: 0, payloadLength: 0, frameCount: 0 };
}

async function compressBatch(segment: OpenSegment): Promise<void> {
  if (!segment.batchBytes) return;
  const bytes = Buffer.concat(segment.batch, segment.batchBytes);
  segment.batch = [];
  segment.batchBytes = 0;
  if (!segment.compressor.write(bytes)) await once(segment.compressor, "drain");
}

function uint32(...values: number[]): Buffer {
  const bytes = Buffer.allocUnsafe(values.length * 4);
  values.forEach((value, index) => bytes.writeUInt32LE(value, index * 4));
  return bytes;
}

function lengthPrefixed(json: string): Buffer {
  const length = Buffer.byteLength(json, "utf8");
  const bytes = Buffer.allocUnsafe(4 + length);
  bytes.writeUInt32LE(length, 0);
  bytes.write(json, 4, "utf8");
  return bytes;
}

function boundedJson(value: unknown): Buffer {
  const bytes = lengthPrefixed(JSON.stringify(value));
  if (bytes.length - 4 > MAX_JSON_BYTES) throw new LmuLapBinError("too-large", "Lap file header exceeds its size limit");
  return bytes;
}

export async function writeAll(handle: Awaited<ReturnType<typeof open>>, bytes: Buffer): Promise<void> {
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, null);
    if (bytesWritten <= 0) throw new Error("Opponent index write made no progress");
    offset += bytesWritten;
  }
}

/** Container shared by both kinds. The file is open only while a finished segment is appended. */
class LapBinFile {
  private readonly path: string;
  private readonly file: string;
  private readonly limits: LmuLapBinLimits;
  /** Bytes before the first segment; null once written. */
  private prefix: Buffer | null;
  private segment: OpenSegment | null = null;
  private readonly hash = createHash("sha256");
  private byteLength = 0;
  private frameCount = 0;
  private segmentCount = 0;

  constructor(path: string, file: string, kind: number, header: unknown, limits: LmuLapBinLimits) {
    this.path = path;
    this.file = file;
    this.limits = limits;
    const versions = Buffer.allocUnsafe(4);
    versions.writeUInt16LE(VERSION, 0);
    versions.writeUInt16LE(kind, 2);
    this.prefix = Buffer.concat([MAGIC, versions, boundedJson(header)]);
  }

  /** `encode` gets the ordinal of the segment the record goes into, and runs again if the record moves to the next one. */
  async add(encode: (segment: number) => string): Promise<void> {
    if (this.segment && this.segment.frameCount >= this.limits.maxSegmentFrames) await this.append(await this.closeSegment(this.segment));
    let record = lengthPrefixed(encode(this.segmentCount));
    if (this.segment && this.segment.payloadLength + record.length > this.limits.maxSegmentBytes) {
      await this.append(await this.closeSegment(this.segment));
      record = lengthPrefixed(encode(this.segmentCount));
    }
    if (record.length > this.limits.maxSegmentBytes) throw new LmuLapBinError("too-large", "Opponent lap record exceeds the segment limit");
    const segment = this.segment ??= openSegment();
    segment.batch.push(record);
    segment.batchBytes += record.length;
    segment.payloadLength += record.length;
    segment.frameCount++;
    this.frameCount++;
    if (segment.batchBytes >= COMPRESS_BATCH_BYTES) await compressBatch(segment);
  }

  async finish(footer: object): Promise<LmuOpponentLapArtifact> {
    const last = this.segment ? await this.closeSegment(this.segment) : [];
    const { frameCount, segmentCount } = this;
    await this.append([...last, uint32(END_TAG), boundedJson({ ...footer, frameCount, segmentCount })], true);
    return { file: this.file, byteLength: this.byteLength, sha256: this.hash.digest("hex"), frameCount, segmentCount };
  }

  abort(): void {
    this.segment?.compressor.destroy();
    this.segment = null;
  }

  async discard(): Promise<void> {
    this.abort();
    if (!this.prefix) await rm(this.path, { force: true });
  }

  private async closeSegment(segment: OpenSegment): Promise<Buffer[]> {
    await compressBatch(segment);
    segment.compressor.end();
    await finished(segment.compressor);
    this.segment = null;
    this.segmentCount++;
    const stored = Buffer.concat(segment.compressed);
    return [uint32(SEGMENT_TAG, stored.length, segment.payloadLength, segment.frameCount), stored];
  }

  private async append(parts: readonly Buffer[], sync = false): Promise<void> {
    const bytes = Buffer.concat(this.prefix ? [this.prefix, ...parts] : parts);
    if (this.byteLength + bytes.length > LMU_OPPONENT_INDEX_MAX_ARTIFACT_BYTES) {
      throw new LmuLapBinError("too-large", "Opponent lap file exceeds its size limit");
    }
    const handle = await open(this.path, this.prefix ? "wx" : "a");
    this.prefix = null;
    try {
      await writeAll(handle, bytes);
      if (sync) await handle.sync();
    } finally {
      await handle.close();
    }
    this.hash.update(bytes);
    this.byteLength += bytes.length;
  }
}

interface CompetitorEntry {
  competitorIndex: number;
  competitor: LmuCompetitor;
}

/** Records later ones in the same segment may point at. Only the newest matter: repeated objects are consecutive. */
interface SegmentReferences {
  segment: number;
  supplemental: { observations: LmuLiveContext["supplemental"]; frameIndex: number } | null;
  competitors: readonly (CompetitorEntry & { frameIndex: number })[];
}

/** Writes one opponent lap. Repeated samples of one source frame become one record. */
export class LmuOpponentLapWriter {
  private readonly header: LmuOpponentLapHeader;
  private readonly output: LapBinFile;
  private references: SegmentReferences = { segment: 0, supplemental: null, competitors: [] };
  private pending: { source: LmuEncodableFrame; repeat: number } | null = null;

  constructor(path: string, file: string, header: LmuOpponentLapHeader, limits = DEFAULT_LIMITS) {
    this.header = header;
    this.output = new LapBinFile(path, file, OPPONENT_KIND, header, limits);
  }

  async sample(source: LmuEncodableFrame): Promise<void> {
    if (this.pending?.source.frameIndex === source.frameIndex) {
      this.pending.repeat++;
      return;
    }
    await this.writePending();
    this.pending = { source, repeat: 1 };
  }

  async finish(end: Omit<LmuOpponentLapFooter, "frameCount" | "segmentCount">): Promise<LmuOpponentLapArtifact> {
    await this.writePending();
    return this.output.finish(end);
  }

  abort(): void { this.output.abort(); }
  discard(): Promise<void> { return this.output.discard(); }

  private async writePending(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    await this.output.add((segment) => this.encode(pending.source, pending.repeat, segment));
  }

  private encode(source: LmuEncodableFrame, repeat: number, segment: number): string {
    if (this.references.segment !== segment) this.references = { segment, supplemental: null, competitors: [] };
    const entries = source.frame.competitors.flatMap((competitor, competitorIndex) =>
      !competitor.isPlayer && isCar(competitor, this.header) ? [this.encodeEntry(source, { competitorIndex, competitor })] : []);
    this.references.competitors = entries.map(({ definition }) => definition);
    return `{${source.head},"repeat":${repeat}${this.encodeContext(source)},"entries":[${entries.map(({ json }) => json).join(",")}]}`;
  }

  private encodeContext(source: LmuEncodableFrame): string {
    const shared = source.sharedSupplemental;
    const defined = shared && this.references.supplemental?.observations === shared ? this.references.supplemental.frameIndex : null;
    if (shared && defined === null) this.references.supplemental = { observations: shared, frameIndex: source.frameIndex };
    const context = source.context(this.header, defined !== null);
    if (context === null) return "";
    return `,"context":${context}${defined === null ? "" : `,"supplementalFrame":${defined}`}`;
  }

  private encodeEntry(source: LmuEncodableFrame, entry: CompetitorEntry) {
    const head = `{"competitorIndex":${entry.competitorIndex}`;
    const known = Object.isFrozen(entry.competitor) && this.references.competitors.find(({ competitor }) => competitor === entry.competitor);
    if (known) return { definition: known, json: `${head},"sameAsFrame":${known.frameIndex},"sameAsIndex":${known.competitorIndex}}` };
    return {
      definition: { ...entry, frameIndex: source.frameIndex },
      json: `${head},"competitor":${JSON.stringify(encodeCompetitor(entry.competitor, source.frame))}}`,
    };
  }
}

/** Writes the player's own scoring rows of one player lap. */
export class LmuPlayerLapWriter {
  private readonly output: LapBinFile;
  private segment = -1;
  private ordinal = 0;
  private last: { competitor: LmuCompetitor; ordinal: number } | null = null;

  constructor(path: string, file: string, header: LmuPlayerLapHeader, limits = DEFAULT_LIMITS) {
    this.output = new LapBinFile(path, file, PLAYER_KIND, header, limits);
  }

  append(key: LmuLiveContext["key"], competitor: LmuCompetitor): Promise<void> {
    return this.output.add((segment) => {
      if (segment !== this.segment) {
        this.segment = segment;
        this.ordinal = 0;
        this.last = null;
      }
      const head = `{"sessionKey":${JSON.stringify(key.sessionKey)},"captureSequence":${JSON.stringify(key.captureSequence)}`;
      const ordinal = this.ordinal++;
      if (this.last && this.last.competitor === competitor && Object.isFrozen(competitor)) return `${head},"sameAs":${this.last.ordinal}}`;
      this.last = { competitor, ordinal };
      return `${head},"competitor":${JSON.stringify(encodeLmuCompetitor(competitor))}}`;
    });
  }

  finish(): Promise<LmuOpponentLapArtifact> { return this.output.finish({}); }
  abort(): void { this.output.abort(); }
}

class ByteCursor {
  private offset = 0;
  private readonly bytes: Buffer;
  constructor(bytes: Buffer) { this.bytes = bytes; }

  get atEnd(): boolean { return this.offset === this.bytes.length; }

  take(length: number): Buffer {
    if (length > this.bytes.length - this.offset) throw corrupt("Lap file is truncated");
    const taken = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return taken;
  }

  uint16(): number { return this.take(2).readUInt16LE(0); }
  uint32(): number { return this.take(4).readUInt32LE(0); }

  json(maxLength: number): unknown {
    const length = this.uint32();
    if (length > maxLength) throw corrupt("Lap file JSON exceeds its size limit");
    try {
      return JSON.parse(this.take(length).toString("utf8"));
    } catch (error) {
      throw error instanceof LmuLapBinError ? error : corrupt("Lap file holds invalid JSON");
    }
  }
}

function parseBoundary<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw corrupt("Lap file header or footer is invalid");
  return parsed.data;
}

function readSegment(cursor: ByteCursor): unknown[] {
  const storedLength = cursor.uint32();
  const payloadLength = cursor.uint32();
  const frameCount = cursor.uint32();
  if (payloadLength > DEFAULT_LIMITS.maxSegmentBytes || frameCount < 1 || frameCount > DEFAULT_LIMITS.maxSegmentFrames) {
    throw corrupt("Lap file segment exceeds its limits");
  }
  const stored = cursor.take(storedLength);
  let payload: Buffer;
  try {
    payload = zstdDecompressSync(stored, { maxOutputLength: DEFAULT_LIMITS.maxSegmentBytes });
  } catch {
    throw corrupt("Lap file segment could not be decompressed");
  }
  if (payload.length !== payloadLength) throw corrupt("Lap file segment length mismatch");
  const records = new ByteCursor(payload);
  const values = Array.from({ length: frameCount }, () => records.json(DEFAULT_LIMITS.maxSegmentBytes));
  if (!records.atEnd) throw corrupt("Lap file segment has trailing bytes");
  return values;
}

/** Decodes one segment at a time; `decoder` receives the validated header first, then each segment's records. */
function readLapBin<Header, Footer extends { frameCount: number; segmentCount: number }>(
  bytes: Buffer,
  kind: number,
  schemas: { header: z.ZodType<Header>; footer: z.ZodType<Footer> },
  decoder: (header: Header) => (records: readonly unknown[]) => void,
): { header: Header; footer: Footer } {
  const cursor = new ByteCursor(bytes);
  if (!cursor.take(MAGIC.length).equals(MAGIC) || cursor.uint16() !== VERSION || cursor.uint16() !== kind) {
    throw corrupt("File is not a readable lap file of this kind");
  }
  const header = parseBoundary(schemas.header, cursor.json(MAX_JSON_BYTES));
  const decodeSegment = decoder(header);
  let frameCount = 0;
  let segmentCount = 0;
  let tag = cursor.uint32();
  for (; tag === SEGMENT_TAG; tag = cursor.uint32()) {
    const records = readSegment(cursor);
    decodeSegment(records);
    frameCount += records.length;
    segmentCount++;
  }
  if (tag !== END_TAG) throw corrupt("Lap file has an unknown block tag");
  const footer = parseBoundary(schemas.footer, cursor.json(MAX_JSON_BYTES));
  if (!cursor.atEnd) throw corrupt("Lap file has trailing bytes");
  if (footer.frameCount !== frameCount || footer.segmentCount !== segmentCount) throw corrupt("Lap file footer disagrees with its segments");
  return { header, footer };
}

type JsonRecord = Readonly<Record<string, unknown>>;

function asRecord(value: unknown): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw corrupt("Lap file record is not an object");
  return value as JsonRecord;
}

function asText(value: unknown): string {
  if (typeof value !== "string") throw corrupt("Lap file record lacks a text field");
  return value;
}

function asIndex(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw corrupt("Lap file record has an invalid index");
  return value as number;
}

function decodeCompetitorWire(wire: unknown): LmuCompetitor {
  const { isPlayer, vehicleId } = asRecord(wire);
  const context = decodeLmuContext({
    schemaVersion: 1,
    key: { sessionKey: "lap-file", captureSequence: "0", frameTime: { domain: "wall-clock", milliseconds: 0 } },
    playerVehicleId: isPlayer === true ? vehicleId : null,
    status: "active",
    supplemental: [],
    competitors: [wire],
  });
  const competitor = context?.competitors?.[0];
  if (!competitor) throw corrupt("Lap file competitor failed codec validation");
  return competitor;
}

/** Decodes the records of one opponent lap. References resolve only inside the segment that holds them. */
class OpponentRecordDecoder {
  readonly frames: LmuOpponentFrame[] = [];
  private readonly header: LmuOpponentLapHeader;
  private readonly decodeContext = createLmuContextDecoder();
  private readonly competitors = new Map<string, LmuCompetitor>();
  private readonly supplementals = new Map<number, readonly unknown[]>();
  private previousFrame = -1;

  constructor(header: LmuOpponentLapHeader) { this.header = header; }

  readonly segment = (records: readonly unknown[]): void => {
    this.competitors.clear();
    this.supplementals.clear();
    for (const record of records) this.record(asRecord(record));
  };

  private record(record: JsonRecord): void {
    const frameIndex = asIndex(record.frameIndex);
    const captureSequence = asText(record.captureSequence);
    const { frameTime, repeat } = record;
    if (frameIndex <= this.previousFrame) throw corrupt("Lap file records are out of order");
    if (record.sessionKey !== this.header.sessionKey) throw corrupt("Lap file record belongs to another session");
    if (typeof frameTime !== "number" || !Number.isFinite(frameTime)) throw corrupt("Lap file record has no frame time");
    if (!Number.isSafeInteger(repeat) || (repeat as number) < 1 || (repeat as number) > LMU_MAX_VEHICLES) throw corrupt("Lap file record has an invalid repeat");
    this.previousFrame = frameIndex;
    const competitors = this.entries(record.entries, frameIndex);
    const lmuContext = record.context === undefined ? undefined : this.context(record, frameIndex, captureSequence, competitors[0]!);
    const frame: LmuOpponentFrame = {
      sessionKey: this.header.sessionKey, captureSequence, frameTime, competitors, ...(lmuContext ? { lmuContext } : {}),
    };
    for (let copy = 0; copy < (repeat as number); copy++) this.frames.push(frame);
  }

  private entries(value: unknown, frameIndex: number): LmuCompetitor[] {
    if (!Array.isArray(value) || !value.length) throw corrupt("Lap file record has no competitor");
    let previousIndex = -1;
    return value.map((item: unknown) => {
      const entry = asRecord(item);
      const competitorIndex = asIndex(entry.competitorIndex);
      if (competitorIndex <= previousIndex) throw corrupt("Lap file record repeats a source index");
      previousIndex = competitorIndex;
      if (entry.competitor === undefined) return this.referencedCompetitor(entry);
      const competitor = decodeCompetitorWire(entry.competitor);
      if (competitor.isPlayer || !isCar(competitor, this.header)) throw corrupt("Lap file record belongs to another car");
      this.competitors.set(`${frameIndex}:${competitorIndex}`, competitor);
      return competitor;
    });
  }

  private referencedCompetitor(entry: JsonRecord): LmuCompetitor {
    const competitor = this.competitors.get(`${asIndex(entry.sameAsFrame)}:${asIndex(entry.sameAsIndex)}`);
    if (!competitor) throw corrupt("Lap file record references an absent competitor");
    return competitor;
  }

  private context(record: JsonRecord, frameIndex: number, captureSequence: string, opponent: LmuCompetitor): LmuLiveContext {
    const wire = asRecord(record.context);
    const decoded = this.decodeContext({ ...wire, supplemental: this.supplemental(wire.supplemental, record.supplementalFrame, frameIndex) });
    if (!decoded) throw corrupt("Lap file context failed codec validation");
    if (decoded.key.captureSequence !== captureSequence) throw corrupt("Lap file context disagrees with its frame");
    return decoded.competitors
      ? { ...decoded, competitors: decoded.competitors.map((entry) => isCar(entry, this.header) ? opponent : entry) }
      : decoded;
  }

  private supplemental(value: unknown, definedAt: unknown, frameIndex: number): LmuLiveContextWire["supplemental"] {
    if (!Array.isArray(value)) throw corrupt("Lap file context has no supplemental list");
    if (definedAt === undefined) {
      this.supplementals.set(frameIndex, value);
      return value;
    }
    const defined = this.supplementals.get(asIndex(definedAt));
    if (!defined || value.length) throw corrupt("Lap file context references an absent supplemental list");
    return defined as LmuLiveContextWire["supplemental"];
  }
}

/** Decodes a lap file on its own; no index, companion or other lap is needed. */
export function decodeLmuOpponentLapBin(bytes: Buffer): { header: LmuOpponentLapHeader; footer: LmuOpponentLapFooter; frames: readonly LmuOpponentFrame[] } {
  let frames: readonly LmuOpponentFrame[] = [];
  const { header, footer } = readLapBin(bytes, OPPONENT_KIND, { header: opponentHeaderSchema, footer: opponentFooterSchema }, (lap) => {
    const decoder = new OpponentRecordDecoder(lap);
    frames = decoder.frames;
    return decoder.segment;
  });
  if (frames[0]?.captureSequence !== header.startSequence ||
      (footer.endSequence !== null && frames.at(-1)?.captureSequence !== footer.endSequence)) {
    throw corrupt("Lap file records disagree with its range");
  }
  return { header, footer, frames };
}

export function decodeLmuPlayerLapBin(bytes: Buffer): { header: LmuPlayerLapHeader; footer: LmuPlayerLapFooter; rows: readonly LmuPlayerScoringRow[] } {
  const rows: LmuPlayerScoringRow[] = [];
  const decodeSegment = (records: readonly unknown[]) => {
    const defined = new Map<number, LmuCompetitor>();
    for (const [ordinal, value] of records.entries()) {
      const record = asRecord(value);
      const competitor = record.competitor === undefined ? defined.get(asIndex(record.sameAs)) : decodeCompetitorWire(record.competitor);
      if (!competitor?.isPlayer) throw corrupt("Lap file row is not the player's");
      if (record.competitor !== undefined) defined.set(ordinal, competitor);
      rows.push({ sessionKey: asText(record.sessionKey), captureSequence: asText(record.captureSequence), competitor });
    }
  };
  const boundaries = readLapBin(bytes, PLAYER_KIND, { header: playerHeaderSchema, footer: playerFooterSchema }, () => decodeSegment);
  return { ...boundaries, rows };
}
