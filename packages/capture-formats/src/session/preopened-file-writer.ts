import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Cause, Data, Effect, Exit } from "effect";
import { syncCreatedDirectories } from "./durable-directory";
import { WorkerSessionRecorder } from "./worker-recorder";

const UNBOUNDED_BYTES = 2 ** 40;

class WriterQueueCapacityExceeded extends Data.TaggedError("WriterQueueCapacityExceeded")<{ readonly message: string }> {
  constructor() { super({ message: "Writer queue capacity exceeded" }); }
}
class WriterClosed extends Data.TaggedError("WriterClosed")<{ readonly message: string }> {
  constructor() { super({ message: "Writer is closing" }); }
}
class StandbyNotReady extends Data.TaggedError("StandbyNotReady")<{ readonly message: string }> {
  constructor() { super({ message: "Standby file is not ready" }); }
}
class RetiringLimitReached extends Data.TaggedError("RetiringLimitReached")<{ readonly message: string }> {
  constructor() { super({ message: "Retiring file limit reached" }); }
}

class RecorderOperationFailed extends Data.TaggedError("RecorderOperationFailed")<{ readonly cause: unknown }> {}

async function createDurableDirectory(directory: string): Promise<void> {
  const firstCreated = mkdirSync(directory, { recursive: true });
  if (firstCreated !== undefined) await syncCreatedDirectories(directory, firstCreated);
}

const originalError = (error: unknown): unknown => error instanceof RecorderOperationFailed ? error.cause : error;

const attempt = <A>(thunk: () => PromiseLike<A>): Effect.Effect<A, RecorderOperationFailed> =>
  Effect.tryPromise({ try: thunk, catch: cause => new RecorderOperationFailed({ cause }) });

const runEdge = async <A, E>(effect: Effect.Effect<A, E>): Promise<A> => {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) return exit.value;
  throw originalError(Cause.squash(exit.cause));
};

export interface PreopenedFileInfo { id: string; path: string; byteLength: number }
export interface PreopenedFileWriterOptions {
  maxRetiringFiles?: number;
  maxQueuedBytes?: number;
  maxBatchBytes?: number;
  maxBatchDelayMs?: number;
  onClosed?: (info: PreopenedFileInfo) => void | Promise<void>;
  onFailure?: (error: unknown) => void;
  onWritten?: (info: PreopenedFileInfo, bytes: number, durationMs: number) => void;
  onDurable?: (info: PreopenedFileInfo) => void | Promise<void>;
}
type FileState = {
  info: PreopenedFileInfo;
  recorder: WorkerSessionRecorder;
  openPromise: Promise<void>;
  opened: boolean;
  queued: number;
  writtenBytes: number;
  durable: boolean;
  durablePromise?: Promise<void>;
  enqueuedAt?: number;
  closing?: Promise<void>;
};

/** Low-latency bounded writer backed by an active and pre-opened standby file; file I/O runs on per-file writer threads. */
export class PreopenedFileWriter {
  readonly ready: Promise<void>;
  get active(): PreopenedFileInfo { return this.activeState.info; }
  private activeState: FileState;
  private standby?: FileState;
  private standbyPromise: Promise<FileState>;
  private readonly retirees = new Set<Promise<void>>();
  private readonly states = new Set<FileState>();
  private readonly progressWaiters = new Set<() => void>();
  private readonly maxQueued: number;
  private readonly maxRetiring: number;
  private readonly maxBatch: number;
  private readonly delay: number;
  private readonly onClosed?: PreopenedFileWriterOptions["onClosed"];
  private readonly onFailure?: PreopenedFileWriterOptions["onFailure"];
  private readonly onWritten?: PreopenedFileWriterOptions["onWritten"];
  private readonly onDurable?: PreopenedFileWriterOptions["onDurable"];
  private queued = 0;
  private failure?: unknown;
  private closing?: Promise<void>;
  private readonly directory: string;

