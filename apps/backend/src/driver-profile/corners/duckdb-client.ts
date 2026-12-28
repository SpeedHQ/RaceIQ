import { Worker } from "node:worker_threads";
import { Data, Effect } from "effect";
import { IS_COMPILED } from "@raceiq/runtime-config/paths";
import type { CornerQueryReply, CornerWorkerReply, CornerWorkerRequest } from "./duckdb-protocol";
import { cornerFrameBuffers, type CornerFrameColumns } from "./frames";
import type { CornerQueryLap } from "./query-sql";
import { cornerStoreRoot } from "./store";

const IDLE_CLOSE_MS = 120_000;

/** The native DuckDB library did not load. Remembered until the process restarts. */
export class CornerAnalyticsUnavailable extends Data.TaggedError("CornerAnalyticsUnavailable")<{ readonly message: string }> {}

class CornerAnalyticsFailed extends Data.TaggedError("CornerAnalyticsFailed")<{ readonly message: string }> {}

type AnalyticsError = CornerAnalyticsUnavailable | CornerAnalyticsFailed;

/** One Parquet file in the making. Frames that are not written are discarded. */
interface CornerExportWriter {
  append(frames: CornerFrameColumns): Effect.Effect<void, CornerAnalyticsFailed>;
  write(path: string): Effect.Effect<void, CornerAnalyticsFailed>;
}

export interface CornerAnalytics {
  unavailable(): CornerAnalyticsUnavailable | null;
  readonly open: Effect.Effect<void, CornerAnalyticsUnavailable>;
  /** Only one export may be open at a time; queries may run between its batches. */
  withExport<A, E>(use: (writer: CornerExportWriter) => Effect.Effect<A, E>): Effect.Effect<A, E | CornerAnalyticsUnavailable>;
  query(files: readonly string[], laps: readonly CornerQueryLap[]): Effect.Effect<CornerQueryReply, AnalyticsError>;
  close(): Promise<void>;
}

interface Link {
  readonly worker: Worker;
  /** Replies arrive in request order. */
  readonly pending: PromiseWithResolvers<CornerWorkerReply>[];
  opened: Promise<unknown>;
  failure: Error | null;
  exporting: boolean;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
}

// DuckDB's native addon is loaded only inside this worker, so a machine that
// cannot initialise it loses corner analysis instead of the whole server.
function startCornerWorker(): Worker {
  return new Worker(IS_COMPILED ? "./apps/backend/src/driver-profile/corners/duckdb-worker.ts" : new URL("./duckdb-worker.ts", import.meta.url));
}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function createCornerAnalytics(createWorker: () => Worker = startCornerWorker): CornerAnalytics {
  let link: Link | null = null;
  let unavailable: CornerAnalyticsUnavailable | null = null;

  function dispose(entry: Link, error: Error): void {
    if (entry.failure) return;
    entry.failure = error;
    clearTimeout(entry.idleTimer);
    if (link === entry) link = null;
    for (const pending of entry.pending.splice(0)) pending.reject(error);
    void entry.worker.terminate();
  }

  function rest(entry: Link): void {
    clearTimeout(entry.idleTimer);
    if (entry.pending.length > 0 || entry.exporting || entry.failure) return;
    entry.worker.unref();
    entry.idleTimer = setTimeout(() => void shut(entry), IDLE_CLOSE_MS);
    entry.idleTimer.unref();
  }

  function settle(entry: Link, reply: CornerWorkerReply): void {
    const pending = entry.pending.shift();
    if (reply.type === "error") pending?.reject(new Error(reply.message));
    else pending?.resolve(reply);
    rest(entry);
  }

  function request(entry: Link, message: CornerWorkerRequest, transfer: ArrayBuffer[] = []): Promise<CornerWorkerReply> {
    if (entry.failure) return Promise.reject(entry.failure);
    clearTimeout(entry.idleTimer);
    const pending = Promise.withResolvers<CornerWorkerReply>();
    entry.pending.push(pending);
    entry.worker.ref();
    entry.worker.postMessage(message, transfer);
    return pending.promise;
  }

  function start(): Link {
    const worker = createWorker();
    const entry: Link = { worker, pending: [], opened: Promise.resolve(), failure: null, exporting: false, idleTimer: undefined };
    worker.on("message", (reply: CornerWorkerReply) => settle(entry, reply));
    worker.on("messageerror", () => dispose(entry, new Error("Corner analysis worker sent an unreadable reply")));
    worker.on("error", (error) => dispose(entry, new Error(`Corner analysis worker failed: ${messageOf(error)}`)));
    worker.on("exit", (code) => dispose(entry, new Error(`Corner analysis worker exited (${code})`)));
    entry.opened = request(entry, { type: "open", root: cornerStoreRoot() });
    return entry;
  }

  async function connect(): Promise<Link> {
    if (unavailable) throw unavailable;
    let entry = link;
    try {
      entry = link ??= start();
      await entry.opened;
      return entry;
    } catch (cause) {
      unavailable ??= new CornerAnalyticsUnavailable({ message: messageOf(cause) });
      if (entry) dispose(entry, unavailable);
      throw unavailable;
    }
  }

  /** Lets DuckDB close first; a terminated worker cannot. */
  async function shut(entry: Link): Promise<void> {
    if (link === entry) link = null;
    await request(entry, { type: "close" }).catch(() => {});
    dispose(entry, new Error("Corner analysis was closed"));
  }

  const connected = Effect.tryPromise({ try: connect, catch: (cause) => cause as CornerAnalyticsUnavailable });
  const ask = (entry: Link, message: CornerWorkerRequest, transfer?: ArrayBuffer[]) => Effect.tryPromise({
    try: () => request(entry, message, transfer),
    catch: (cause) => new CornerAnalyticsFailed({ message: messageOf(cause) }),
  });

  return {
    unavailable: () => unavailable,
    open: Effect.asVoid(connected),
    withExport: (use) => Effect.acquireUseRelease(
      connected.pipe(Effect.tap((entry) => Effect.sync(() => {
        entry.exporting = true;
        clearTimeout(entry.idleTimer);
      }))),
      (entry) => use({
        append: (frames) => Effect.asVoid(ask(entry, { type: "append", frames }, cornerFrameBuffers(frames))),
        write: (path) => Effect.asVoid(ask(entry, { type: "write", path })),
      }),
      (entry) => Effect.sync(() => { entry.exporting = false; }).pipe(
        Effect.andThen(ask(entry, { type: "discard" })),
        Effect.ignore,
      ),
    ),
    query: (files, laps) => connected.pipe(
      Effect.flatMap((entry) => ask(entry, { type: "query", files, laps })),
      Effect.flatMap((reply) => reply.type === "result" || reply.type === "unreadable"
        ? Effect.succeed(reply)
        : Effect.fail(new CornerAnalyticsFailed({ message: `Unexpected corner analysis reply: ${reply.type}` }))),
    ),
    async close() {
      if (link) await shut(link);
    },
  };
}
