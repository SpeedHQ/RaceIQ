import type { SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import type { GameId, LapWindow, Progress } from "./contract";
class PreparationFailure extends Error {
  readonly code: "FORMAT" | "GAME" | "IO";
  constructor(code: "FORMAT" | "GAME" | "IO", message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

const formatFailure = (message: string) => new PreparationFailure("FORMAT", message);
const gameFailure = (message: string) => new PreparationFailure("GAME", message);

export type DetectedLapWindow = Pick<LapWindow, "lapId" | "lapNumber" | "startByteOffset" | "frameCount">;

/** Host binds parser lifecycle and opaque checkpoint encoding; package owns scan and window policy. */
interface SplitPreparationCodec<State> {
  readonly gameId: GameId;
  readonly appendsDelayedFinishFrame: boolean;
  createState(): State;
  captureCheckpoint?(state: State): Uint8Array | null;
  restoreCheckpoint?(state: State, payload: Uint8Array): State;
  parseFrame?(frame: Uint8Array, state: State): unknown;
  primeFrame?(frame: Uint8Array, state: State): unknown;
}

export interface SplitPreparationInput<State> {
  readonly windows: readonly DetectedLapWindow[];
  readonly source: (signal?: AbortSignal) => AsyncIterable<SessionCaptureRecord>;
  readonly codec: SplitPreparationCodec<State>;
  readonly bootstrapVersion: number;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: Progress) => void;
}

/** True when the window is well formed, starts after the previous one, and belongs to a lap not seen before. */
export function isNextLapWindow(window: DetectedLapWindow, seenLapIds: ReadonlySet<string>, priorOffset: number): boolean {
  return (
    !!window.lapId &&
    !seenLapIds.has(window.lapId) &&
    Number.isSafeInteger(window.startByteOffset) &&
    window.startByteOffset > priorOffset &&
    Number.isSafeInteger(window.frameCount) &&
    window.frameCount >= 1 &&
    Number.isSafeInteger(window.lapNumber) &&
    window.lapNumber >= 0
  );
}

function validateWindows(windows: readonly DetectedLapWindow[]): void {
  const ids = new Set<string>();
  let priorOffset = -1;
  for (const window of windows) {
    if (!isNextLapWindow(window, ids, priorOffset)) throw formatFailure("Lap windows must have unique identities, ordered offsets, and valid frame counts");
    ids.add(window.lapId);
    priorOffset = window.startByteOffset;
  }
}

/** Follows the source up to the last window start, keeping parser state current so each lap can store a checkpoint. */
class WindowScan<State> {
  readonly prepared: LapWindow[];
  frameIndex = 0;
  windowIndex = 0;
  private readonly windows: readonly DetectedLapWindow[];
  private readonly codec: SplitPreparationCodec<State>;
  private readonly bootstrapVersion: number;
  private readonly startFrameIndices: number[] = [];
  private state: State | null;
  private inContext = false;

  constructor({ windows, codec, bootstrapVersion }: SplitPreparationInput<State>) {
    this.windows = windows;
    this.codec = codec;
    this.bootstrapVersion = bootstrapVersion;
    this.prepared = windows.map((window) => ({ ...window, trailingContextFrameCount: codec.appendsDelayedFinishFrame ? 1 : 0 }));
    if (codec.captureCheckpoint && !codec.restoreCheckpoint) throw gameFailure(`Parser checkpoint restore unavailable for ${codec.gameId}`);
    this.state = codec.captureCheckpoint ? codec.createState() : null;
    if (codec.captureCheckpoint && this.state == null) throw gameFailure(`Parser checkpoint state unavailable for ${codec.gameId}`);
  }

  readMarker(record: SessionCaptureRecord): void {
    switch (record.kind) {
      case "segment-context":
        this.inContext = true;
        return;
      case "segment-context-end":
        this.inContext = false;
        return;
      case "segment-boundary":
        this.inContext = false;
        this.resetParser();
        return;
      case "parser-bootstrap":
        this.restoreParser(record);
        this.inContext = false;
    }
  }

  /** Prepare the next window when this frame is its first; true once every window has been reached. */
  reachWindow(offset: number): boolean {
    const window = this.windows[this.windowIndex];
    if (!window || offset < window.startByteOffset) return false;
    if (offset > window.startByteOffset) throw formatFailure(`Lap window ${window.lapId} start is not aligned to a source frame`);
    if (this.windowIndex > 0) this.shareFrameWithPreviousWindow(window);
    this.startFrameIndices[this.windowIndex] = this.frameIndex;
    if (this.codec.captureCheckpoint) {
      const checkpoint = this.codec.captureCheckpoint(this.state!);
      if (!checkpoint?.byteLength) throw gameFailure(`Parser checkpoint unavailable for ${this.codec.gameId} lap ${window.lapId}`);
      this.prepared[this.windowIndex] = { ...this.prepared[this.windowIndex]!, parserCheckpoint: Uint8Array.from(checkpoint) };
    }
    this.windowIndex++;
    return this.windowIndex === this.windows.length;
  }

  parseFrame(frame: Uint8Array): void {
    this.frameIndex++;
    const { codec } = this;
    const advanceState = this.inContext ? codec.parseFrame : (codec.primeFrame ?? codec.parseFrame);
    if (codec.captureCheckpoint && advanceState) {
      try {
        advanceState(frame, this.state!);
      } catch {
        /* malformed native frame must not stop parser-state progression */
      }
    }
  }

  private shareFrameWithPreviousWindow(window: DetectedLapWindow): void {
    const previousIndex = this.windowIndex - 1;
    const previousWindow = this.windows[previousIndex]!;
    const previousEnd = this.startFrameIndices[previousIndex]! + previousWindow.frameCount - 1;
    if (this.frameIndex > previousEnd) return;
    if (this.frameIndex !== previousEnd || previousWindow.frameCount < 2) throw formatFailure(`Lap windows overlap beyond one shared frame at ${window.lapId}`);
    this.prepared[previousIndex] = { ...this.prepared[previousIndex]!, frameCount: previousWindow.frameCount - 1, trailingContextFrameCount: 1 };
  }

  private resetParser(): void {
    if (!this.codec.captureCheckpoint) return;
    this.state = this.codec.createState();
    if (this.state == null) throw gameFailure(`Parser checkpoint state unavailable after segment boundary for ${this.codec.gameId}`);
  }

  private restoreParser(record: Extract<SessionCaptureRecord, { kind: "parser-bootstrap" }>): void {
    if (!this.codec.captureCheckpoint) return;
    if (record.gameId !== this.codec.gameId || record.formatVersion !== this.bootstrapVersion) throw gameFailure("Parser bootstrap does not match split game");
    this.state = this.codec.restoreCheckpoint!(this.state!, record.payload);
  }
}

function preparationFailure(error: unknown): PreparationFailure {
  return new PreparationFailure(error instanceof Error && "code" in error ? "IO" : "FORMAT", error instanceof Error ? error.message : String(error), { cause: error });
}

export async function prepareSplitWindows<State>(input: SplitPreparationInput<State>): Promise<LapWindow[]> {
  const { windows, signal } = input;
  signal?.throwIfAborted();
  validateWindows(windows);
  const scan = new WindowScan(input);
  let records = 0;
  try {
    for await (const record of input.source(signal)) {
      signal?.throwIfAborted();
      input.onProgress?.({
        phase: "scan",
        records: ++records,
        frames: scan.frameIndex + (record.kind === "frame" ? 1 : 0),
        bytes: record.endOffset,
        completedLapArtifacts: 0,
        totalLapArtifacts: windows.length,
      });
      if (record.kind !== "frame") {
        scan.readMarker(record);
        continue;
      }
      if (scan.reachWindow(record.offset)) break;
      scan.parseFrame(record.frame);
    }
  } catch (error) {
    if (error instanceof PreparationFailure || signal?.aborted) throw error;
    throw preparationFailure(error);
  }
  if (scan.windowIndex !== windows.length) throw formatFailure(`Capture ended before parser checkpoint for ${windows[scan.windowIndex]!.lapId}`);
  return scan.prepared;
}