  constructor(directory: string, options: PreopenedFileWriterOptions = {}) {
    this.directory = directory;
    this.maxQueued = options.maxQueuedBytes ?? 16 * 1024 * 1024;
    this.maxRetiring = options.maxRetiringFiles ?? 4;
    this.maxBatch = options.maxBatchBytes ?? 64 * 1024;
    this.delay = options.maxBatchDelayMs ?? 8;
    this.onClosed = options.onClosed;
    this.onFailure = options.onFailure;
    this.onWritten = options.onWritten;
    this.onDurable = options.onDurable;
    if (![this.maxQueued, this.maxRetiring, this.maxBatch].every(Number.isSafeInteger) || this.maxQueued < 1 || this.maxRetiring < 1 || this.maxBatch < 1 || !Number.isFinite(this.delay) || this.delay < 0) throw new RangeError("Invalid writer limits");
    // Created before the writer threads start: whichever thread created it would sync it only when its own file closes.
    const directoryDurable = createDurableDirectory(directory);
    void directoryDurable.catch(() => {});
    this.activeState = this.makeState();
    this.standby = this.makeState();
    const bothOpen = Effect.all([attempt(() => this.activeState.openPromise), attempt(() => this.standby!.openPromise)], { concurrency: "unbounded" });
    this.standbyPromise = runEdge(bothOpen.pipe(
      Effect.as(this.standby),
      Effect.tapError(error => Effect.sync(() => this.fail(originalError(error)))),
    ));
    void this.standbyPromise.catch(() => {});
    this.ready = runEdge(Effect.all([bothOpen, attempt(() => directoryDurable)], { concurrency: "unbounded" }).pipe(
      Effect.asVoid,
      Effect.catch(error => Effect.gen({ self: this }, function* () {
        this.fail(originalError(error));
        yield* Effect.forEach([...this.states], state => Effect.promise(() => this.closeState(state, true)), { concurrency: "unbounded" });
        return yield* error;
      })),
    ));
    void this.ready.catch(() => {});
  }

  get queuedBytes(): number { return this.queued; }
  get error(): unknown { return this.failure; }
  get standbyReady(): boolean { return !!this.standby?.opened; }
  get standbyOpened(): Promise<PreopenedFileInfo> { return this.standbyPromise.then(state => state.info); }

  /** Bytes of an open file that are confirmed written, without queued ones; null once the file is released. */
  writtenBytes(id: string): number | null {
    for (const state of this.states) if (state.info.id === id) return state.writtenBytes;
    return null;
  }

  appendOwned(bytes: Buffer): void {
    if (this.failure !== undefined) throw this.failure;
    if (this.closing) throw new WriterClosed();
    if (!Buffer.isBuffer(bytes)) throw new TypeError("appendOwned requires a Buffer");
    if (this.queued + bytes.length > this.maxQueued) {
      const error = new WriterQueueCapacityExceeded(); this.fail(error); throw error;
    }
    if (bytes.length === 0) return;
    const state = this.activeState;
    if (state.queued === 0) state.enqueuedAt = performance.now();
    state.recorder.writeRawCaptureBytes(bytes);
    state.queued += bytes.length;
    state.info.byteLength += bytes.length;
    this.queued += bytes.length;
    if (this.delay === 0 || state.queued >= this.maxBatch) state.recorder.flush();
  }

  rotate(): { previous: PreopenedFileInfo; current: PreopenedFileInfo } {
    if (this.failure !== undefined) throw this.failure;
    if (this.closing) throw new WriterClosed();
    if (!this.standby?.opened) throw new StandbyNotReady();
    if (this.retirees.size >= this.maxRetiring) throw new RetiringLimitReached();
    const previous = this.activeState;
    this.activeState = this.standby;
    this.standby = undefined;
    this.retire(previous);
    const replenishing = this.makeState();
    this.standbyPromise = replenishing.openPromise.then(() => {
      if (!this.closing && this.failure === undefined) this.standby = replenishing;
      else void this.closeState(replenishing, true);
      return replenishing;
    });
    void this.standbyPromise.catch(error => this.fail(error));
    return { previous: previous.info, current: this.activeState.info };
  }

  flush(): void { this.activeState.recorder.flush(); }

  async drainQueued(): Promise<void> {
    while (this.queued > 0) {
      if (this.failure !== undefined) throw this.failure;
      for (const state of this.states) state.recorder.flush();
      const { promise, resolve } = Promise.withResolvers<void>();
      this.progressWaiters.add(resolve);
      await promise;
    }
    if (this.failure !== undefined) throw this.failure;
  }

