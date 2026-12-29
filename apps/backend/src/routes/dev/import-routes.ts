import { iterateSessionFrameRecords } from "@raceiq/capture-formats/session/framing";
import { hasRaceRoomDumpMagic, readRaceRoomDumpFrames } from "@raceiq/capture-formats/raceroom/dump";
import { readAMS2DumpFrames } from "@raceiq/capture-formats/ams2/dump";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { Hono } from "hono";
import { getGame } from "@raceiq/shared/games/registry";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { createAcEvoParserCache, parseAcEvoBuffers } from "@raceiq/game-ac-evo/parser";
import { readKunosFrames, type KunosDumpGameId } from "@raceiq/capture-formats/kunos/dump";
import { readLMUFrames } from "@raceiq/capture-formats/lmu/dump";
import { decodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { identityFromLMUSourceFrame } from "@raceiq/game-lmu/normalizer";
import { parseAccFrames } from "@raceiq/game-servers/replay-packets";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import {
  ACC_PACKED_MAGIC,
  ACEVO_PACKED_MAGIC,
  packTriplet,
} from "@raceiq/capture-formats/kunos/pack-triplet";
import { LiveTelemetryPipeline } from "@raceiq/backend-core/telemetry/live-pipeline";
import { NullWsAdapter, NullSessionRecorderAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { detectGameIdFromFilename } from "@raceiq/backend-core/session-capture/import-capture";
import { ImportCaptureAdapter } from "@raceiq/backend-core/session-capture/import-pipeline";
import { OwnershipSchema } from "../laps/support";
import { isRawDumpFileName, RAW_DUMP_EXTENSION } from "@raceiq/capture-formats/raw-dump";

export const importRoutes = new Hono();

interface DumpReplay {
  packetCount: number;
  carModel: string | null;
  trackName: string | null;
}

interface DumpError {
  error: string;
  details?: string;
}

function readKunosDump(gameId: KunosDumpGameId, path: string, gameName: string): ReturnType<typeof readKunosFrames> | DumpError {
  try {
    return readKunosFrames(gameId, path);
  } catch (e) {
    return { error: `Failed to read ${gameName} frames`, details: String(e) };
  }
}

async function replayAccDump(path: string, pipeline: LiveTelemetryPipeline): Promise<DumpReplay | DumpError> {
  const frames = readKunosDump("acc", path, "ACC");
  if ("error" in frames) return frames;
  const replay: DumpReplay = { packetCount: 0, carModel: null, trackName: null };
  for (const { frame, packet, carOrdinal, trackOrdinal, carModel, trackName } of parseAccFrames(frames)) {
    replay.carModel = carModel;
    replay.trackName = trackName;
    if (!packet) continue;
    const sourceFrame = packTriplet(
      ACC_PACKED_MAGIC,
      carOrdinal || -1,
      trackOrdinal || -1,
      frame.physics,
      frame.graphics,
      frame.staticData
    );
    await pipeline.processPacket(packet, sourceFrame);
    replay.packetCount++;
  }
  return replay;
}

async function replayAcEvoDump(path: string, pipeline: LiveTelemetryPipeline): Promise<DumpReplay | DumpError> {
  const frames = readKunosDump("ac-evo", path, "AC Evo");
  if ("error" in frames) return frames;
  const replay: DumpReplay = { packetCount: 0, carModel: null, trackName: null };
  const cache = createAcEvoParserCache();
  for (const frame of frames) {
    const packet = parseAcEvoBuffers(frame.physics, frame.graphics, frame.staticData, cache);
    if (!packet) continue;
    if (packet.acEvoIdentity) {
      replay.carModel ||= packet.acEvoIdentity.carName || null;
      replay.trackName ||= packet.acEvoIdentity.trackName || null;
    }
    const sourceFrame = packTriplet(
      ACEVO_PACKED_MAGIC,
      0,
      -1,
      frame.physics,
      frame.graphics,
      frame.staticData
    );
    await pipeline.processPacket(packet, sourceFrame);
    replay.packetCount++;
  }
  return replay;
}

async function replayLmuDump(path: string, pipeline: LiveTelemetryPipeline): Promise<DumpReplay | DumpError> {
  const serverAdapter = tryGetServerGame("lmu");
  if (!serverAdapter) return { error: "No server adapter for gameId lmu" };
  const replay: DumpReplay = { packetCount: 0, carModel: null, trackName: null };
  let identityRead = false;
  for (const sourceFrame of readLMUFrames(path)) {
    const decoded = decodeLMUSourceFrame(sourceFrame);
    if (!decoded) continue;
    if (!identityRead) {
      const identity = identityFromLMUSourceFrame(decoded);
      identityRead = true;
      replay.carModel = identity.carModel || identity.carName;
      replay.trackName = identity.trackName;
    }
    const packet = serverAdapter.tryParse(sourceFrame, null);
    if (!packet) continue;
    await pipeline.processPacket(packet, sourceFrame);
    replay.packetCount++;
  }
  return replay;
}

async function replayAms2Dump(path: string, pipeline: LiveTelemetryPipeline): Promise<DumpReplay | DumpError> {
  const serverAdapter = tryGetServerGame("ams2");
  if (!serverAdapter) return { error: "AMS2 adapter is not registered" };
  const replay: DumpReplay = { packetCount: 0, carModel: null, trackName: null };
  const parserState = serverAdapter.createParserState();
  for await (const sourceFrame of readAMS2DumpFrames(path)) {
    if (serverAdapter.isSessionEndFrame?.(sourceFrame)) {
      await pipeline.finalizeCurrentSession();
      continue;
    }
    const packet = serverAdapter.tryParse(sourceFrame, parserState);
    if (!packet) continue;
    if (packet.ams2) {
      replay.carModel ??= packet.ams2.carName;
      replay.trackName ??= packet.ams2.trackName;
    }
    await pipeline.processPacket(packet, sourceFrame, packet.TimestampMS);
    replay.packetCount++;
  }
  return replay;
}

async function* raceRoomDumpRecords(path: string): AsyncGenerator<{ frame: Buffer; frameTimeMs?: number }> {
  const bytes = readFileSync(path);
  if (!hasRaceRoomDumpMagic(bytes)) {
    yield* iterateSessionFrameRecords(bytes, undefined, { strict: true });
    return;
  }
  for await (const frame of readRaceRoomDumpFrames(path)) yield { frame, frameTimeMs: frame.readDoubleLE(8) };
}

async function replayRaceRoomDump(path: string, pipeline: LiveTelemetryPipeline): Promise<DumpReplay | DumpError> {
  const serverAdapter = tryGetServerGame("raceroom");
  if (!serverAdapter) return { error: "RaceRoom adapter is not registered" };
  const replay: DumpReplay = { packetCount: 0, carModel: null, trackName: null };
  const parserState = serverAdapter.createParserState?.() ?? null;
  for await (const { frame, frameTimeMs } of raceRoomDumpRecords(path)) {
    if (serverAdapter.isSessionEndFrame?.(frame)) {
      await pipeline.finalizeCurrentSession();
      continue;
    }
    const packet = serverAdapter.tryParse(frame, parserState);
    if (!packet) continue;
    replay.carModel ??= serverAdapter.getCarName(packet.carId);
    replay.trackName ??= packet.raceroom?.trackName || serverAdapter.getTrackName(packet.trackId);
    await pipeline.processPacket(packet, frame, frameTimeMs);
    replay.packetCount++;
  }
  return replay;
}

/** Dumps without their own container: each frame is a length prefix and the source bytes. */
async function replayLengthPrefixedDump(gameId: GameId, path: string, pipeline: LiveTelemetryPipeline): Promise<DumpReplay | DumpError> {
  const serverAdapter = tryGetServerGame(gameId);
  if (!serverAdapter) return { error: `No server adapter for gameId ${gameId}` };
  let packetCount = 0;
  const parserState = serverAdapter.createParserState?.() ?? null;
  const buffer = readFileSync(path);
  let offset = 0;
  while (offset + 4 <= buffer.length) {
    const len = buffer.readUInt32LE(offset);
    offset += 4;
    if (offset + len > buffer.length) break;
    const sourceFrame = buffer.slice(offset, offset + len);
    const packet = serverAdapter.tryParse(sourceFrame, parserState);
    if (packet) {
      await pipeline.processPacket(packet, sourceFrame);
      packetCount++;
    }
    offset += len;
  }
  return { packetCount, carModel: null, trackName: null };
}

function replayDump(gameId: GameId, path: string, pipeline: LiveTelemetryPipeline): Promise<DumpReplay | DumpError> {
  switch (gameId) {
    case "acc": return replayAccDump(path, pipeline);
    case "ac-evo": return replayAcEvoDump(path, pipeline);
    case "lmu": return replayLmuDump(path, pipeline);
    case "ams2": return replayAms2Dump(path, pipeline);
    case "raceroom": return replayRaceRoomDump(path, pipeline);
    default: return replayLengthPrefixedDump(gameId, path, pipeline);
  }
}

function removeTempFile(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Best-effort temp cleanup.
  }
}

importRoutes.post("/api/dev/import-dump", async (c) => {
  let tmpPath: string | null = null;

  try {
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) {
      return c.json({ error: "Missing 'file' in multipart body" }, 400);
    }
    const ownership = OwnershipSchema.safeParse(form?.get("ownership"));
    if (!ownership.success) {
      return c.json({ error: "ownership must be exactly mine or others" }, 400);
    }

    const uploadName = file.name || `upload${RAW_DUMP_EXTENSION}`;
    if (!isRawDumpFileName(uploadName)) {
      return c.json({ error: `Expected a ${RAW_DUMP_EXTENSION}[.gz] or .bin[.gz] dump file` }, 400);
    }

    const gameId = detectGameIdFromFilename(uploadName);
    if (!gameId) {
      return c.json(
        {
          error: `Could not detect gameId from filename "${uploadName}". Expected prefix: ${KNOWN_GAME_IDS.join(", ")}.`,
        },
        400
      );
    }

    tmpPath = resolve(
      tmpdir(),
      `raceiq-dump-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`
    );
    const arrayBuf = await file.arrayBuffer();
    let bytes = Buffer.from(arrayBuf);
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      bytes = Buffer.from(gunzipSync(bytes));
    }
    writeFileSync(tmpPath, bytes);

    const db = new ImportCaptureAdapter({ ownership: ownership.data });
    const pipeline = new LiveTelemetryPipeline(db, new NullWsAdapter(), {
      bypassPacketRateFilter: true,
      recorder: new NullSessionRecorderAdapter(),
    });
    const start = Date.now();

    const replay = await replayDump(gameId, tmpPath, pipeline);
    if ("error" in replay) return c.json(replay, 400);
    const { packetCount, carModel, trackName } = replay;
    if (packetCount === 0) {
      return c.json({ error: "No packets found in dump" }, 400);
    }

    await pipeline.flushIncompleteLap();
    await new Promise<void>((r) => setTimeout(r, 100));
    const elapsedMs = Date.now() - start;

    const routePrefix = getGame(gameId).routePrefix;

    return c.json({
      ok: true,
      filename: uploadName,
      gameId,
      routePrefix,
      packetCount,
      carModel,
      trackName,
      elapsedMs,
      laps: db.laps,
    });
  } catch (e) {
    console.error("[dev] import-dump failed:", e);
    return c.json({ error: "Import failed", details: String(e) }, 500);
  } finally {
    if (tmpPath) removeTempFile(tmpPath);
  }
});
