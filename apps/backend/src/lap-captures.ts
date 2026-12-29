import { stat } from "node:fs/promises";
import { eq, inArray } from "drizzle-orm";
import { readDb } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";

interface LapCapture {
  /** Laps sharing a group come from one unsplit recording and decode in one pass. */
  group: string;
  /** Everything that selects the lap's frames and describes the lap; null when the recording cannot be read. */
  identity: string | null;
}

async function fileIdentity(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch {
    return null;
  }
}

/** The identity covers worker threads that reprocess or republish a lap: their invalidations never reach this thread. */
export async function readLapCaptures(lapIds: readonly number[]): Promise<Map<number, LapCapture>> {
  const rows = await readDb.select({
    id: laps.id,
    gameId: sessions.gameId,
    carId: sessions.carId,
    trackId: sessions.trackId,
    source: sessions.source,
    rawFile: sessions.rawFile,
    rawByteOffset: laps.rawByteOffset,
    rawFrameCount: laps.rawFrameCount,
    captureFormatVersion: sessions.captureFormatVersion,
    captureLayoutVersion: sessions.captureLayoutVersion,
    captureManifestFile: sessions.captureManifestFile,
    captureArchiveFile: sessions.captureArchiveFile,
    captureChunkId: laps.captureChunkId,
    lapNumber: laps.lapNumber,
    lapTime: laps.lapTime,
    isValid: laps.isValid,
  }).from(laps).innerJoin(sessions, eq(laps.sessionId, sessions.id)).where(inArray(laps.id, [...lapIds])).all();

  const files = new Map<string, Promise<string | null>>();
  const captures = new Map<number, LapCapture>();
  for (const row of rows) {
    // A live archive grows with every lap, but a lap's published chunk in it is written once.
    const live = row.captureLayoutVersion === 3;
    const path = row.captureLayoutVersion === null ? row.rawFile : row.captureManifestFile;
    let file: string | null = live ? "live" : null;
    if (!live && path) {
      let pending = files.get(path);
      if (!pending) {
        pending = fileIdentity(path);
        files.set(path, pending);
      }
      file = await pending;
    }
    captures.set(row.id, {
      group: row.captureLayoutVersion === null && row.rawFile ? row.rawFile : `lap:${row.id}`,
      identity: file && JSON.stringify([file, row]),
    });
  }
  return captures;
}