  close(): Promise<void> {
    if (!this.closing) this.closing = runEdge(this.closeEffect());
    return this.closing;
  }

  private makeState(): FileState {
    const id = randomUUID();
    const info: PreopenedFileInfo = { id, path: join(this.directory, `${id}.bin`), byteLength: 0 };
    // Raw bytes bypass the sparse encoder, so its game id never reaches the file.
    const recorder = new WorkerSessionRecorder(undefined, {
      exclusiveFile: true, preopen: true, headerCountOffset: null, patchCountOnClose: false, syncIntervalMs: 0,
      maxBatchDelayMs: this.delay, maxBatchBytes: UNBOUNDED_BYTES, maxInFlightBytes: UNBOUNDED_BYTES, slowFlushLabel: id,
    });
    const state: FileState = { info, recorder, openPromise: Promise.resolve(), opened: false, queued: 0, writtenBytes: 0, durable: false };
    state.openPromise = runEdge(attempt(() => recorder.opened).pipe(Effect.andThen(() => Effect.sync(() => { state.opened = true; }))));
    void state.openPromise.catch(() => {});
    recorder.onWrittenAcknowledgement(acknowledgement => {
      const bytes = acknowledgement.sourceByteLength - state.writtenBytes;
      if (bytes > 0) {
        state.writtenBytes = acknowledgement.sourceByteLength;
        state.queued -= bytes;
        this.queued -= bytes;
        const durationMs = Math.max(0, performance.now() - (state.enqueuedAt ?? performance.now()));
        if (state.queued === 0) state.enqueuedAt = undefined;
        try { this.onWritten?.(info, bytes, durationMs); } catch (error) { this.fail(error); }
      }
      this.notifyProgress();
    });
    recorder.onDurableAcknowledgement(() => {
      if (state.durable) return;
      state.durable = true;
      state.durablePromise = (async () => {
        try { await this.onDurable?.(info); } catch (error) { this.fail(error); }
      })();
    });
    recorder.onFailure(error => { this.fail(error); this.notifyProgress(); });
    recorder.start(info.path);
    this.states.add(state);
    return state;
  }

  private notifyProgress(): void {
    const waiters = [...this.progressWaiters];
    this.progressWaiters.clear();
    for (const resolve of waiters) resolve();
  }

  private retire(state: FileState): void {
    const task = this.closeState(state, false);
    this.retirees.add(task);
    void task.finally(() => this.retirees.delete(task)).catch(() => {});
  }

  private closeState(state: FileState, removeEmpty: boolean): Promise<void> {
    state.closing ??= runEdge(this.closeStateEffect(state, removeEmpty));
    return state.closing;
  }

  private closeStateEffect(state: FileState, removeEmpty: boolean): Effect.Effect<void> {
    const report = Effect.catch((error: RecorderOperationFailed) => Effect.sync(() => this.fail(error.cause)));
    const onClosed = this.onClosed;
    return Effect.gen({ self: this }, function* () {
      let closeSuccessful = false;
      yield* attempt(() => state.recorder.stop({ removeEmpty })).pipe(
        Effect.andThen(() => Effect.sync(() => { closeSuccessful = true; })),
        report,
      );
      yield* Effect.promise(async () => { await state.durablePromise; });
      const removeFile = removeEmpty && state.info.byteLength === 0;
      if (closeSuccessful && state.durable && state.writtenBytes === state.info.byteLength && !removeFile) {
        yield* attempt(async () => { await onClosed?.(state.info); }).pipe(report);
      }
    }).pipe(Effect.ensuring(Effect.sync(() => { this.states.delete(state); })));
  }

  private fail(error: unknown): void {
    if (this.failure !== undefined) return;
    this.failure = error;
    try { this.onFailure?.(error); } catch {}
  }

  private closeEffect(): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      this.closing = Promise.resolve();
      const closing = [...this.states].map(state => this.closeState(state, true));
      yield* Effect.promise(() => this.ready.catch(() => {}));
      yield* Effect.promise(() => Promise.allSettled(closing));
      yield* Effect.promise(() => this.standbyPromise.catch(() => {}));
      yield* Effect.promise(() => Promise.allSettled([...this.retirees]));
      if (this.failure !== undefined) return yield* Effect.fail(this.failure);
    });
  }
}
