import { hasAMS2DumpMagic, readAMS2DumpFramesFromBuffer } from "@raceiq/capture-formats/ams2/dump";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { recognizeGT7UdpFrame } from "../games/packet-dispatch";
import { getAllServerGames } from "@raceiq/game-sdk/games/registry";
import {
  containsSparseCaptureFrames,
  decompressIfGzipSync,
  iterateSessionFrames,
  iterateSessionCaptureRecords,
  SESSION_SEGMENT_BOUNDARY,
  SESSION_SEGMENT_CONTEXT,
  SESSION_SEGMENT_CONTEXT_END,
} from "@raceiq/capture-formats/session/framing";
import { canHandleLMUSourceFrame } from "@raceiq/capture-formats/lmu/frame-header";
import { hasKunosDumpMagic } from "@raceiq/capture-formats/kunos/dump";
import { importSessionFrames, type ImportedLap, type ImportSessionOptions } from "./import-pipeline";

const GAME_IDS_BY_FILENAME_PRECEDENCE = [...KNOWN_GAME_IDS].sort(
  (a, b) => b.length - a.length,
);

/** Detect a gameId from an uploaded filename prefix (`<gameId>-...` / `<gameId>_...`). */
export function detectGameIdFromFilename(name: string): GameId | null {
  for (const id of GAME_IDS_BY_FILENAME_PRECEDENCE) {
    if (name.startsWith(`${id}-`) || name.startsWith(`${id}_`)) return id;
  }
  return null;
}

/** Detect a gameId from actual capture frame content. */
export function detectGameIdFromBuffer(bytes: Buffer): GameId | null {
  const buf = decompressIfGzipSync(bytes);
  if (hasAMS2DumpMagic(buf)) return "ams2";
  if (!containsSparseCaptureFrames(buf) || hasKunosDumpMagic(buf)) return null;
  const games = getAllServerGames();
  let checked = 0;
  for (const frame of iterateSessionFrames(buf)) {
    if (recognizeGT7UdpFrame(frame)) return "gt7";
    for (const game of games) {
      if (game.id !== "gt7" && game.canHandle(frame)) return game.id;
    }
    checked++;
    if (checked >= 20) break;
  }
  return null;
}
function* canonicalImportFrames(bytes: Buffer) {
  for (const record of iterateSessionCaptureRecords(bytes, undefined, { strict: true })) {
    if (record.kind === "frame") yield { frame: record.frame, frameTimeMs: record.frameTimeMs };
    else if (record.kind === "segment-boundary") yield SESSION_SEGMENT_BOUNDARY;
    else if (record.kind === "segment-context") yield SESSION_SEGMENT_CONTEXT;
    else if (record.kind === "segment-context-end") yield SESSION_SEGMENT_CONTEXT_END;
    else if (record.kind === "parser-bootstrap") {
      yield { kind: "parser-bootstrap" as const, gameId: record.gameId, formatVersion: record.formatVersion, payload: record.payload };
    } else {
      const recordBytes = record.kind === "metadata"
        ? record.bytes
        : bytes.subarray(record.offset, record.offset + 8 + bytes.readUInt32LE(record.offset + 4));
      yield { kind: "metadata" as const, bytes: recordBytes };
    }
  }
}

function* ams2ImportFrames(bytes: Buffer) {
  for (const frame of readAMS2DumpFramesFromBuffer(bytes)) {
    yield {frame, frameTimeMs: frame.readDoubleLE(8)};
  }
}

function inferLMUOpponentRetention(bytes: Buffer): ImportSessionOptions["opponentRetention"] {
  let sawLMUFrame = false;
  let sawNativeOpponentSource = false;
  for (const record of iterateSessionCaptureRecords(bytes, undefined, { strict: true })) {
    if (record.kind !== "frame" || !canHandleLMUSourceFrame(record.frame)) continue;
    sawLMUFrame = true;
    const version = record.frame.readUInt16LE(8);
    if (version === 2 || version === 3) sawNativeOpponentSource = true;
  }
  if (sawNativeOpponentSource) return "retained";
  return sawLMUFrame ? "not-recorded" : undefined;
}

/** Replay a canonical session capture through parser, detector, and persistence pipeline. */
export async function importSessionBin(
  bytes: Buffer,
  gameId: GameId,
  options: ImportSessionOptions = {},
): Promise<{ packetCount: number; laps: ImportedLap[] }> {
  const buf = decompressIfGzipSync(bytes);
  if (!hasAMS2DumpMagic(buf) && !containsSparseCaptureFrames(buf)) {
    throw new Error("Legacy recording imports are no longer supported; provide a sparse RaceIQ capture.");
  }
  const inferredRetention = gameId === "lmu" && options.opponentRetention === undefined
    ? inferLMUOpponentRetention(buf)
    : undefined;
  const importOptions = inferredRetention
    ? { ...options, opponentRetention: inferredRetention }
    : options;
  const frames = gameId === "ams2" && hasAMS2DumpMagic(buf) ? ams2ImportFrames(buf) : canonicalImportFrames(buf);
  const { packetCount, laps } = await importSessionFrames(
    frames,
    gameId,
    importOptions,
  );
  return { packetCount, laps };
}
