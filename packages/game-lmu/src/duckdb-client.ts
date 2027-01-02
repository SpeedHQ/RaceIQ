import { getRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";
import type { LMUDuckDBPreview } from "./import-duckdb";
import type { DuckDBWorkerMessage, DuckDBWorkerRequest } from "./duckdb-worker";

// DuckDB's native addon is loaded only inside this worker, so a machine that
// cannot initialise the DLL fails the LMU import instead of crashing the server.
function startWorker(): Worker {
  // Compiled entrypoints live at the executable's virtual root, not beside
  // this module (Bun flattens import.meta.url while bundling).
  const compiled = import.meta.dir.startsWith("/$bunfs") || import.meta.dir.includes("~BUN");
  return new Worker(
    compiled ? "./packages/game-lmu/src/duckdb-worker.ts" : new URL("./duckdb-worker.ts", import.meta.url),
    { type: "module" },
  );
}

function request(worker: Worker, message: DuckDBWorkerRequest): Promise<DuckDBWorkerMessage> {
  const { promise, resolve, reject } = Promise.withResolvers<DuckDBWorkerMessage>();
  worker.onmessage = (event: MessageEvent<DuckDBWorkerMessage>) => {
    if (event.data.type === "error") reject(new Error(event.data.message));
    else resolve(event.data);
  };
  worker.onerror = (event: ErrorEvent) => {
    event.preventDefault();
    console.error(`[LMU DuckDB] Native reader failed to load: ${event.message}`);
    reject(new Error(`LMU DuckDB reader failed to start: ${event.message}`));
  };
  worker.onmessageerror = () => reject(new Error("LMU DuckDB reader sent an unreadable response"));
  worker.postMessage(message);
  return promise;
}

export async function previewLMUDuckDB(path: string): Promise<LMUDuckDBPreview> {
  const worker = startWorker();
  try {
    const response = await request(worker, { type: "preview", path, frequencyHz: getRecordingFrequencyHz() });
    if (response.type !== "preview") throw new Error(`Unexpected LMU DuckDB reader response: ${response.type}`);
    return response.preview;
  } finally {
    worker.terminate();
  }
}

export async function* readLMUDuckDBFrames(path: string): AsyncGenerator<Buffer> {
  const worker = startWorker();
  try {
    let response = await request(worker, { type: "frames", path, frequencyHz: getRecordingFrequencyHz() });
    while (true) {
      if (response.type !== "frames") throw new Error(`Unexpected LMU DuckDB reader response: ${response.type}`);
      const pending = response.done ? null : request(worker, { type: "next" });
      pending?.catch(() => {});
      for (const frame of response.frames) yield Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength);
      if (!pending) return;
      response = await pending;
    }
  } finally {
    worker.terminate();
  }
}
