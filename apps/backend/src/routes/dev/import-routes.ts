import { iterateSessionFrameRecords } from "@raceiq/capture-formats/session/framing";
import { hasRaceRoomDumpMagic, readRaceRoomDumpFrames } from "@raceiq/capture-formats/raceroom/dump";
import { readAMS2DumpFrames } from "@raceiq/capture-formats/ams2/dump";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { Hono } from "hono";
import { getAccCarByModel } from "@raceiq/game-acc-metadata/racing/cars/acc"
import { getAccTrackByName } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc"
import { getGame } from "@raceiq/shared/games/registry";
import { KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import { parseAccBuffers } from "@raceiq/game-acc/parser";
import { STATIC } from "@raceiq/capture-formats/acc/structs";
import { readWString } from "@raceiq/game-acc/utils";
import { createAcEvoParserCache, parseAcEvoBuffers } from "@raceiq/game-ac-evo/parser";
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { readLMUFrames } from "@raceiq/capture-formats/lmu/dump";
import { decodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { identityFromLMUSourceFrame } from "@raceiq/game-lmu/normalizer";
import { getAllServerGames } from "@raceiq/game-sdk/games/registry";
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

    let packetCount = 0;
    let carModel: string | null = null;
    let trackName: string | null = null;

    const db = new ImportCaptureAdapter({ ownership: ownership.data });
    const pipeline = new LiveTelemetryPipeline(db, new NullWsAdapter(), {
      bypassPacketRateFilter: true,
      recorder: new NullSessionRecorderAdapter(),
    });
    const start = Date.now();

    if (gameId === "acc") {
      let frames: { physics: Buffer; graphics: Buffer; staticData: Buffer }[];
      try {
        frames = readKunosFrames(tmpPath);
      } catch (e) {
        return c.json({ error: "Failed to read ACC frames", details: String(e) }, 400);
      }
      let carOrdinal = 0;
      let trackOrdinal = 0;
      for (const frame of frames) {
        if (carOrdinal === 0 || trackOrdinal === 0) {
          const cm = readWString(frame.staticData, STATIC.carModel.offset, STATIC.carModel.size);
          const tn = readWString(frame.staticData, STATIC.track.offset, STATIC.track.size);
          if (cm) {
            carModel = cm;
            carOrdinal = getAccCarByModel(cm)?.id ?? 0;
          }
          if (tn) {
            trackName = tn;
            trackOrdinal = getAccTrackByName(tn)?.id ?? 0;
          }
        }
        const packet = parseAccBuffers(frame.physics, frame.graphics, frame.staticData, {
          carId: carOrdinal ? String(carOrdinal) : "",
          trackId: trackOrdinal ? String(trackOrdinal) : "",
        });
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
        packetCount++;
      }
    } else if (gameId === "ac-evo") {
      let frames: { physics: Buffer; graphics: Buffer; staticData: Buffer }[];
      try {
        frames = readKunosFrames(tmpPath);
      } catch (e) {
        return c.json({ error: "Failed to read AC Evo frames", details: String(e) }, 400);
      }
      const cache = createAcEvoParserCache();
      for (const frame of frames) {
        const packet = parseAcEvoBuffers(frame.physics, frame.graphics, frame.staticData, cache);
        if (!packet) continue;
        if (!carModel) carModel = packet.acEvoIdentity?.carName || null;
        if (!trackName) trackName = packet.acEvoIdentity?.trackName || null;
        const sourceFrame = packTriplet(
          ACEVO_PACKED_MAGIC,
          0,
          -1,
          frame.physics,
          frame.graphics,
          frame.staticData
        );
        await pipeline.processPacket(packet, sourceFrame);
        packetCount++;
      }
    } else if (gameId === "lmu") {
      const serverAdapter = getAllServerGames().find((adapter) => adapter.id === "lmu");
      if (!serverAdapter) {
        return c.json({ error: "No server adapter for gameId lmu" }, 400);
      }
      const frames = readLMUFrames(tmpPath);
      let identityRead = false;
      for (const sourceFrame of frames) {
        const decoded = decodeLMUSourceFrame(sourceFrame);
        if (!decoded) continue;
        if (!identityRead) {
          const identity = identityFromLMUSourceFrame(decoded);
          identityRead = true;
          carModel = identity.carModel || identity.carName;
          trackName = identity.trackName;
        }
        const packet = serverAdapter.tryParse(sourceFrame, null);
        if (!packet) continue;
        await pipeline.processPacket(packet, sourceFrame);
        packetCount++;
      }
    } else if (gameId === "raceroom") {
      const serverAdapter = getAllServerGames().find(adapter => adapter.id === gameId);
      if (!serverAdapter) return c.json({ error: "RaceRoom adapter is not registered" }, 400);
      const parserState = serverAdapter.createParserState?.() ?? null;
      const records = hasRaceRoomDumpMagic(bytes)
        ? (async function* () {
            for await (const frame of readRaceRoomDumpFrames(tmpPath)) yield { frame, frameTimeMs: frame.readDoubleLE(8) };
          })()
        : iterateSessionFrameRecords(bytes, undefined, { strict: true });
      for await (const { frame, frameTimeMs } of records) {
        if (serverAdapter.isSessionEndFrame?.(frame)) {
          await pipeline.finalizeCurrentSession();
          continue;
        }
        const packet = serverAdapter.tryParse(frame, parserState);
        if (!packet) continue;
        carModel ??= serverAdapter.getCarName(packet.carId);
        trackName ??= packet.raceroom?.trackName || serverAdapter.getTrackName(packet.trackId);
        await pipeline.processPacket(packet, frame, frameTimeMs);
        packetCount++;
      }
    } else if (gameId === "ams2") {
      const serverAdapter = getAllServerGames().find(a => a.id === gameId);
      if (!serverAdapter) return c.json({ error: "AMS2 adapter is not registered" }, 400);
      const parserState = serverAdapter.createParserState();
      for await (const sourceFrame of readAMS2DumpFrames(tmpPath)) {
        if (serverAdapter.isSessionEndFrame?.(sourceFrame)) {
          await pipeline.finalizeCurrentSession();
          continue;
        }
        const packet = serverAdapter.tryParse(sourceFrame, parserState);
        if (!packet) continue;
        carModel ??= packet.ams2?.carName ?? null;
        trackName ??= packet.ams2?.trackName ?? null;
        await pipeline.processPacket(packet, sourceFrame, packet.TimestampMS);
        packetCount++;
      }
    } else {
      const serverAdapter = getAllServerGames().find((a) => a.id === gameId);
      if (!serverAdapter) {
        return c.json({ error: `No server adapter for gameId ${gameId}` }, 400);
      }
      const parserState = serverAdapter.createParserState?.() ?? null;
      const buffer = readFileSync(tmpPath);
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
    }

    if (packetCount === 0) {
      return c.json({ error: "No packets found in dump" }, 400);
    }

    await pipeline.flushIncompleteLap();
    await new Promise<void>((r) => setTimeout(r, 100));
    const elapsedMs = Date.now() - start;

    try {
      unlinkSync(tmpPath);
      tmpPath = null;
    } catch {
      // Best-effort temp cleanup.
    }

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
    if (tmpPath) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Best-effort temp cleanup.
      }
    }
    return c.json({ error: "Import failed", details: String(e) }, 500);
  }
});
