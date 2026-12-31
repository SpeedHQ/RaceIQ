import type { RecordingGameSupport, ParsedFrames } from "@raceiq/test-support/recordings/parse-dump";
import { acEvoServerAdapter } from "../../src/index";
import { parseAcEvoBuffers, createAcEvoParserCache } from "../../src/parser";
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { iterateSessionCaptureRecords, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

export function* iterateAcEvoRecordingRecords(capture: Buffer): Generator<SessionCaptureRecord> {
  yield* iterateSessionCaptureRecords(capture);
}
type KunosFrames = ReturnType<typeof readKunosFrames>;
let lastFrames: { path: string; frames: KunosFrames } | null = null;

export function readKunosFramesOnce(dumpPath: string): KunosFrames {
  if (lastFrames?.path === dumpPath) return lastFrames.frames;
  const frames = readKunosFrames("ac-evo", dumpPath);
  lastFrames = { path: dumpPath, frames };
  return frames;
}

export function readAcEvoPackets(dumpPath: string): ParsedFrames {
  let frames: { physics: Buffer; graphics: Buffer; staticData: Buffer }[];
  try {
    frames = readKunosFramesOnce(dumpPath);
  } catch {
    return { packets: [], carModel: null, trackName: null };
  }
  const cache = createAcEvoParserCache();
  const packets: TelemetryPacket[] = [];
  for (const frame of frames) {
    const packet = parseAcEvoBuffers(frame.physics, frame.graphics, frame.staticData, cache);
    if (packet) packets.push(packet);
  }
  return {
    packets,
    carModel: cache.lastCarModel || null,
    trackName: cache.lastTrack || null,
  };
}

export const acEvoRecordingSupport: RecordingGameSupport = {
  adapter: acEvoServerAdapter,
  async *readPackets(dumpPath) {
  let frames: { physics: Buffer; graphics: Buffer; staticData: Buffer }[];
  try {
    frames = readKunosFramesOnce(dumpPath);
  } catch {
    return;
  }
  const cache = createAcEvoParserCache();
  for (const frame of frames) {
    const packet = parseAcEvoBuffers(frame.physics, frame.graphics, frame.staticData, cache);
    if (packet) yield { packet, carModel: cache.lastCarModel || null, trackName: cache.lastTrack || null };
  }
  },
};
