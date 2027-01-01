import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { readStoredEncoding } from "@raceiq/capture-formats/session/stored-file";
import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
import { getLayoutMigrationStatus, startLayoutMigration } from "@raceiq/backend-core/session-capture/layout-migration";
import { getRecordingDirectoryMoveStatus, preflightRecordingDirectoryMove, startRecordingDirectoryMove } from "@raceiq/backend-core/session-capture/relocate-recordings";
import { existsSync, type Dirent } from "node:fs";
import { readdir, statfs } from "node:fs/promises";
import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { pickRecordingFolder, RecordingFolderPickerError } from "../../runtime/platform/recording-folder-picker";
import { previewSessionCleanup, executeSessionCleanup, SessionCleanupBusyError } from "@raceiq/backend-core/session-capture/session-cleanup";
import { runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { isKeptAsIs } from "@raceiq/backend-core/session-capture/zstd-swap";
import { getSessionDownsampleStatus, previewSessionDownsample, startSessionDownsample } from "@raceiq/backend-core/session-capture/session-downsample";
import { RecordingMaintenanceBusyError, RecordingMaintenanceValidationError } from "@raceiq/backend-core/session-capture/maintenance-runtime";
import type { SessionDownsampleRequest } from "@raceiq/shared/racing/sessions/downsample";
import type { SessionCleanupRequest } from "@raceiq/shared/racing/sessions/cleanup";
import type { OpponentRemovalRequest } from "@raceiq/shared/racing/sessions/opponent-removal";
import { getSessionOpponentRemovalStatus, previewSessionOpponentRemoval, startSessionOpponentRemoval } from "@raceiq/backend-core/session-capture/opponent-removal";

import { getAllGames } from "@raceiq/shared/games/registry";
import { consentToStartupSplitMigration, getStartupSplitMigrationStatus } from "@raceiq/backend-core/session-capture/split-migration";

interface GameStorageStats {
  binCount: number;
  gzCount: number;
  binBytes: number;
  gzBytes: number;
}

interface StorageEntry {
  gameId: string;
  name: string;
  path: string;
}

const STORAGE_SCAN_CONCURRENCY = 32;

async function forEachBounded<T>(items: readonly T[], visit: (item: T) => Promise<void>): Promise<void> {
  const pending = items.values();
  await Promise.all(Array.from({ length: STORAGE_SCAN_CONCURRENCY }, async () => {
    for (const item of pending) await visit(item);
  }));
}

/** Counts a plain file that a compression pass could not shrink as compressed, because there is nothing left to do. */
async function isStoredCompressed(path: string): Promise<boolean> {
  return path.endsWith(".bin.gz") || await readStoredEncoding(path) !== "identity" || await isKeptAsIs(path);
}

const sessionCleanupRequestSchema: z.ZodType<SessionCleanupRequest> = z.union([
  z.object({ mode: z.literal("older-than"), olderThanDays: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(180), z.literal(365)]) }).strict(),
  z.object({ mode: z.literal("selected"), sessionIds: z.array(z.number().int().positive()) }).strict(),
]);

const sessionDownsampleRequestSchema: z.ZodType<SessionDownsampleRequest> = z.union([
  z.object({ mode: z.literal("all"), targetHz: z.union([z.literal(50), z.literal(60), z.literal(70), z.literal(80), z.literal(90), z.literal(100)]) }).strict(),
  z.object({ mode: z.literal("older-than"), olderThanDays: z.union([z.literal(30), z.literal(90), z.literal(180), z.literal(365)]), targetHz: z.union([z.literal(50), z.literal(60), z.literal(70), z.literal(80), z.literal(90), z.literal(100)]) }).strict(),
]);
const opponentRemovalRequestSchema: z.ZodType<OpponentRemovalRequest> = z.object({
  sessionIds: z.array(z.number().int().safe().positive()).min(1).max(1_000),
}).strict().refine(({ sessionIds }) => new Set(sessionIds).size === sessionIds.length);

async function readValidBody<T>(request: { json(): Promise<unknown> }, schema: z.ZodType<T>): Promise<T | null> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  const parsed = schema.safeParse(body);
  return parsed.success ? parsed.data : null;
}


