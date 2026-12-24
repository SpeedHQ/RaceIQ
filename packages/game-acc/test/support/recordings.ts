import type { RecordingGameSupport, ParsedFrames } from "@raceiq/test-support/recordings/parse-dump";
import { accServerAdapter } from "../../src/index";
import { parseAccBuffers } from "../../src/parser";
import { readWString } from "../../src/utils";
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { STATIC } from "@raceiq/capture-formats/acc/structs";
import { getAccCarByModel } from "@raceiq/game-acc-metadata/racing/cars/acc";
import { getAccTrackByName } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { META_FRAME_MAGIC } from "@raceiq/capture-formats/session/framing";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const DEFAULT_ACC_FRAME_STRIDE = 4;

type KunosFrames = ReturnType<typeof readKunosFrames>;
let lastFrames: { path: string; frames: KunosFrames } | null = null;

function readKunosFramesOnce(dumpPath: string): KunosFrames {
  if (lastFrames?.path === dumpPath) return lastFrames.frames;
  const frames = readKunosFrames(dumpPath);
  lastFrames = { path: dumpPath, frames };
  return frames;
}

export function readAccPackets(dumpPath: string): ParsedFrames {
  let frames: { physics: Buffer; graphics: Buffer; staticData: Buffer }[];
  try {
    frames = readKunosFramesOnce(dumpPath);
  } catch {
    return { packets: [], carModel: null, trackName: null };
  }
  let carModel: string | null = null;
  let trackName: string | null = null;
  let carId = "";
  let trackId = "";
  const packets: TelemetryPacket[] = [];
  for (const frame of frames) {
    if (!carId || !trackId) {
      const cm = readWString(frame.staticData, STATIC.carModel.offset, STATIC.carModel.size);
      const tn = readWString(frame.staticData, STATIC.track.offset, STATIC.track.size);
      if (cm) { carModel = cm; carId = String(getAccCarByModel(cm)?.id ?? cm); }
      if (tn) { trackName = tn; trackId = String(getAccTrackByName(tn)?.id ?? tn); }
    }
    const packet = parseAccBuffers(frame.physics, frame.graphics, frame.staticData, { carId, trackId });
    if (packet) packets.push(packet);
  }
  return { packets, carModel, trackName };
}

export const accRecordingSupport: RecordingGameSupport = {
  adapter: accServerAdapter,
  async *readPackets(dumpPath, options) {
    let carModel: string | null = null;
    let trackName: string | null = null;
    let frames: { physics: Buffer; graphics: Buffer; staticData: Buffer }[];
    try {
      frames = readKunosFramesOnce(dumpPath);
    } catch {
      return;
    }

    if (frames.length > 0) {
      // ACCTEST recorder format. Parse and process each frame immediately so
      // full-session packet objects are not retained in a second array.
      let carId = "";
      let trackId = "";
      const frameStride = Math.max(1, Math.floor(options.accFrameStride ?? DEFAULT_ACC_FRAME_STRIDE));
      let frameIndex = 0;
      let processedFrames = 0;
      for (const frame of frames) {
        if (frameIndex++ % frameStride !== 0) continue;
        if (!carId || !trackId) {
          const cm = readWString(frame.staticData, STATIC.carModel.offset, STATIC.carModel.size);
          const tn = readWString(frame.staticData, STATIC.track.offset, STATIC.track.size);
          if (cm) {
            carModel = cm;
            carId = String(getAccCarByModel(cm)?.id ?? cm);
          }
          if (tn) {
            trackName = tn;
            trackId = String(getAccTrackByName(tn)?.id ?? tn);
          }
        }
        const packet = parseAccBuffers(frame.physics, frame.graphics, frame.staticData, { carId, trackId });
        if (packet) yield { packet, carModel, trackName };
        // Capture adapter writes resolve synchronously. Yield
        // periodically so long recordings do not defer GC until suite timeout.
        if ((++processedFrames & 1023) === 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
    } else {
      let raw: Buffer;
      try {
        raw = readFileSync(dumpPath);
        if (dumpPath.endsWith(".gz")) raw = gunzipSync(raw);
      } catch {
        return;
      }
      if (raw.length < 4 || raw.readUInt32LE(0) !== META_FRAME_MAGIC) {
        return;
      }

      // Session bin format (packed triplets)
      const serverGame = accServerAdapter;
      const parserState = serverGame.createParserState?.() ?? null;
      let offset = 8 + raw.readUInt32LE(4); // skip meta frame
      while (offset < raw.length) {
        if (offset + 4 > raw.length) break;
        const frameLen = raw.readUInt32LE(offset);
        if (frameLen === META_FRAME_MAGIC) {
          offset += 8 + raw.readUInt32LE(offset + 4);
          continue;
        }
        offset += 4;
        if (offset + frameLen > raw.length) break;
        const packet = serverGame.tryParse(raw.subarray(offset, offset + frameLen), parserState);
        offset += frameLen;
        if (packet) yield { packet, carModel, trackName };
      }
    }
  },
};
