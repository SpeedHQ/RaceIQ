import type { GameId } from "@raceiq/shared/games/ids";
import { F1_PACKET_IDS, isF1PacketFormat, parseF1Header } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { canHandleLMUSourceFrame } from "@raceiq/capture-formats/lmu/frame-header";
import { ACC_PACKED_MAGIC, ACEVO_PACKED_MAGIC } from "@raceiq/capture-formats/kunos/pack-triplet";
import { kunosSourceMagic } from "@raceiq/capture-formats/session/kunos-sparse";
import { genericFrameIdentity } from "@raceiq/capture-formats/session/generic-sparse";
import { createIRacingSourceDecoderState, decodeIRacingSourceFrame, IRacingSourceFrameEncoder, type IRacingSourceFrame } from "@raceiq/capture-formats/iracing/source-frame";
import type { SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import type { RecordingFrequencyHz } from "@raceiq/shared/platform/runtime/recording-frequency";
import { createHash } from "node:crypto";
import type { Hash } from "node:crypto";
import { closeSync, createReadStream, existsSync, fsyncSync, linkSync, openSync, readSync, unlinkSync, writeSync } from "node:fs";
import { createWriteStream } from "node:fs";
import { createGunzip, createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { encodeFrameLength, encodeMetaFrame, encodeSegmentBoundaryFrame, encodeSegmentContextFrame, encodeSegmentContextEndFrame, encodeSparseCaptureFormatFrame } from "@raceiq/capture-formats/session/framing";
import { SparseCaptureEncoder } from "@raceiq/capture-formats/session/sparse-recorder";

export type DownsampleLapIndex = { lapId: number; rawByteOffset: number | null; rawFrameCount: number | null };
export type DownsampleRecordingInput = {
  gameId: GameId;
  records: () => AsyncIterable<SessionCaptureRecord>;
  createTelemetryParser: () => { parse: (frame: Buffer) => boolean; reset: () => void };
  lapIndexes: readonly DownsampleLapIndex[];
  appendsDelayedFinishFrame?: boolean;
};
type DownsampleRecordingErrorReason = "unsupported-format" | "unreliable-time";
export class DownsampleRecordingError extends Error {
  readonly reason: DownsampleRecordingErrorReason;
  constructor(reason: DownsampleRecordingErrorReason, message: string) {
    super(message);
    this.name = "DownsampleRecordingError";
    this.reason = reason;
  }
}
type TelemetryPoint = { ordinal: number; timeMs: number };
type DownsampleLapWindow = {
  lapId: number;
  startOrdinal: number;
  endOrdinal: number;
  expectedRawByteOffset: number;
  expectedRawFrameCount: number;
  firstFrameOrdinal: number;
  lastFrameOrdinal: number;
  firstTelemetry: TelemetryPoint;
  lastTelemetry: TelemetryPoint;
  f1EndpointTelemetry: readonly { first: TelemetryPoint; last: TelemetryPoint }[];
};
type DownsampleStreamPlan = { segment: number; stream: string; clock: "recorder" | "fm-timestamp" | "f1-session-time"; firstTelemetry: TelemetryPoint; lastTelemetry: TelemetryPoint; sampleRateHz: number | null };
export type DownsampleRecordingInspection = {
  gameId: GameId;
  frameCount: number;
  segmentCount: number;
  contextRanges: readonly { startOrdinal: number; endOrdinal: number }[];
  markers: readonly { kind: "segment-boundary" | "segment-context" | "segment-context-end"; ordinal: number }[];
  streams: readonly DownsampleStreamPlan[];
  laps: readonly DownsampleLapWindow[];
  f1TelemetryCounts: Readonly<Record<number, number>>;
};
const RATE_SAMPLE_FRAME_LIMIT = 1000;
const F1_THROTTLED: Record<number, true> = { [F1_PACKET_IDS.MOTION]: true, [F1_PACKET_IDS.CAR_TELEMETRY]: true, [F1_PACKET_IDS.MOTION_EX]: true };
type StreamState = {
  segment: number;
  stream: string;
  allRecorder: boolean;
  fallbackValid: boolean;
  first: TelemetryPoint | null;
  last: TelemetryPoint | null;
  recorderFirst: TelemetryPoint | null;
  recorderLast: TelemetryPoint | null;
  rateSampleCount: number;
  rateFirst: TelemetryPoint | null;
  rateLast: TelemetryPoint | null;
  rateRecorderFirst: TelemetryPoint | null;
  rateRecorderLast: TelemetryPoint | null;
  previousRaw: number | null;
  fmWrap: number;
};
type LapState = { start: number; end: number; first: TelemetryPoint | null; last: TelemetryPoint | null; f1EndpointTelemetry: Map<string, { first: TelemetryPoint; last: TelemetryPoint }> };

type SourceFrameRecord = Extract<SessionCaptureRecord, { kind: "frame" }>;
/** Stream identity of the current frame; one instance is reused for the whole recording. */
type FrameStream = { name: string; eligible: boolean; gameTimeMs: number; packetId: number };

function createFrameStream(): FrameStream {
  return { name: "default", eligible: true, gameTimeMs: Number.NaN, packetId: -1 };
}

/** Games without their own case keep the single default stream. */
function readFrameStream(stream: FrameStream, gameId: GameId, frame: Buffer): void {
  if (gameId === "fm-2023") {
    stream.name = "fm";
    stream.gameTimeMs = frame.readUInt32LE(4);
  } else if (gameId === "f1-2025") {
    const header = parseF1Header(frame);
    stream.eligible = F1_THROTTLED[header.packetId] === true;
    stream.name = stream.eligible ? `f1:${header.sessionUID}:${header.packetId}` : `f1-ancillary:${header.sessionUID}`;
    stream.gameTimeMs = header.sessionTime * 1000;
    stream.packetId = header.packetId;
  }
}

function appendTo<T>(lists: Map<number, T[]>, key: number, value: T): void {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
}

function isPositiveInteger(value: number | null): boolean {
  return Number.isSafeInteger(value) && value! > 0;
}

function isValidLapIndex(index: DownsampleLapIndex): boolean {
  if (!isPositiveInteger(index.lapId)) return false;
  if (index.rawByteOffset === null) return true;
  return Number.isSafeInteger(index.rawByteOffset) && index.rawByteOffset >= 0 && isPositiveInteger(index.rawFrameCount);
}

function indexLapStarts(lapIndexes: readonly DownsampleLapIndex[]): Map<number, DownsampleLapIndex[]> {
  const starts = new Map<number, DownsampleLapIndex[]>();
  const lapIds = new Set<number>();
  for (const index of lapIndexes) {
    if (!isValidLapIndex(index) || lapIds.has(index.lapId)) throw new DownsampleRecordingError("unsupported-format", `Invalid lap index ${index.lapId}`);
    lapIds.add(index.lapId);
    if (index.rawByteOffset !== null) appendTo(starts, index.rawByteOffset, index);
  }
  return starts;
}

const INVALID_SOURCE_FRAME: Partial<Record<GameId, string>> = {
  iracing: "Invalid iRacing source delta chain",
  "fm-2023": "Invalid FM packet framing",
  acc: "Invalid Kunos packed frame",
  "ac-evo": "Invalid Kunos packed frame",
  lmu: "Invalid LMU source frame",
};

/** F1 packets are checked separately, before lap windows open. */
function isValidSourceFrame(gameId: GameId, frame: Buffer, iracing: ReturnType<typeof createIRacingSourceDecoderState>): boolean {
  switch (gameId) {
    case "iracing":
      return decodeIRacingSourceFrame(frame, iracing) !== null;
    case "fm-2023":
      return genericFrameIdentity(frame)?.startsWith("fm:") === true;
    case "acc":
      return kunosSourceMagic(frame) === ACC_PACKED_MAGIC;
    case "ac-evo":
      return kunosSourceMagic(frame) === ACEVO_PACKED_MAGIC;
    case "lmu":
      return canHandleLMUSourceFrame(frame);
    default:
      return true;
  }
}

function createStreamState(segment: number, stream: string): StreamState {
  return { segment, stream, allRecorder: true, fallbackValid: true, first: null, last: null, recorderFirst: null, recorderLast: null, rateSampleCount: 0, rateFirst: null, rateLast: null, rateRecorderFirst: null, rateRecorderLast: null, previousRaw: null, fmWrap: 0 };
}

function sampleRecorderClock(state: StreamState, ordinal: number, frameTimeMs: number | undefined): void {
  if (frameTimeMs === undefined || !Number.isFinite(frameTimeMs)) {
    state.allRecorder = false;
    return;
  }
  const point = { ordinal, timeMs: frameTimeMs };
  state.recorderFirst ??= point;
  state.recorderLast = point;
  if (state.rateSampleCount < RATE_SAMPLE_FRAME_LIMIT) {
    state.rateRecorderFirst ??= point;
    state.rateRecorderLast = point;
  }
}

/** FM timestamps are unsigned 32-bit milliseconds that roll over. */
function unwrapFmTime(clock: { fmWrap: number; previousRaw: number | null }, rawTime: number): number {
  if (clock.previousRaw !== null && clock.previousRaw - rawTime > 0x80000000) clock.fmWrap += 0x100000000;
  clock.previousRaw = rawTime;
  return rawTime + clock.fmWrap;
}

/** Time on the stream's own clock, used when recorder timestamps are incomplete. */
function fallbackTime(state: StreamState, gameId: GameId, gameTimeMs: number, frameTimeMs: number | undefined): number {
  if (gameId === "fm-2023") return unwrapFmTime(state, gameTimeMs);
  if (gameId === "f1-2025") {
    if (!Number.isFinite(gameTimeMs) || gameTimeMs < 0) state.fallbackValid = false;
    return gameTimeMs;
  }
  if (frameTimeMs === undefined || !Number.isFinite(frameTimeMs)) state.fallbackValid = false;
  return frameTimeMs ?? 0;
}

function sampleFallbackClock(state: StreamState, ordinal: number, timeMs: number): TelemetryPoint {
  const point = { ordinal, timeMs };
  state.first ??= point;
  state.last = point;
  if (state.rateSampleCount < RATE_SAMPLE_FRAME_LIMIT) {
    state.rateFirst ??= point;
    state.rateLast = point;
    state.rateSampleCount++;
  }
  return point;
}

function sampleRate(sampleCount: number, first: TelemetryPoint, last: TelemetryPoint): number | null {
  const elapsedMs = last.timeMs - first.timeMs;
  return sampleCount > 1 && elapsedMs > 0 ? (sampleCount - 1) * 1000 / elapsedMs : null;
}

function planStream(state: StreamState, gameId: GameId): DownsampleStreamPlan {
  if (state.allRecorder) {
    return {
      segment: state.segment,
      stream: state.stream,
      clock: "recorder",
      firstTelemetry: state.recorderFirst!,
      lastTelemetry: state.recorderLast!,
      sampleRateHz: sampleRate(state.rateSampleCount, state.rateRecorderFirst!, state.rateRecorderLast!),
    };
  }
  if (!state.fallbackValid) throw new DownsampleRecordingError("unreliable-time", "Selected stream clock contains invalid timestamps");
  if (gameId !== "fm-2023" && gameId !== "f1-2025") throw new DownsampleRecordingError("unreliable-time", "Native stream lacks complete recorder timestamps");
  return {
    segment: state.segment,
    stream: state.stream,
    clock: gameId === "fm-2023" ? "fm-timestamp" : "f1-session-time",
    firstTelemetry: state.first!,
    lastTelemetry: state.last!,
    sampleRateHz: sampleRate(state.rateSampleCount, state.rateFirst!, state.rateLast!),
  };
}

class DownsampleInspector {
  private readonly input: DownsampleRecordingInput;
  private readonly parser: ReturnType<DownsampleRecordingInput["createTelemetryParser"]>;
  private readonly lapStarts: Map<number, DownsampleLapIndex[]>;
  private readonly lapEnds = new Map<number, LapState[]>();
  private readonly lapStates = new Map<number, LapState>();
  private readonly activeLaps = new Set<LapState>();
  private readonly lapsAwaitingTelemetry = new Set<LapState>();
  private readonly streams = new Map<string, StreamState>();
  private readonly contexts: { startOrdinal: number; endOrdinal: number }[] = [];
  private readonly markers: { kind: "segment-boundary" | "segment-context" | "segment-context-end"; ordinal: number }[] = [];
  private readonly f1TelemetryCounts: Record<number, number> = {};
  private readonly latestF1Telemetry = new Map<string, TelemetryPoint>();
  private readonly stream = createFrameStream();
  private currentF1UID: bigint | null = null;
  private latest: TelemetryPoint | null = null;
  private ordinal = 0;
  private segment = 0;
  private inContext = false;
  private contextStart = 0;
  private iracing = createIRacingSourceDecoderState();

  constructor(input: DownsampleRecordingInput) {
    this.input = input;
    this.parser = input.createTelemetryParser();
    this.lapStarts = indexLapStarts(input.lapIndexes);
  }

  accept(record: SessionCaptureRecord): void {
    switch (record.kind) {
      case "frame":
        this.acceptFrame(record);
        return;
      case "parser-bootstrap":
        throw new DownsampleRecordingError("unsupported-format", "Checkpoint-initialized recordings cannot be downsampled");
      case "segment-boundary":
        this.markers.push({ kind: record.kind, ordinal: this.ordinal });
        this.closeContext();
        this.startSegment();
        return;
      case "segment-context-end":
        this.markers.push({ kind: record.kind, ordinal: this.ordinal });
        this.closeContext();
        return;
      case "segment-context":
        this.markers.push({ kind: record.kind, ordinal: this.ordinal });
        this.openContext();
    }
  }

  finish(): DownsampleRecordingInspection {
    const latest = this.latest;
    for (const lap of this.activeLaps) if (latest && latest.ordinal >= lap.start && latest.ordinal < lap.end) lap.last = latest;
    this.closeContext();
    if (!this.ordinal) throw new DownsampleRecordingError("unsupported-format", "Empty recording");
    if (!latest) throw new DownsampleRecordingError("unsupported-format", "Recording has no replayable telemetry");
    const laps = this.planLaps();
    const streams: DownsampleStreamPlan[] = [];
    for (const state of this.streams.values()) streams.push(planStream(state, this.input.gameId));
    return { gameId: this.input.gameId, frameCount: this.ordinal, segmentCount: this.segment + 1, contextRanges: this.contexts, markers: this.markers, streams, laps, f1TelemetryCounts: this.f1TelemetryCounts };
  }

  private openContext(): void {
    if (this.inContext) return;
    this.contextStart = this.ordinal;
    this.inContext = true;
  }

  private closeContext(): void {
    if (!this.inContext) return;
    this.contexts.push({ startOrdinal: this.contextStart, endOrdinal: this.ordinal });
    this.inContext = false;
  }

  private startSegment(): void {
    this.latestF1Telemetry.clear();
    this.currentF1UID = null;
    this.segment++;
    this.parser.reset();
    this.iracing = createIRacingSourceDecoderState();
  }

  private acceptFrame(record: SourceFrameRecord): void {
    const { gameId } = this.input;
    const { frame } = record;
    if (gameId === "f1-2025") this.checkF1Packet(frame);
    const current = this.ordinal++;
    this.finishLapsAt(current);
    this.startLapsAt(record.offset, current);
    if (!isValidSourceFrame(gameId, frame, this.iracing)) throw new DownsampleRecordingError("unsupported-format", INVALID_SOURCE_FRAME[gameId]!);
    readFrameStream(this.stream, gameId, frame);
    if (gameId === "f1-2025" && this.stream.eligible) this.countF1Telemetry(this.stream.packetId);
    const replayable = this.parser.parse(frame);
    if (!replayable || this.inContext || !this.stream.eligible) return;
    this.sampleTelemetry(current, record.frameTimeMs);
  }

  private checkF1Packet(frame: Buffer): void {
    if (frame.length < 29) throw new DownsampleRecordingError("unsupported-format", "Truncated F1 packet");
    const header = parseF1Header(frame);
    if (!isF1PacketFormat(header.packetFormat)) throw new DownsampleRecordingError("unsupported-format", "Invalid F1 packet header");
    if (this.currentF1UID === header.sessionUID) return;
    this.latestF1Telemetry.clear();
    this.currentF1UID = header.sessionUID;
  }

  private countF1Telemetry(packetId: number): void {
    this.f1TelemetryCounts[packetId] = (this.f1TelemetryCounts[packetId] ?? 0) + 1;
  }

  private finishLapsAt(current: number): void {
    const ending = this.lapEnds.get(current);
    if (!ending) return;
    for (const lap of ending) {
      if (this.latest && this.latest.ordinal >= lap.start) lap.last = this.latest;
      this.lapsAwaitingTelemetry.delete(lap);
      this.activeLaps.delete(lap);
    }
  }

  private startLapsAt(offset: number, current: number): void {
    const starting = this.lapStarts.get(offset);
    if (!starting) return;
    for (const index of starting) {
      const state: LapState = {
        start: current,
        end: current + index.rawFrameCount!,
        first: null,
        last: null,
        f1EndpointTelemetry: new Map(
          [...this.latestF1Telemetry].map(([family, point]) => [family, { first: point, last: point }]),
        ),
      };
      if (!Number.isSafeInteger(state.end)) throw new DownsampleRecordingError("unsupported-format", `Lap ${index.lapId} frame window is invalid`);
      this.lapStates.set(index.lapId, state);
      this.activeLaps.add(state);
      this.lapsAwaitingTelemetry.add(state);
      appendTo(this.lapEnds, state.end, state);
    }
  }

  private sampleTelemetry(current: number, frameTimeMs: number | undefined): void {
    const { gameId } = this.input;
    const { gameTimeMs } = this.stream;
    if (gameId === "f1-2025") this.recordF1Endpoint(current, gameTimeMs);
    const state = this.currentStreamState();
    sampleRecorderClock(state, current, frameTimeMs);
    const point = sampleFallbackClock(state, current, fallbackTime(state, gameId, gameTimeMs, frameTimeMs));
    this.latest = point;
    for (const lap of this.lapsAwaitingTelemetry) lap.first = point;
    this.lapsAwaitingTelemetry.clear();
  }

  private recordF1Endpoint(ordinal: number, timeMs: number): void {
    const endpoint = { ordinal, timeMs };
    const familyKey = `${this.currentF1UID}:${this.stream.packetId}`;
    this.latestF1Telemetry.set(familyKey, endpoint);
    for (const lap of this.activeLaps) {
      const family = lap.f1EndpointTelemetry.get(familyKey);
      if (family) family.last = endpoint;
      else lap.f1EndpointTelemetry.set(familyKey, { first: endpoint, last: endpoint });
    }
  }

  private currentStreamState(): StreamState {
    const key = `${this.segment}:${this.stream.name}`;
    let state = this.streams.get(key);
    if (!state) {
      state = createStreamState(this.segment, this.stream.name);
      this.streams.set(key, state);
    }
    return state;
  }

  private planLaps(): DownsampleLapWindow[] {
    const laps: DownsampleLapWindow[] = [];
    for (const index of this.input.lapIndexes) {
      if (index.rawByteOffset === null) continue;
      const state = this.lapStates.get(index.lapId);
      if (!state || state.end > this.ordinal || !state.first || !state.last)
        throw new DownsampleRecordingError("unsupported-format", `Lap ${index.lapId} index has invalid window or no replayable telemetry`);
      laps.push({
        lapId: index.lapId,
        startOrdinal: state.start,
        endOrdinal: state.end,
        expectedRawByteOffset: index.rawByteOffset,
        expectedRawFrameCount: index.rawFrameCount!,
        firstFrameOrdinal: state.start,
        lastFrameOrdinal: state.end - 1,
        firstTelemetry: state.first,
        lastTelemetry: state.last,
        f1EndpointTelemetry: [...state.f1EndpointTelemetry.values()],
      });
    }
    return laps;
  }
}

/** Strictly inspects streamed canonical records; retained planning data is O(laps + streams). */
export async function inspectDownsampleRecording(input: DownsampleRecordingInput): Promise<DownsampleRecordingInspection> {
  const inspector = new DownsampleInspector(input);
  for await (const record of input.records()) inspector.accept(record);
  return inspector.finish();
}

export type DownsampleRecordingRewrite = {
  outputPath: string;
  sourceFrameCount: number;
  frameCount: number;
  gzip: boolean;
  lapIndexes: {
    lapId: number;
    expectedRawByteOffset: number;
    expectedRawFrameCount: number;
    rawByteOffset: number;
    rawFrameCount: number;
  }[];
  validationDigest: string;
};
type DownsampleRecordingRewriteOptions = { targetHz: RecordingFrequencyHz; outputPath: string; gzip: boolean };
function writeAll(fd: number, buf: Buffer, position?: number): void {
  let offset = 0;
  while (offset < buf.length) {
    const written = position === undefined ? writeSync(fd, buf, offset, buf.length - offset) : writeSync(fd, buf, offset, buf.length - offset, position + offset);
    if (written === 0) throw new Error("Capture output write made no progress");
    offset += written;
  }
}

function admit(time: number, period: number, state: { deadline: number; previous: number; initialized: boolean }): boolean {
  if (!Number.isFinite(time)) return false;
  if (!state.initialized || time < state.previous) {
    state.deadline = time + period;
    state.previous = time;
    state.initialized = true;
    return true;
  }
  state.previous = time;
  if (time + 1e-7 < state.deadline) return false;
  const intervals = Math.max(1, Math.floor((time - state.deadline + 1e-7) / period) + 1);
  state.deadline += intervals * period;
  return true;
}

function updateSemanticDigest(hash: Hash, value: unknown): void {
  if (value === null) {
    hash.update("null;");
    return;
  }
  if (Array.isArray(value)) {
    hash.update(`array:${value.length}[`);
    for (const item of value) updateSemanticDigest(hash, item);
    hash.update("];");
    return;
  }
  if (typeof value === "object") {
    const object = value as Record<string, unknown>;
    const keys = Object.keys(object).sort();
    hash.update(`object:${keys.length}{`);
    for (const key of keys) {
      hash.update(`${JSON.stringify(key)}:`);
      updateSemanticDigest(hash, object[key]);
    }
    hash.update("};");
    return;
  }
  hash.update(`${typeof value}:${String(value)};`);
}

function updateDigest(hash: Hash, record: SessionCaptureRecord, decoded?: IRacingSourceFrame): void {
  if (record.kind !== "frame") {
    hash.update(`marker:${record.kind}\0`);
    return;
  }
  hash.update(`time:${record.frameTimeMs === undefined ? "absent" : record.frameTimeMs}\0`);
  if (decoded) {
    updateSemanticDigest(hash, decoded);
  } else {
    hash.update(record.frame);
  }
}
type LapProgress = {
  lap: DownsampleLapWindow;
  rawByteOffset: number;
  rawFrameStartCount: number;
  rawFrameCount: number;
};
type ThrottleClock = { deadline: number; previous: number; initialized: boolean; fmWrap: number; previousRaw: number | null };

function collectForcedOrdinals(inspection: DownsampleRecordingInspection, appendsDelayedFinishFrame: boolean | undefined): Set<number> {
  const forced = new Set<number>();
  for (const marker of inspection.markers) forced.add(marker.ordinal);
  for (const stream of inspection.streams) {
    forced.add(stream.firstTelemetry.ordinal);
    forced.add(stream.lastTelemetry.ordinal);
  }
  for (const lap of inspection.laps) {
    forced.add(lap.firstFrameOrdinal);
    forced.add(lap.lastFrameOrdinal);
    forced.add(lap.firstTelemetry.ordinal);
    forced.add(lap.lastTelemetry.ordinal);
    for (const endpoints of lap.f1EndpointTelemetry) {
      forced.add(endpoints.first.ordinal);
      forced.add(endpoints.last.ordinal);
    }
    const finishOrdinal = lap.lastFrameOrdinal + 1;
    if (appendsDelayedFinishFrame && isInSameSegment(inspection, finishOrdinal)) forced.add(finishOrdinal);
  }
  return forced;
}

/** Whether a frame exists at `ordinal` that continues the segment of the frame before it. */
function isInSameSegment(inspection: DownsampleRecordingInspection, ordinal: number): boolean {
  return ordinal < inspection.frameCount && !inspection.markers.some((marker) => marker.kind === "segment-boundary" && marker.ordinal === ordinal);
}

class DownsampleRewriter {
  readonly lapProgress: LapProgress[];
  readonly hash: Hash;
  ordinal = 0;
  outputFrameCount = 0;
  private readonly gameId: GameId;
  private readonly fd: number;
  private readonly periodMs: number;
  private readonly parser: ReturnType<DownsampleRecordingInput["createTelemetryParser"]>;
  private readonly outputEncoder = new IRacingSourceFrameEncoder();
  private readonly sparseEncoder: SparseCaptureEncoder;
  private readonly clocks = new Map<string, ThrottleClock>();
  private readonly streamPlans: Map<string, DownsampleStreamPlan>;
  private readonly forcedOrdinals: Set<number>;
  private readonly lapStarts = new Map<number, LapProgress[]>();
  private readonly lapEnds = new Map<number, LapProgress[]>();
  private readonly stream = createFrameStream();
  private sourceDecoder = createIRacingSourceDecoderState();
  private outputOffset: number;
  private segment = 0;
  private inContext = false;

  constructor(input: DownsampleRecordingInput, inspection: DownsampleRecordingInspection, targetHz: RecordingFrequencyHz, fd: number, outputOffset: number) {
    this.gameId = input.gameId;
    this.fd = fd;
    this.outputOffset = outputOffset;
    this.periodMs = 1000 / targetHz;
    this.parser = input.createTelemetryParser();
    this.sparseEncoder = new SparseCaptureEncoder(input.gameId);
    this.streamPlans = new Map(inspection.streams.map((plan) => [`${plan.segment}:${plan.stream}`, plan]));
    this.forcedOrdinals = collectForcedOrdinals(inspection, input.appendsDelayedFinishFrame);
    this.lapProgress = inspection.laps.map((lap) => ({ lap, rawByteOffset: -1, rawFrameStartCount: 0, rawFrameCount: 0 }));
    for (const state of this.lapProgress) {
      appendTo(this.lapStarts, state.lap.startOrdinal, state);
      appendTo(this.lapEnds, state.lap.endOrdinal, state);
    }
    this.hash = createHash("sha256");
  }

  accept(record: SessionCaptureRecord): void {
    switch (record.kind) {
      case "frame":
        this.acceptFrame(record);
        return;
      case "parser-bootstrap":
        throw new DownsampleRecordingError("unsupported-format", "Checkpoint-initialized recordings cannot be downsampled");
      case "segment-boundary":
        this.writeMarker(record, encodeSegmentBoundaryFrame());
        this.startSegment();
        return;
      case "segment-context":
        this.writeMarker(record, encodeSegmentContextFrame());
        this.inContext = true;
        return;
      case "segment-context-end":
        this.writeMarker(record, encodeSegmentContextEndFrame());
        this.inContext = false;
        this.resetEncoders();
    }
  }

  private writeMarker(record: SessionCaptureRecord, marker: Buffer): void {
    updateDigest(this.hash, record);
    writeAll(this.fd, marker);
    this.outputOffset += marker.length;
  }

  private startSegment(): void {
    this.segment++;
    this.parser.reset();
    this.sourceDecoder = createIRacingSourceDecoderState();
    this.resetEncoders();
    this.clocks.clear();
    this.inContext = false;
  }

  private resetEncoders(): void {
    this.outputEncoder.reset();
    this.sparseEncoder.reset();
  }

  private acceptFrame(record: SourceFrameRecord): void {
    const frameOrdinal = this.ordinal++;
    const decoded = this.gameId === "iracing" ? decodeIRacingSourceFrame(record.frame, this.sourceDecoder) : null;
    if (this.gameId === "iracing" && !decoded) {
      throw new DownsampleRecordingError("unsupported-format", "Invalid iRacing source delta chain");
    }
    const replayable = this.parser.parse(record.frame);
    readFrameStream(this.stream, this.gameId, record.frame);
    if (this.shouldKeep(record, frameOrdinal, replayable)) this.writeFrame(record, frameOrdinal, decoded);
  }

  private shouldKeep(record: SourceFrameRecord, frameOrdinal: number, replayable: boolean): boolean {
    if (!replayable || this.inContext || !this.stream.eligible) return true;
    // Forced frames still advance the throttle clock.
    const admitted = this.admitFrame(record);
    return admitted || this.forcedOrdinals.has(frameOrdinal);
  }

  private admitFrame(record: SourceFrameRecord): boolean {
    const key = `${this.segment}:${this.stream.name}`;
    const plan = this.streamPlans.get(key);
    if (!plan) throw new DownsampleRecordingError("unreliable-time", `Missing inspected clock: ${key}`);
    let clock = this.clocks.get(key);
    if (!clock) {
      clock = { deadline: 0, previous: 0, initialized: false, fmWrap: 0, previousRaw: null };
      this.clocks.set(key, clock);
    }
    let time = this.stream.gameTimeMs;
    if (plan.clock === "recorder") time = record.frameTimeMs ?? Number.NaN;
    else if (plan.clock === "fm-timestamp") time = unwrapFmTime(clock, time);
    return admit(time, this.periodMs, clock);
  }

  private writeFrame(record: SourceFrameRecord, frameOrdinal: number, decoded: IRacingSourceFrame | null): void {
    const offset = this.outputOffset;
    const starting = this.lapStarts.get(frameOrdinal);
    if (starting) {
      for (const state of starting) {
        state.rawByteOffset = offset;
        state.rawFrameStartCount = this.outputFrameCount;
      }
    }
    const frame = decoded ? this.outputEncoder.encode(decoded) : record.frame;
    const sparseFrame = this.sparseEncoder.encode(frame, offset);
    const prefix = encodeFrameLength(sparseFrame.length, record.frameTimeMs);
    writeAll(this.fd, prefix);
    writeAll(this.fd, sparseFrame);
    this.outputOffset += prefix.length + sparseFrame.length;
    this.outputFrameCount++;
    updateDigest(this.hash, record, decoded ?? undefined);
    const ending = this.lapEnds.get(frameOrdinal + 1);
    if (ending) for (const state of ending) state.rawFrameCount = this.outputFrameCount - state.rawFrameStartCount;
  }
}

function remapLapIndex({ lap, rawByteOffset, rawFrameCount }: LapProgress): DownsampleRecordingRewrite["lapIndexes"][number] {
  if (rawByteOffset < 0 || rawFrameCount <= 0) {
    throw new DownsampleRecordingError("unsupported-format", `Lap ${lap.lapId} boundary not retained`);
  }
  return {
    lapId: lap.lapId,
    expectedRawByteOffset: lap.expectedRawByteOffset,
    expectedRawFrameCount: lap.expectedRawFrameCount,
    rawByteOffset,
    rawFrameCount,
  };
}

/** Paths this rewrite created and must remove if it fails. */
type CreatedOutputs = { raw: string | null; temp: string | null; target: string | null };

async function publishGzip(created: CreatedOutputs, rawPath: string, tempPath: string, outputPath: string): Promise<void> {
  const compressedFd = openSync(tempPath, "wx");
  created.temp = tempPath;
  try {
    await pipeline(createReadStream(rawPath), createGzip(), createWriteStream(tempPath, { fd: compressedFd, autoClose: false }));
    fsyncSync(compressedFd);
  } finally {
    closeSync(compressedFd);
  }
  linkSync(tempPath, outputPath);
  created.target = outputPath;
  unlinkSync(tempPath);
  created.temp = null;
  unlinkSync(rawPath);
  created.raw = null;
}

function removeCreated(path: string | null): void {
  if (path === null) return;
  try {
    unlinkSync(path);
  } catch {}
}

/** Rewrites inspected records through bounded streaming state; temp suffixes are cleanup-contract names. */
export async function rewriteDownsampleRecording(
  input: DownsampleRecordingInput,
  inspection: DownsampleRecordingInspection,
  options: DownsampleRecordingRewriteOptions,
): Promise<DownsampleRecordingRewrite> {
  if (inspection.gameId !== input.gameId) {
    throw new DownsampleRecordingError("unsupported-format", "Inspection game does not match source");
  }

  const rawPath = options.gzip ? `${options.outputPath}.raw.tmp` : options.outputPath;
  const tempPath = `${options.outputPath}.tmp`;
  if (existsSync(options.outputPath) || existsSync(tempPath) || (options.gzip && existsSync(rawPath))) {
    throw new Error(`Downsample output already exists: ${options.outputPath}`);
  }

  let fd: number | null = null;
  const created: CreatedOutputs = { raw: null, temp: null, target: null };
  try {
    fd = openSync(rawPath, "wx");
    created.raw = rawPath;
    const header = encodeMetaFrame(0);
    const formatMarker = encodeSparseCaptureFormatFrame();
    writeAll(fd, header);
    writeAll(fd, formatMarker);

    const rewriter = new DownsampleRewriter(input, inspection, options.targetHz, fd, header.length + formatMarker.length);
    for await (const record of input.records()) rewriter.accept(record);

    if (rewriter.ordinal !== inspection.frameCount) {
      throw new DownsampleRecordingError("unsupported-format", "Source changed after inspection");
    }
    writeAll(fd, encodeMetaFrame(rewriter.outputFrameCount), 0);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;

    if (options.gzip) await publishGzip(created, rawPath, tempPath, options.outputPath);

    return {
      outputPath: options.outputPath,
      sourceFrameCount: inspection.frameCount,
      frameCount: rewriter.outputFrameCount,
      gzip: options.gzip,
      lapIndexes: rewriter.lapProgress.map(remapLapIndex),
      validationDigest: rewriter.hash.digest("hex"),
    };
  } catch (error) {
    if (fd !== null) closeSync(fd);
    removeCreated(created.raw);
    removeCreated(created.temp);
    removeCreated(created.target);
    throw error;
  }
}

async function validateOutputHeader(result: DownsampleRecordingRewrite): Promise<void> {
  const header = Buffer.alloc(12);
  if (!result.gzip) {
    const fd = openSync(result.outputPath, "r");
    try {
      if (readSync(fd, header, 0, header.length, 0) !== header.length) {
        throw new DownsampleRecordingError("unsupported-format", "Output header is truncated");
      }
    } finally {
      closeSync(fd);
    }
  } else {
    let received = 0;
    let stopping = false;
    let iterationFailure: unknown;
    let streamFailure: unknown;
    const source = createReadStream(result.outputPath);
    const gunzip = createGunzip();
    source.on("error", (error) => {
      if (!stopping) streamFailure = error;
    });
    gunzip.on("error", (error) => {
      if (!stopping) streamFailure = error;
    });
    const completion = pipeline(source, gunzip).catch((error: unknown) => {
      if (!stopping) streamFailure = error;
    });
    try {
      for await (const chunk of gunzip) {
        const take = Math.min(header.length - received, chunk.length);
        chunk.copy(header, received, 0, take);
        received += take;
        if (received === header.length) break;
      }
    } catch (error) {
      iterationFailure = error;
    } finally {
      stopping = true;
      source.destroy();
      gunzip.destroy();
    }
    await completion;
    if (streamFailure) throw streamFailure;
    if (iterationFailure) throw iterationFailure;
    if (received !== header.length) {
      throw new DownsampleRecordingError("unsupported-format", "Gzipped output header is truncated");
    }
  }
  if (header.readUInt32LE(0) !== 0xffffffff || header.readUInt32LE(4) !== 4 || header.readUInt32LE(8) !== result.frameCount) {
    throw new DownsampleRecordingError("unsupported-format", "Output header frame count is invalid");
  }
}

export async function validateDownsampleRecording(output: DownsampleRecordingInput, result: DownsampleRecordingRewrite): Promise<void> {
  await validateOutputHeader(result);
  const checked = await inspectDownsampleRecording(output);
  if (checked.frameCount !== result.frameCount) {
    throw new DownsampleRecordingError("unsupported-format", "Output frame count mismatch");
  }
  const hash = createHash("sha256");
  let decoder = createIRacingSourceDecoderState();
  for await (const record of output.records()) {
    if (record.kind === "segment-boundary") {
      updateDigest(hash, record);
      decoder = createIRacingSourceDecoderState();
      continue;
    }
    if (record.kind !== "frame") {
      updateDigest(hash, record);
      continue;
    }
    let decoded: IRacingSourceFrame | undefined;
    if (output.gameId === "iracing") {
      const frame = decodeIRacingSourceFrame(record.frame, decoder);
      if (!frame) {
        throw new DownsampleRecordingError("unsupported-format", "Output iRacing delta chain is invalid");
      }
      decoded = frame;
    }
    updateDigest(hash, record, decoded);
  }
  if (hash.digest("hex") !== result.validationDigest) {
    throw new DownsampleRecordingError("unsupported-format", "Output semantic digest does not match selected source frames");
  }
  for (const index of result.lapIndexes) {
    const lap = checked.laps.find((candidate) => candidate.lapId === index.lapId);
    if (!lap || lap.expectedRawByteOffset !== index.rawByteOffset || lap.expectedRawFrameCount !== index.rawFrameCount) {
      throw new DownsampleRecordingError("unsupported-format", `Remapped lap ${index.lapId} failed validation`);
    }
  }
}
