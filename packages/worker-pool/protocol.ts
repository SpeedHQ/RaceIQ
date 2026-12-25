import type { WorkerJobOutput } from "./job";

export type WorkerMessage = { job: string; input: unknown } | { invalidate: number } | { retire: true } | { close: true };
export type WorkerReply = WorkerJobOutput<unknown> | { error: string };
