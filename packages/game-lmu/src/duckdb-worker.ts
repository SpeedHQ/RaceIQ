import type { RecordingFrequencyHz } from "@raceiq/shared/platform/runtime/recording-frequency";
import { previewLMUDuckDB, readLMUDuckDBFrames, type LMUDuckDBPreview } from "./import-duckdb";

export type DuckDBWorkerRequest =
  | { type: "preview"; path: string; frequencyHz: RecordingFrequencyHz }
  | { type: "frames"; path: string; frequencyHz: RecordingFrequencyHz }
  | { type: "next" };

export type DuckDBWorkerMessage =
  | { type: "preview"; preview: LMUDuckDBPreview }
  | { type: "frames"; frames: Uint8Array[]; done: boolean }
  | { type: "error"; message: string };

const FRAMES_PER_BATCH = 256;

interface DuckDBWorkerScope {
  onmessage: ((event: MessageEvent<DuckDBWorkerRequest>) => void) | null;
  postMessage(message: DuckDBWorkerMessage): void;
}
const scope = self as unknown as DuckDBWorkerScope;
let frames: AsyncGenerator<Buffer> | null = null;

async function sendNextBatch(): Promise<void> {
  if (!frames) throw new Error("No frame stream is open");
  const batch: Uint8Array[] = [];
  while (batch.length < FRAMES_PER_BATCH) {
    const next = await frames.next();
    if (next.done) {
      scope.postMessage({ type: "frames", frames: batch, done: true });
      return;
    }
    batch.push(next.value);
  }
  scope.postMessage({ type: "frames", frames: batch, done: false });
}

async function handle(request: DuckDBWorkerRequest): Promise<void> {
  switch (request.type) {
    case "preview":
      scope.postMessage({ type: "preview", preview: await previewLMUDuckDB(request.path, request.frequencyHz) });
      return;
    case "frames":
      frames = readLMUDuckDBFrames(request.path, request.frequencyHz);
      await sendNextBatch();
      return;
    case "next":
      await sendNextBatch();
      return;
  }
}

scope.onmessage = (event) => {
  handle(event.data).catch((error: unknown) => {
    scope.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
  });
};
