import { stat } from "node:fs/promises";
import { eq, inArray } from "drizzle-orm";
import type { LapStyleSummary } from "@raceiq/analysis-core/racing/analysis/laps/driving-style";
import { onLapCacheInvalidated } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { readDb } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";

const MAX_CACHED_LAPS = 512;

interface LapCapture {
  /** Laps sharing a group come from one unsplit recording and decode in one pass. */
  group: string;
  /** Everything that selects the lap's frames; null when the recording cannot be read. */
  identity: string | null;
}

interface CachedLapStyle {
  identity: string;
  /** Null when the lap decodes but is too short to profile. */
  style: LapStyleSummary | null;
}

const cache = new Map<number, CachedLapStyle>();
const watches = new Set<Set<number>>();

onLapCacheInvalidated((lapId) => {
  cache.delete(lapId);
  for (const watch of watches) watch.delete(lapId);
});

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

export function getCachedLapStyle(lapId: number, identity: string): CachedLapStyle | undefined {
  const entry = cache.get(lapId);
  if (entry?.identity !== identity) return undefined;
  cache.delete(lapId);
  cache.set(lapId, entry);
  return entry;
}

interface LapStyleWatch {
  /** Ignored when the lap was invalidated after the watch began. */
  store(lapId: number, identity: string, style: LapStyleSummary | null): void;
  end(): void;
}

/** Begin before reading captures, so an invalidation during the work keeps its result out of the cache. */
export function watchLapStyles(lapIds: readonly number[]): LapStyleWatch {
  const valid = new Set(lapIds);
  watches.add(valid);
  return {
    store(lapId, identity, style) {
      if (!valid.has(lapId)) return;
      cache.delete(lapId);
      cache.set(lapId, { identity, style });
      if (cache.size > MAX_CACHED_LAPS) cache.delete(cache.keys().next().value!);
    },
    end() {
      watches.delete(valid);
    },
  };
}
