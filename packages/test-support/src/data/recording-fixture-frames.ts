import { dumpSourceFramesAsync } from "./dump-source-frames";
import {
  recordingFixtureCaptureFrames, recordingFixtureCompressedBytes, type RecordingFixtureIndex,
} from "./recording-fixture";

export async function* recordingFixtureFrames(path: string, index: RecordingFixtureIndex) {
  if (index.version !== 3) {
    yield* recordingFixtureCaptureFrames(path, index);
    return;
  }
  let frameCount = 0;
  for await (const record of dumpSourceFramesAsync(index.gameId, recordingFixtureCompressedBytes(path, index))) {
    if (record.kind !== "frame") throw new Error(`Unexpected ${record.kind} in fixture: ${path}`);
    frameCount++;
    yield record;
  }
  if (frameCount !== index.frameCount) throw new Error(`Frame count mismatch in fixture: ${path}`);
}
