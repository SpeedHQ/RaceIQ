import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { onLapCacheInvalidated } from "@raceiq/backend-core/db/telemetry-replay-storage";
import type { SceneDecoder } from "./scene-decoder";

export type DecodeRequest = { seq: number; decoder: string; input: unknown } | { retire: true } | { invalidate: number };
/** `result` is absent when the job failed. */
export type DecodeReply = { seq: number; result?: object };


/** Long background jobs get their own worker so they never queue ahead of requests a page is waiting on. */
export type DecodeLane = "interactive" | "background";

interface DecodeWorker {
  worker: Worker;
  lane: DecodeLane;
  pending: Map<number, ReturnType<typeof Promise.withResolvers<object>>>;
}

// The viewer requests up to six assets at once. Each worker may hold its own archive handle and file table,
// and the main server and scene worker keep a core each.
const maxWorkers: Record<DecodeLane, number> = { interactive: Math.max(1, Math.min(4, availableParallelism() - 2)), background: 1 };
const pool: DecodeWorker[] = [];
let seq = 0;
let inlineDecoders: Record<string, SceneDecoder<any, object>> | null = null;
let stopInvalidationRelay: (() => void) | undefined;

function relayInvalidations(): void {
  stopInvalidationRelay ??= onLapCacheInvalidated((id) => {
    for (const { worker } of pool) worker.postMessage({ invalidate: id } satisfies DecodeRequest);
  });
}

/** Test seam: run jobs on the calling thread with the given decoders, so tests can use the main-thread telemetry cache. `null` restores the pool. */
export function runDecodeJobsInline(decoders: Record<string, SceneDecoder<any, object>> | null): void {
  inlineDecoders = decoders;
}

function start(lane: DecodeLane): DecodeWorker {
  const compiled = import.meta.dir.startsWith("/$bunfs") || import.meta.dir.includes("~BUN");
  const worker = new Worker(compiled ? "./packages/lap-replay/server/scene-engine/decode-worker.ts" : new URL("./decode-worker.ts", import.meta.url));
  const entry: DecodeWorker = { worker, lane, pending: new Map() };
  function closed(reason: Error) {
    const index = pool.indexOf(entry);
    if (index !== -1) pool.splice(index, 1);
    for (const request of entry.pending.values()) request.reject(reason);
    entry.pending.clear();
  }
  worker.once("error", closed);
  worker.once("exit", () => closed(new Error("Scene decode worker exited")));
  worker.on("message", ({ seq, result }: DecodeReply) => {
    const request = entry.pending.get(seq);
    if (!request) return;
    entry.pending.delete(seq);
    if (result) request.resolve(result);
    else request.reject(new Error("Scene decode failed"));
    if (!entry.pending.size) worker.unref();
  });
  pool.push(entry);
  relayInvalidations();
  return entry;
}

/** The lane's least busy worker; a new one starts only while every running worker of the lane is busy. */
function idlest(lane: DecodeLane): DecodeWorker {
  let best: DecodeWorker | undefined;
  let running = 0;
  for (const entry of pool) {
    if (entry.lane !== lane) continue;
    running++;
    if (!best || entry.pending.size < best.pending.size) best = entry;
  }
  return best && (!best.pending.size || running >= maxWorkers[lane]) ? best : start(lane);
}

/** Run one registered decoder on the worker pool; workers start on demand. Rejects when the decoder throws. */
export function decodeOnPool<Input, Result extends object>(decoder: string, input: Input, lane: DecodeLane = "interactive"): Promise<Result> {
  if (inlineDecoders) return Promise.resolve(inlineDecoders[decoder]!.decode(input)) as Promise<Result>;
  const { worker, pending } = idlest(lane);
  worker.ref();
  const result = Promise.withResolvers<object>();
  worker.postMessage({ seq: ++seq, decoder, input } satisfies DecodeRequest);
  pending.set(seq, result);
  return result.promise as Promise<Result>;
}

/** Make every worker release its installed-content handles, so a retired installation is neither read nor held open. */
export function retireDecodeArchives(): void {
  for (const { worker } of pool) worker.postMessage({ retire: true } satisfies DecodeRequest);
}
