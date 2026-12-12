import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { SceneDecoder, SceneDecoders } from "./decoders";

export type DecodeRequest = { seq: number; decoder: keyof SceneDecoders; input: unknown } | { retire: true };
/** `result` is absent when the job failed. */
export type DecodeReply = { seq: number; result?: object };

type DecoderInput<K extends keyof SceneDecoders> = SceneDecoders[K] extends SceneDecoder<infer Input, infer _Result> ? Input : never;
type DecoderResult<K extends keyof SceneDecoders> = SceneDecoders[K] extends SceneDecoder<infer _Input, infer Result> ? Result : never;

interface DecodeWorker {
  worker: Worker;
  pending: Map<number, ReturnType<typeof Promise.withResolvers<object>>>;
}

// The viewer requests up to six assets at once. Each worker may hold its own archive handle and file table,
// and the main server and scene worker keep a core each.
const maxWorkers = Math.max(1, Math.min(4, availableParallelism() - 2));
const pool: DecodeWorker[] = [];
let seq = 0;

function start(): DecodeWorker {
  const compiled = import.meta.dir.startsWith("/$bunfs") || import.meta.dir.includes("~BUN");
  const worker = new Worker(compiled ? "./packages/lap-replay/server/scene-engine/decode-worker.ts" : new URL("./decode-worker.ts", import.meta.url));
  const entry: DecodeWorker = { worker, pending: new Map() };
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
  return entry;
}

/** The least busy worker; a new one starts only while every running worker is busy. */
function idlest(): DecodeWorker {
  let best: DecodeWorker | undefined;
  for (const entry of pool) if (!best || entry.pending.size < best.pending.size) best = entry;
  return best && (!best.pending.size || pool.length >= maxWorkers) ? best : start();
}

/** Run one registered decoder on the worker pool; workers start on demand. Rejects when the decoder throws. */
export function decodeOnPool<K extends keyof SceneDecoders>(decoder: K, input: DecoderInput<K>): Promise<DecoderResult<K>> {
  const { worker, pending } = idlest();
  worker.ref();
  const result = Promise.withResolvers<object>();
  worker.postMessage({ seq: ++seq, decoder, input } satisfies DecodeRequest);
  pending.set(seq, result);
  return result.promise as Promise<DecoderResult<K>>;
}

/** Make every worker release its installed-content handles, so a retired installation is neither read nor held open. */
export function retireDecodeArchives(): void {
  for (const { worker } of pool) worker.postMessage({ retire: true } satisfies DecodeRequest);
}
