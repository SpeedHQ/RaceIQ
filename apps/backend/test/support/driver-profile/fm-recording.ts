import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { insertSession, updateSessionRawFile } from "@raceiq/backend-core/db/session-queries";
import { SparseSessionRecorder } from "@raceiq/capture-formats/session/sparse-recorder";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";

const FRAMES_PER_SECOND = 30;

export interface RecordedFmLap {
  frames: number;
  /** Frames at the start of the lap with no pedal input; the rest are full throttle. */
  coastFrames: number;
  /** Replaces channels of single frames; anything left out keeps the value above. */
  frame?(index: number): Partial<FmFrameChannels>;
  /** Canonical car position per frame; without it the car drives straight on. */
  path?: readonly Point[];
}

interface FmFrameChannels {
  speed: number;
  distance: number;
  /** Raw game values: pedals 0 to 255, steering -127 to 127. */
  throttle: number;
  brake: number;
  steer: number;
  x: number;
  z: number;
}

function pathPosition(position?: Point): Partial<FmFrameChannels> {
  return position ? { x: position.x, z: -position.z } : {};
}

function fmFrame(lapNumber: number, index: number, pedal: number, channels: Partial<FmFrameChannels> = {}): Buffer {
  const frame = Buffer.alloc(331);
  const seconds = index / FRAMES_PER_SECOND;
  const { speed = 25, distance = 25 * seconds, throttle = pedal, brake = 0, steer = 0, x = 0, z = 25 * seconds } = channels;
  frame.writeInt32LE(1, 0);
  frame.writeUInt32LE(Math.round((lapNumber * 100 + seconds) * 1000), 4);
  frame.writeFloatLE(8000, 8);
  frame.writeFloatLE(900, 12);
  frame.writeFloatLE(5000, 16);
  frame.writeFloatLE(25, 40);
  frame.writeInt32LE(1, 212);
  frame.writeFloatLE(x, 232);
  frame.writeFloatLE(z, 240);
  frame.writeFloatLE(speed, 244);
  frame.writeFloatLE(distance, 280);
  frame.writeFloatLE(seconds, 292);
  frame.writeFloatLE(lapNumber * 100 + seconds, 296);
  frame.writeUInt16LE(lapNumber, 300);
  frame.writeUInt8(throttle, 303);
  frame.writeUInt8(brake, 304);
  frame.writeUInt8(3, 307);
  frame.writeInt8(steer, 308);
  frame.writeInt32LE(2, 327);
  return frame;
}

/** Writes a real raw capture and its database rows, so any thread can decode the laps. */
export async function recordFmSession(laps: readonly RecordedFmLap[], trackId = "2"): Promise<{ sessionId: number; lapIds: number[]; rawFile: string }> {
  const directory = join(resolveDataDir(), "sessions");
  mkdirSync(directory, { recursive: true });
  const rawFile = join(directory, `driver-profile-${randomUUID()}.bin`);
  const recorder = new SparseSessionRecorder("fm-2023");
  recorder.start(rawFile);
  recorder.writeMetaFrame();
  const offsets: number[] = [];
  for (const [lapIndex, lap] of laps.entries()) {
    offsets.push(recorder.getCurrentByteOffset());
    for (let index = 0; index < lap.frames; index++) {
      recorder.writeRecord(fmFrame(lapIndex + 1, index, index < lap.coastFrames ? 0 : 255, { ...pathPosition(lap.path?.[index]), ...lap.frame?.(index) }));
    }
  }
  await recorder.stop();

  const sessionId = await insertSession("1", trackId, "fm-2023");
  await updateSessionRawFile(sessionId, rawFile, "test");
  const lapIds: number[] = [];
  for (const [lapIndex, lap] of laps.entries()) {
    lapIds.push(await insertLap(sessionId, lapIndex + 1, 90 + lapIndex, true, offsets[lapIndex]!, lap.frames, null, null, null, null, null));
  }
  return { sessionId, lapIds, rawFile };
}
