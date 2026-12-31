import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as yieldToWorker } from "node:timers/promises";
import { Effect } from "effect";
import { inspectDownsampleRecording, rewriteDownsampleRecording, type DownsampleLapIndex } from "@raceiq/capture-downsampling";
import { iterateSessionCaptureRecords, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import type { LeaderboardGameId } from "@raceiq/online/contracts/leaderboard";
import type { RecordingFrequencyHz } from "@raceiq/shared/platform/runtime/recording-frequency";
import { withoutPrivateAcEvoData } from "./ac-evo-upload-blanking";
import { withoutPrivateF1Data } from "./f1-upload-blanking";
import { encodeNativeOnlineRecording, OnlineRecordingError } from "./online-recording-codec";
import { createDownsampleRecordingInput } from "./session-downsample";
import { iterateSessionCaptureRecordsFromSource } from "./source-loader";

const UPLOAD_FREQUENCY_HZ: RecordingFrequencyHz = 60;
const WITHOUT_PRIVATE_DATA: Record<LeaderboardGameId, (records: () => AsyncIterable<SessionCaptureRecord>) => AsyncGenerator<SessionCaptureRecord>> = {
  "ac-evo": withoutPrivateAcEvoData,
  "f1-2025": withoutPrivateF1Data,
};
async function* recordsOf(native: Buffer): AsyncGenerator<SessionCaptureRecord> {
  let count = 0;
  for (const record of iterateSessionCaptureRecords(native, 0, { strict: true })) {
    yield record;
    if (++count % 256 === 0) await yieldToWorker();
  }
}

function findLap(native: Buffer, rawFrameCount: number): DownsampleLapIndex {
  let isInContext = false;
  for (const record of iterateSessionCaptureRecords(native, 0, { strict: true })) {
    if (record.kind === "segment-context") isInContext = true;
    else if (record.kind === "segment-context-end") isInContext = false;
    else if (record.kind === "frame" && !isInContext) return { lapId: 1, rawByteOffset: record.offset, rawFrameCount };
  }
  throw new OnlineRecordingError("unsupported_recording_format");
}

/**
 * Turns one lap into the recording that leaves this PC: at most 60 frames a second, without the driver's in-game name,
 * the other cars or a setup. The lap's first, last and finish frames are always kept, so its time does not change.
 * `native` is only read. `lapFrameCount` leaves out context frames before the lap and trailing frames after it.
 */
export function createLapUploadCopy(gameId: LeaderboardGameId, native: Buffer, lapFrameCount: number): Promise<Buffer> {
  const input = createDownsampleRecordingInput(gameId, () => recordsOf(native), [findLap(native, lapFrameCount)]);
  return Effect.runPromise(Effect.acquireUseRelease(
    Effect.tryPromise(() => mkdtemp(join(tmpdir(), "raceiq-lap-upload-"))),
    (directory) => Effect.tryPromise({
      try: async () => {
        const outputPath = join(directory, "lap.bin");
        const inspection = await inspectDownsampleRecording(input);
        await rewriteDownsampleRecording(input, inspection, { targetHz: UPLOAD_FREQUENCY_HZ, outputPath, encoding: "identity" });
        return encodeNativeOnlineRecording(WITHOUT_PRIVATE_DATA[gameId](() =>
          iterateSessionCaptureRecordsFromSource({ gameId, rawFile: outputPath, source: null, carId: "", trackId: "" }, { strict: true })));
      },
      catch: (cause) => cause,
    }),
    (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
  ));
}
