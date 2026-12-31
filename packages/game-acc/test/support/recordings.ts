import type { RecordingGameSupport, ParsedFrames } from "@raceiq/test-support/recordings/parse-dump";
import { accServerAdapter } from "../../src/index";
import { parseAccBuffers } from "../../src/parser";
import { accCarId, accTrackId, readAccCarModel, readAccTrackName } from "../../src/native-identity";
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { META_FRAME_MAGIC } from "@raceiq/capture-formats/session/framing";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const DEFAULT_ACC_FRAME_STRIDE = 4;

type KunosFrames = ReturnType<typeof readKunosFrames>;
let lastFrames: { path: string; frames: KunosFrames } | null = null;

function readKunosFramesOnce(dumpPath: string): KunosFrames {
  if (lastFrames?.path === dumpPath) return lastFrames.frames;
  const frames = readKunosFrames("acc", dumpPath);
  lastFrames = { path: dumpPath, frames };
  return frames;
}

interface DumpFrame {
  physics: Buffer;
  graphics: Buffer;
  staticData: Buffer;
}

function readDumpFrames(dumpPath: string): readonly DumpFrame[] | null {
  try {
    return readKunosFramesOnce(dumpPath);
  } catch {
    return null;
  }
}

interface AccIdentity {
  carModel: string | null;
  trackName: string | null;
  carId: string;
  trackId: string;
}

const UNIDENTIFIED: AccIdentity = { carModel: null, trackName: null, carId: "", trackId: "" };

/** Early frames can precede the static page's names, so each one is read until both IDs are known. */
function completeIdentity(identity: AccIdentity, staticData: Buffer): AccIdentity {
  if (identity.carId && identity.trackId) return identity;
  const carModel = readAccCarModel(staticData);
  const trackName = readAccTrackName(staticData);
  return {
    carModel: carModel || identity.carModel,
    trackName: trackName || identity.trackName,
    carId: carModel ? accCarId(carModel) : identity.carId,
    trackId: trackName ? accTrackId(trackName) : identity.trackId,
  };
}

export function readAccPackets(dumpPath: string): ParsedFrames {
  let identity = UNIDENTIFIED;
  const packets: TelemetryPacket[] = [];
  for (const frame of readDumpFrames(dumpPath) ?? []) {
    identity = completeIdentity(identity, frame.staticData);
    const packet = parseAccBuffers(frame.physics, frame.graphics, frame.staticData, { carId: identity.carId, trackId: identity.trackId });
    if (packet) packets.push(packet);
  }
  return { packets, carModel: identity.carModel, trackName: identity.trackName };
}

interface RecordedPacket {
  packet: TelemetryPacket;
  carModel: string | null;
  trackName: string | null;
}

/**
 * ACCTEST recorder format. Parse and process each frame immediately so
 * full-session packet objects are not retained in a second array.
 */
async function* packetsFromFrames(frames: readonly DumpFrame[], frameStride: number): AsyncGenerator<RecordedPacket> {
  let identity = UNIDENTIFIED;
  let processedFrames = 0;
  for (let index = 0; index < frames.length; index += frameStride) {
    const { physics, graphics, staticData } = frames[index]!;
    identity = completeIdentity(identity, staticData);
    const { carModel, trackName, carId, trackId } = identity;
    const packet = parseAccBuffers(physics, graphics, staticData, { carId, trackId });
    if (packet) yield { packet, carModel, trackName };
    // Capture adapter writes resolve synchronously. Yield
    // periodically so long recordings do not defer GC until suite timeout.
    if ((++processedFrames & 1023) === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
}

function readSessionBin(dumpPath: string): Buffer | null {
  let raw: Buffer;
  try {
    raw = readFileSync(dumpPath);
    if (dumpPath.endsWith(".gz")) raw = gunzipSync(raw);
  } catch {
    return null;
  }
  return raw.length >= 4 && raw.readUInt32LE(0) === META_FRAME_MAGIC ? raw : null;
}

/** Session bin format (packed triplets). */
function* packetsFromSessionBin(raw: Buffer): Generator<RecordedPacket> {
  const parserState = accServerAdapter.createParserState?.() ?? null;
  let offset = 0;
  while (offset + 4 <= raw.length) {
    const frameLen = raw.readUInt32LE(offset);
    if (frameLen === META_FRAME_MAGIC) {
      offset += 8 + raw.readUInt32LE(offset + 4);
      continue;
    }
    offset += 4;
    if (offset + frameLen > raw.length) return;
    const packet = accServerAdapter.tryParse(raw.subarray(offset, offset + frameLen), parserState);
    offset += frameLen;
    if (packet) yield { packet, carModel: null, trackName: null };
  }
}

export const accRecordingSupport: RecordingGameSupport = {
  adapter: accServerAdapter,
  async *readPackets(dumpPath, options) {
    const frames = readDumpFrames(dumpPath);
    if (!frames) return;
    if (frames.length > 0) {
      const frameStride = Math.max(1, Math.floor(options.accFrameStride ?? DEFAULT_ACC_FRAME_STRIDE));
      yield* packetsFromFrames(frames, frameStride);
      return;
    }
    const sessionBin = readSessionBin(dumpPath);
    if (sessionBin) yield* packetsFromSessionBin(sessionBin);
  },
};
