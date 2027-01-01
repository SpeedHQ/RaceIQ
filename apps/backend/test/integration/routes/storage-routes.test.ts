import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as livePipeline from "@raceiq/backend-core/telemetry/live-pipeline";
import { writeCompactCaptureFile } from "@raceiq/capture-formats/session/compact-writer";
import { writeVerifiedZstd } from "@raceiq/capture-formats/session/zstd-writer";
import { miscRoutes } from "../../../src/routes/system/index";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getAllGames } from "@raceiq/shared/games/registry";
import { existsSync } from "node:fs";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
initGameAdapters();

describe("session storage stats", () => {
  test("includes every registered game in byGame", async () => {
    const response = await miscRoutes.request("/api/storage/sessions");
    expect(response.status).toBe(200);

    const body = await response.json() as {
      byGame: Record<string, { binCount: number; gzCount: number; binBytes: number; gzBytes: number }>;
    };

    for (const game of getAllGames()) {
      expect(body.byGame[game.id]).toBeDefined();
      if (!existsSync(join(resolveDataDir(), "sessions", game.id))) {
        expect(body.byGame[game.id]).toEqual({
          binCount: 0,
          gzCount: 0,
          binBytes: 0,
          gzBytes: 0,
        });
      }
    }
  });

  test("tallies ownership and legacy folders against game ids", async () => {
    const root = resolveRecordingDirectory();
    const gameId = "storage-layout-test-game";
    const paths = [
      join(root, gameId, "own", "mine.bin"),
      join(root, gameId, "others", "other.bin.gz"),
      join(root, gameId, "legacy.bin"),
    ];
    const externalDir = await mkdtemp(join(tmpdir(), "raceiq-storage-link-"));
    const externalCapture = join(externalDir, "linked.bin");
    await writeFile(externalCapture, Buffer.from("outside"));
    try {
      for (const path of paths) {
        await mkdir(join(path, ".."), { recursive: true });
        await writeFile(path, Buffer.from("file"));
      }
      await symlink(externalDir, join(root, gameId, "own", "linked-dir"), "junction");
      const response = await miscRoutes.request("/api/storage/sessions");
      const body = await response.json() as {
        byGame: Record<string, { binCount: number; gzCount: number; binBytes: number; gzBytes: number }>;
      };
      expect(body.byGame[gameId]).toEqual({ binCount: 2, gzCount: 1, binBytes: 8, gzBytes: 4 });
      expect(body.byGame.own).toBeUndefined();
      expect(body.byGame.others).toBeUndefined();
    } finally {
      await rm(join(root, gameId), { recursive: true, force: true });
      await rm(externalDir, { recursive: true, force: true });
    }
  });

  test("counts live recording bundles by stored encoding and ignores opponent lap files", async () => {
    const root = resolveRecordingDirectory();
    const gameId = "storage-bundle-test-game";
    const ownership = join(root, gameId, "own");
    const bundle = join(ownership, "2026-01-01T00-00-00-000Z-00000000-0000-4000-8000-000000000000");
    const plain = Buffer.concat([Buffer.alloc(4, 0xff), Buffer.alloc(2_000)]);
    const compressed = Bun.gzipSync(plain);
    const bundleIndex = join(bundle, "capture-manifest.json.opponent-index", "laps");
    const flatIndex = join(ownership, "flat.bin.opponent-index");
    try {
      await mkdir(bundleIndex, { recursive: true });
      await mkdir(join(flatIndex, "laps"), { recursive: true });
      await writeFile(join(bundle, "capture-manifest.json"), "{}");
      await writeFile(join(bundle, "lap-1.bin"), plain);
      await writeFile(join(bundle, "lap-2.bin"), compressed);
      const zstdBytes = await writeVerifiedZstd(join(bundle, "lap-3.bin"), plain.length, [plain]);
      const { byteLength: compactBytes } = await writeCompactCaptureFile(join(bundle, "lap-4.bin"), [{ kind: "frame", offset: 0, endOffset: 14, frame: Buffer.alloc(10, 1) }]);
      // A split recording keeps its laps in one folder per attempt.
      const attempt = join(ownership, "session-1", "attempt");
      await mkdir(attempt, { recursive: true });
      await writeFile(join(attempt, "lap-1.bin"), plain);
      const attemptBytes = await writeVerifiedZstd(join(attempt, "lap-2.bin"), plain.length, [plain]);
      await mkdir(join(ownership, "session-1", "running.staging"));
      await writeFile(join(ownership, "session-1", "running.staging", "lap-1.bin"), plain);
      await writeFile(join(bundleIndex, "00000000.bin"), plain);
      await writeFile(join(flatIndex, "00000000.bin"), plain);
      await writeFile(join(flatIndex, "laps", "00000000.bin"), plain);

      const response = await miscRoutes.request("/api/storage/sessions");
      const body = await response.json() as {
        byGame: Record<string, { binCount: number; gzCount: number; binBytes: number; gzBytes: number }>;
      };
      expect(body.byGame[gameId]).toEqual({
        binCount: 2,
        gzCount: 4,
        binBytes: 2 * plain.byteLength,
        gzBytes: compressed.byteLength + zstdBytes + compactBytes + attemptBytes,
      });
    } finally {
      await rm(join(root, gameId), { recursive: true, force: true });
    }
  });

  test("tells the user when a session keeps recordings uncompressed", async () => {
    const active = spyOn(livePipeline, "isSessionActive").mockReturnValue(true);
    try {
      const response = await miscRoutes.request("/api/storage/compress", { method: "POST" });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ code: "MOVE_ACTIVE", error: expect.stringContaining("session is active") });
    } finally {
      active.mockRestore();
    }
    expect((await miscRoutes.request("/api/storage/compress", { method: "POST" })).status).toBe(200);
  });
});