export const storageRoutes = new Hono()
  .get("/api/storage/split-migration", async (c) => c.json(await getStartupSplitMigrationStatus()))
  .post("/api/storage/split-migration", zValidator("json", z.object({}).strict(), (result, c) => {
    if (!result.success) return c.json({ code: "INVALID_REQUEST", error: "Expected empty object" }, 400);
  }), async (c) => {
    try {
      return c.json(await consentToStartupSplitMigration(), 202);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "STORAGE_OPERATION_BUSY";
      const busy = ["IMPORT_ACTIVE", "MOVE_ACTIVE"].includes(code);
      return c.json({ code, error: error instanceof Error ? error.message : "Split migration could not start" }, busy ? 409 : 500);
    }
  })
  .get("/api/storage/layout-migration", async (c) => c.json(await getLayoutMigrationStatus()))
  .post("/api/storage/layout-migration", zValidator("json", z.object({ directory: z.string().optional() }).strict(), (result, c) => {
    if (!result.success) return c.json({ code: "INVALID_DIRECTORY", error: "Invalid migration request" }, 400);
  }), async (c) => {
    const request = c.req.valid("json");
    try {
      await startLayoutMigration(request.directory);
      return c.json({ accepted: true }, 202);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "STORAGE_IO_ERROR";
      const busy = ["MIGRATION_ACTIVE", "IMPORT_ACTIVE", "MOVE_ACTIVE", "RECORDING_ACTIVE", "LAYOUT_MIGRATION_PENDING", "STORAGE_OPERATION_BUSY"].includes(code);
      const invalid = ["INVALID_DIRECTORY", "DESTINATION_CONFLICT"].includes(code);
      const http = busy ? 409 : invalid ? 400 : 500;
      return c.json({ code, error: error instanceof Error ? error.message : "Layout migration failed" }, http);
    }
  })
  .get("/api/storage/recording-directory", (c) => c.json(getRecordingDirectoryMoveStatus()))
  .post("/api/storage/recording-directory/preflight", async (c) => {
    let body: unknown;
    try { body = await c.req.json(); } catch { return c.json({ code: "INVALID_DIRECTORY", error: "Expected JSON body" }, 400); }
    const parsed = z.object({ directory: z.string() }).strict().safeParse(body);
    if (!parsed.success) return c.json({ code: "INVALID_DIRECTORY", error: "Expected absolute directory" }, 400);
    try { return c.json(await preflightRecordingDirectoryMove(parsed.data.directory)); }
    catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "STORAGE_IO_ERROR";
      return c.json({ code, error: error instanceof Error ? error.message : "Storage preflight failed" }, 400);
    }
  })
  .post("/api/storage/recording-directory", async (c) => {
    let body: unknown;
    try { body = await c.req.json(); } catch { return c.json({ code: "INVALID_DIRECTORY", error: "Expected JSON body" }, 400); }
    const parsed = z.object({ directory: z.string() }).strict().safeParse(body);
    if (!parsed.success) return c.json({ code: "INVALID_DIRECTORY", error: "Expected absolute directory" }, 400);
    try {
      const result = await startRecordingDirectoryMove(parsed.data.directory);
      return c.json(result, result.noOp ? 200 : 202);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "STORAGE_IO_ERROR";
      const http = code === "MOVE_ACTIVE" || code === "RECORDING_ACTIVE" || code === "IMPORT_ACTIVE" || code === "RECOVERY_REQUIRED" || code === "LAYOUT_MIGRATION_PENDING" ? 409 : 400;
      return c.json({ code, error: error instanceof Error ? error.message : "Storage operation failed" }, http);
    }
  })
  .post("/api/storage/select-directory", async (c) => {
    let body: unknown;
    try { body = await c.req.json(); } catch { return c.json({ code: "INVALID_DIRECTORY", error: "Expected JSON body" }, 400); }
    const parsed = z.object({ directory: z.string().optional() }).strict().safeParse(body);
    if (!parsed.success) return c.json({ code: "INVALID_DIRECTORY", error: "Invalid folder picker request" }, 400);
    try {
      return c.json({ directory: await pickRecordingFolder(parsed.data.directory ?? resolveRecordingDirectory()) });
    } catch (error) {
      const code = error instanceof RecordingFolderPickerError ? error.code : "PICKER_FAILED";
      const status = code === "PICKER_ACTIVE" ? 409 : code === "INVALID_DIRECTORY" ? 400 : 500;
      return c.json({ code, error: error instanceof Error ? error.message : "Folder picker failed" }, status);
    }
  })
  // GET /api/storage/sessions — recording file stats
  .get("/api/storage/sessions", async (c) => {
    const sessionsDir = resolveRecordingDirectory();
    const byGame: Record<string, GameStorageStats> = {};
    for (const game of getAllGames()) {
      byGame[game.id] = { binCount: 0, gzCount: 0, binBytes: 0, gzBytes: 0 };
    }
    if (!existsSync(sessionsDir)) {
      return c.json({ total: 0, binCount: 0, gzCount: 0, totalBytes: 0, binBytes: 0, gzBytes: 0, byGame, diskTotal: 0, diskFree: 0 });
    }
    let binCount = 0,
      gzCount = 0,
      binBytes = 0,
      gzBytes = 0;

    function tally(gameId: string, compressed: boolean, size: number) {
      let g = byGame[gameId];
      if (!g) {
        g = { binCount: 0, gzCount: 0, binBytes: 0, gzBytes: 0 };
        byGame[gameId] = g;
      }
      if (compressed) {
        gzCount++;
        gzBytes += size;
        g.gzCount++;
        g.gzBytes += size;
      } else {
        binCount++;
        binBytes += size;
        g.binCount++;
        g.binBytes += size;
      }
    }

    let games: Dirent[];
    try {
      games = await readdir(sessionsDir, { withFileTypes: true });
    } catch {
      games = [];
    }
    const captureFiles: StorageEntry[] = [];
    const scan = async (directories: StorageEntry[]): Promise<StorageEntry[]> => {
      const children: StorageEntry[] = [];
      await forEachBounded(directories, async ({ gameId, path }) => {
        let entries: Dirent[];
        try {
          entries = await readdir(path, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const child = { gameId, name: entry.name, path: join(path, entry.name) };
          if (entry.isDirectory()) children.push(child);
          else if (entry.isFile() && (entry.name.endsWith(".bin") || entry.name.endsWith(".bin.gz"))) captureFiles.push(child);
        }
      });
      return children;
    };
    const gameDirectories = games
      .filter((game) => game.isDirectory() && game.name !== "own" && game.name !== "others")
      .map((game) => ({ gameId: game.name, name: game.name, path: join(sessionsDir, game.name) }));
    const ownershipDirectories = (await scan(gameDirectories)).filter(({ name }) => name === "own" || name === "others");
    const isRecordingDirectory = ({ name }: StorageEntry): boolean => !name.endsWith(".opponent-index") && !name.endsWith(".staging");
    const bundleDirectories = (await scan(ownershipDirectories)).filter(isRecordingDirectory);
    // A split recording keeps its lap files one level deeper, below its session folder.
    await scan((await scan(bundleDirectories)).filter(isRecordingDirectory));
    await forEachBounded(captureFiles, async ({ gameId, path }) => {
      try {
        const { size } = await lstat(path);
        tally(gameId, await isStoredCompressed(path), size);
      } catch {
        /* skip */
      }
    });

    let diskTotal = 0,
      diskFree = 0;
    try {
      const s = await statfs(sessionsDir);
      diskTotal = s.blocks * s.bsize;
      diskFree = s.bfree * s.bsize;
    } catch {
      /* statfs unavailable on some platforms */
    }
    return c.json({
      total: binCount + gzCount,
      binCount,
      gzCount,
      totalBytes: binBytes + gzBytes,
      binBytes,
      gzBytes,
      byGame,
      diskTotal,
      diskFree,
    });
  })
  // POST /api/storage/compress — trigger immediate compression of eligible sessions
  .post("/api/storage/compress", async (c) => {
    console.log("[Compressor] User triggered compression");
    try {
      const incomplete = await runUserCompressionNow();
      return incomplete ? c.json({ code: "MOVE_ACTIVE", error: incomplete }, 409) : c.json({ ok: true });
    } catch (error) {
      if (error instanceof RecordingMaintenanceBusyError) return c.json({ code: error.code, error: error.message }, 409);
      throw error;
    }
  })
  .post("/api/storage/session-downsample/preview", async (c) => {
    const request = await readValidBody(c.req, sessionDownsampleRequestSchema);
    if (!request) return c.json({ error: "Invalid downsample request" }, 400);
    try {
      return c.json(await previewSessionDownsample(request));
    } catch (error) {
      if (error instanceof RecordingMaintenanceValidationError) return c.json({ code: error._tag, error: error.message }, 400);
      if (error instanceof RecordingMaintenanceBusyError) return c.json({ code: error.code, error: error.message }, 409);
      return c.json({ code: "STORAGE_IO_ERROR", error: error instanceof Error ? error.message : "Downsample preview failed" }, 500);
    }
  })
  .post("/api/storage/session-downsample", async (c) => {
    const request = await readValidBody(c.req, sessionDownsampleRequestSchema);
    if (!request) return c.json({ error: "Invalid downsample request" }, 400);
    try {
      await startSessionDownsample(request);
      return c.json({ accepted: true }, 202);
    } catch (error) {
      if (error instanceof RecordingMaintenanceValidationError) return c.json({ code: error._tag, error: error.message }, 400);
      if (error instanceof RecordingMaintenanceBusyError) return c.json({ code: error.code, error: error.message }, 409);
      return c.json({ code: "STORAGE_IO_ERROR", error: error instanceof Error ? error.message : "Downsample admission failed" }, 500);
    }
  })
  .get("/api/storage/session-downsample", (c) => c.json(getSessionDownsampleStatus()))
  .post("/api/storage/session-opponents/preview", async (c) => {
    const request = await readValidBody(c.req, opponentRemovalRequestSchema);
    if (!request) return c.json({ code: "INVALID_OPPONENT_REMOVAL_REQUEST", error: "Expected distinct positive session IDs" }, 400);
    try { return c.json(await previewSessionOpponentRemoval(request)); }
    catch (error) {
      if (error instanceof RecordingMaintenanceBusyError) return c.json({ code: "STORAGE_BUSY", error: error.message }, 409);
      return c.json({ code: "STORAGE_IO_ERROR", error: error instanceof Error ? error.message : "Opponent removal preview failed" }, 500);
    }
  })
  .post("/api/storage/session-opponents", async (c) => {
    const request = await readValidBody(c.req, opponentRemovalRequestSchema);
    if (!request) return c.json({ code: "INVALID_OPPONENT_REMOVAL_REQUEST", error: "Expected distinct positive session IDs" }, 400);
    try {
      await startSessionOpponentRemoval(request);
      return c.json({ accepted: true }, 202);
    } catch (error) {
      if (error instanceof RecordingMaintenanceBusyError) return c.json({ code: "STORAGE_BUSY", error: error.message }, 409);
      return c.json({ code: "STORAGE_IO_ERROR", error: error instanceof Error ? error.message : "Opponent removal admission failed" }, 500);
    }
  })
  .get("/api/storage/session-opponents", (c) => c.json(getSessionOpponentRemovalStatus()))
  .post("/api/storage/session-cleanup/preview", async (c) => {
    const parsed = sessionCleanupRequestSchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: "Invalid cleanup request" }, 400);
    return c.json(await previewSessionCleanup(parsed.data));
  })
  .post("/api/storage/session-cleanup", async (c) => {
    const parsed = sessionCleanupRequestSchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: "Invalid cleanup request" }, 400);
    try {
      return c.json(await executeSessionCleanup(parsed.data));
    } catch (err) {
      if (err instanceof SessionCleanupBusyError) return c.json({ error: err.message }, 409);
      throw err;
    }
  });
