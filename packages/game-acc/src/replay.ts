import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { parseAccBuffers } from "./parser";
import { accCarId, accTrackId, readAccCarModel, readAccTrackName } from "./native-identity";
import type { GameIngestPort } from "@raceiq/game-sdk/games/host-ports";

/**
 * Replay a recorded ACC telemetry file.
 *
 * Reads V2 frames and feeds them through the parser → pipeline.
 * Uses packet TimestampMS for real-time pacing.
 *
 * @param filePath Path to the .bin or .bin.gz recording file
 * @param options.speed Playback speed multiplier (default 1.0 = real-time)
 * @param options.loop Whether to loop the recording (default false)
 * @returns A stop function to cancel playback
 */
export async function replayRecording(
  filePath: string,
  ingest: Pick<GameIngestPort, "processPacket">,
  options: { speed?: number; loop?: boolean } = {}
): Promise<{ stop: () => void; frameCount: number }> {
  const speed = options.speed ?? 1.0;
  const loop = options.loop ?? false;

  const frames = readKunosFrames("acc", filePath);
  if (frames.length === 0) throw new Error(`Recording file has no frames: ${filePath}`);

  // Resolve native numeric IDs from first frame's static data for packet identity.
  const firstStatic = frames[0].staticData;
  const carModel = readAccCarModel(firstStatic);
  const trackName = readAccTrackName(firstStatic);
  const carId = accCarId(carModel);
  const trackId = accTrackId(trackName);
  const overrides = { carId, trackId };
  console.log(`[ACC Replay] Playing ${filePath} — ${frames.length} frames at ${speed}x (car: ${carModel} → ${carId}, track: ${trackName} → ${trackId})`);

  let cancelled = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  /** Play the recording once; false when playback was cancelled before the last frame. */
  async function playOnce(): Promise<boolean> {
    let firstTimestamp: number | null = null;
    let playbackStart = Date.now();

    for (const frame of frames) {
      if (cancelled) return false;

      const packet = parseAccBuffers(frame.physics, frame.graphics, frame.staticData, overrides);
      if (!packet) continue;

      if (firstTimestamp === null) {
        firstTimestamp = packet.TimestampMS;
        playbackStart = Date.now();
      }

      const recordedElapsed = packet.TimestampMS - firstTimestamp;
      const targetElapsed = recordedElapsed / speed;
      const actualElapsed = Date.now() - playbackStart;
      const delay = targetElapsed - actualElapsed;

      if (delay > 1) {
        await new Promise<void>((resolve) => {
          timeoutId = setTimeout(resolve, delay);
        });
        if (cancelled) return false;
      }

      await ingest.processPacket(packet);
    }
    return true;
  }

  async function playFrames(): Promise<void> {
    do {
      if (!(await playOnce())) return;
    } while (loop && !cancelled);

    console.log("[ACC Replay] Playback complete");
  }

  playFrames();

  return {
    stop: () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
      console.log("[ACC Replay] Stopped");
    },
    frameCount: frames.length,
  };
}
