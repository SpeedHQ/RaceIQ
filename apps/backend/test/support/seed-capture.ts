import { copyFileSync, readFileSync } from "node:fs";
import { combineRecordingParts } from "@raceiq/backend-core/session-capture/combine-recording-parts";
import {
  decompressIfGzipSync,
  iterateSessionCaptureRecords,
  SESSION_SEGMENT_BOUNDARY,
  SESSION_SEGMENT_CONTEXT,
  SESSION_SEGMENT_CONTEXT_END,
} from "@raceiq/capture-formats/session/framing";
import { convertSeedFramesToSparse } from "@raceiq/tooling-data/data/seed-capture-conversion";

export function* seedCaptureFrames(bytes: Buffer) {
  for (const record of iterateSessionCaptureRecords(bytes)) {
    if (record.kind === "frame") {
      yield record.frameTimeMs === undefined
        ? record.frame
        : { frame: record.frame, frameTimeMs: record.frameTimeMs };
    } else if (record.kind === "segment-boundary") {
      yield SESSION_SEGMENT_BOUNDARY;
    } else if (record.kind === "segment-context") {
      yield SESSION_SEGMENT_CONTEXT;
    } else if (record.kind === "segment-context-end") {
      yield SESSION_SEGMENT_CONTEXT_END;
    }
  }
}

let touristCapture: Promise<{ path: string; cleanup(): void }> | undefined;

async function convertTouristCapture() {
  const recording = await combineRecordingParts([
    "packages/test-fixtures/artifacts/sessions/ac-evo-tourist-2026-10-10.bin.gz.part1",
    "packages/test-fixtures/artifacts/sessions/ac-evo-tourist-2026-10-10.bin.gz.part2",
  ]);
  try {
    const bytes = decompressIfGzipSync(Buffer.from(readFileSync(recording.path)));
    const converted = await convertSeedFramesToSparse("ac-evo", seedCaptureFrames(bytes));
    process.once("exit", () => converted.cleanup());
    return converted;
  } finally {
    recording.cleanup();
  }
}

/** Copies the sparse-converted AC EVO Tourist capture to `destination`; conversion runs once per process. */
export async function copyAcEvoTouristCapture(destination: string): Promise<void> {
  touristCapture ??= convertTouristCapture();
  copyFileSync((await touristCapture).path, destination);
}
