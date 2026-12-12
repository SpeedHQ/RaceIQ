import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { WorkerSessionRecorder } from "./worker-recorder";

const UNBOUNDED_BYTES = 2 ** 40;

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
    this.activeState = this.makeState();
    this.standby = this.makeState();
    this.standbyPromise = Promise.all([this.activeState.openPromise, this.standby.openPromise]).then(() => this.standby!).catch(error => { this.fail(error); throw error; });
    void this.standbyPromise.catch(() => {});
    this.ready = Promise.all([this.activeState.openPromise, this.standby.openPromise]).then(() => undefined).catch(error => {
      this.fail(error);
      return Promise.allSettled([...this.states].map(state => this.closeState(state, true))).then(() => { throw error; });
    });
    void this.ready.catch(() => {});
  }

  get queuedBytes(): number { return this.queued; }
  get error(): unknown { return this.failure; }
  get standbyReady(): boolean { return !!this.standby?.opened; }
  get standbyOpened(): Promise<PreopenedFileInfo> { return this.standbyPromise.then(state => state.info); }

  appendOwned(bytes: Buffer): void {
    if (this.failure !== undefined) throw this.failure;
    if (this.closing) throw new Error("Writer is closing");
    if (!Buffer.isBuffer(bytes)) throw new TypeError("appendOwned requires a Buffer");
    if (this.queued + bytes.length > this.maxQueued) {
      const error = new Error("Writer queue capacity exceeded"); this.fail(error); throw error;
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
    if (this.closing) throw new Error("Writer is closing");
    if (!this.standby?.opened) throw new Error("Standby file is not ready");
    if (this.retirees.size >= this.maxRetiring) throw new Error("Retiring file limit reached");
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
    if (!this.closing) this.closing = this.closeImpl();
    return this.closing;
  }

  private makeState(): FileState {
    const id = randomUUID();
    const info: PreopenedFileInfo = { id, path: join(this.directory, `${id}.bin`), byteLength: 0 };
    const recorder = new WorkerSessionRecorder("lmu", {
      exclusiveFile: true, preopen: true, headerCountOffset: null, patchCountOnClose: false, syncIntervalMs: 0,
      maxBatchDelayMs: this.delay, maxBatchBytes: UNBOUNDED_BYTES, maxInFlightBytes: UNBOUNDED_BYTES, slowFlushLabel: id,
    });
    const state: FileState = { info, recorder, openPromise: Promise.resolve(), opened: false, queued: 0, writtenBytes: 0, durable: false };
    state.openPromise = recorder.opened.then(() => { state.opened = true; });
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
    if (state.closing) return state.closing;
    state.closing = (async () => {
      let closeSuccessful = false;
      try { await state.recorder.stop({ removeEmpty }); closeSuccessful = true; } catch (error) { this.fail(error); }
      await state.durablePromise;
      const removeFile = removeEmpty && state.info.byteLength === 0;
      if (closeSuccessful && state.durable && state.writtenBytes === state.info.byteLength && !removeFile) {
        try { await this.onClosed?.(state.info); } catch (error) { this.fail(error); }
      }
      this.states.delete(state);
    })();
    return state.closing;
  }

  private fail(error: unknown): void {
    if (this.failure !== undefined) return;
    this.failure = error;
    try { this.onFailure?.(error); } catch {}
  }

  private async closeImpl(): Promise<void> {
    this.closing = Promise.resolve();
    const closing = [...this.states].map(state => this.closeState(state, true));
    await this.ready.catch(() => {});
    await Promise.allSettled(closing);
    await this.standbyPromise.catch(() => {});
    await Promise.allSettled([...this.retirees]);
    if (this.failure !== undefined) throw this.failure;
  }
}
