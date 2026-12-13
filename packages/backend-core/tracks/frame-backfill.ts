import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { db, readDb } from "@raceiq/db";
import { frameBackfills, trackOutlines } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { userGameDir } from "@raceiq/shared/racing/tracks/storage/files";

/** AC EVO is absent: its raw world coordinates, Tourist included, already match the canonical frame. */
const BACKFILL_GAMES = ["f1-2025", "fm-2023", "lmu", "ams2", "iracing"] as const;
const STORES = ["recorded-outlines", "track-outlines"] as const;
const STAGING_DIR = ".frame-backfill-staging";

type BackfillStore = (typeof STORES)[number];

export interface FrameBackfillDeps {
  gameDir: (gameId: string) => string;
  writeStaged: (path: string, content: string) => void;
  renameFile: (from: string, to: string) => void;
  now: () => number;
}

const defaultDeps: FrameBackfillDeps = {
  gameDir: userGameDir,
  writeStaged: (path, content) => writeFileSync(path, content),
  renameFile: renameSync,
  now: Date.now,
};

let running: Promise<void> | null = null;

function negateCell(cell: string): string {
  const value = Number(cell);
  if (cell.trim() === "" || !Number.isFinite(value)) return cell;
  return String(-value);
}

export function negateCsvX(content: string): string | null {
  const lines = content.split("\n");
  const header = lines[0].replace(/\r$/, "").split(",").map((cell) => cell.trim().toLowerCase());
  const xIndex = header.indexOf("x");
  if (xIndex < 0 || !header.includes("z")) return null;
  return lines
    .map((line, index) => {
      if (index === 0 || line.trim() === "") return line;
      const cr = line.endsWith("\r") ? "\r" : "";
      const cells = (cr ? line.slice(0, -1) : line).split(",");
      if (xIndex < cells.length) cells[xIndex] = negateCell(cells[xIndex]);
      return cells.join(",") + cr;
    })
    .join("\n");
}

type BackfillState = "staged" | "done";

async function getState(store: BackfillStore, gameId: string): Promise<BackfillState | null> {
  const row = await readDb.select({ state: frameBackfills.state }).from(frameBackfills)
    .where(and(eq(frameBackfills.store, store), eq(frameBackfills.gameId, gameId))).get();
  return row ? (row.state as BackfillState) : null;
}

async function setState(store: BackfillStore, gameId: string, state: BackfillState, completedAt: number): Promise<void> {
  await withDatabaseWrite(() => db.insert(frameBackfills).values({ store, gameId, state, completedAt })
    .onConflictDoUpdate({ target: [frameBackfills.store, frameBackfills.gameId], set: { state, completedAt } }).run());
}

function moveStagedIntoPlace(dir: string, staging: string, deps: FrameBackfillDeps): void {
  if (!existsSync(staging)) return;
  for (const name of readdirSync(staging)) deps.renameFile(join(staging, name), join(dir, name));
  rmSync(staging, { recursive: true, force: true });
}

async function flipRecordedOutlines(gameId: string, state: BackfillState | null, deps: FrameBackfillDeps): Promise<void> {
  const dir = deps.gameDir(gameId);
  const staging = join(dir, STAGING_DIR);
  if (state === null) {
    rmSync(staging, { recursive: true, force: true });
    try {
      for (const name of readdirSync(dir)) {
        if (!name.toLowerCase().endsWith(".csv")) continue;
        const flipped = negateCsvX(readFileSync(join(dir, name), "utf8"));
        if (flipped === null) continue;
        mkdirSync(staging, { recursive: true });
        deps.writeStaged(join(staging, name), flipped);
      }
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
    await setState("recorded-outlines", gameId, "staged", deps.now());
  }
  moveStagedIntoPlace(dir, staging, deps);
  await setState("recorded-outlines", gameId, "done", deps.now());
}

interface OutlinePoint { x: number; z: number; speed?: number }

function flipOutlineBlob(blob: Buffer): Buffer {
  const bytes = Bun.gunzipSync(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength) as ArrayBuffer);
  const points = JSON.parse(new TextDecoder().decode(bytes)) as OutlinePoint[];
  const flipped = points.map((point) => ({ ...point, x: -point.x }));
  return Buffer.from(Bun.gzipSync(new TextEncoder().encode(JSON.stringify(flipped))));
}

async function flipTrackOutlines(gameId: string, deps: FrameBackfillDeps): Promise<void> {
  await withDatabaseWrite(() => db.transaction(async (tx) => {
    const rows = await tx.select({ id: trackOutlines.id, outline: trackOutlines.outline })
      .from(trackOutlines).where(eq(trackOutlines.gameId, gameId)).all();
    for (const row of rows) {
      await tx.update(trackOutlines).set({ outline: flipOutlineBlob(row.outline as Buffer) }).where(eq(trackOutlines.id, row.id)).run();
    }
    await tx.insert(frameBackfills).values({ store: "track-outlines", gameId, state: "done", completedAt: deps.now() }).onConflictDoNothing().run();
  }));
}

async function backfill(deps: FrameBackfillDeps): Promise<void> {
  for (const gameId of BACKFILL_GAMES) {
    for (const store of STORES) {
      try {
        const state = await getState(store, gameId);
        if (state === "done") continue;
        if (store === "recorded-outlines") await flipRecordedOutlines(gameId, state, deps);
        else await flipTrackOutlines(gameId, deps);
        console.log(`[frame-backfill] ${store} flipped for ${gameId}`);
      } catch (error) {
        console.error(`[frame-backfill] ${store} failed for ${gameId}:`, error);
      }
    }
  }
}

/**
 * One-time X negation of mirrored outline stores, to move pre-canonical
 * recordings into the canonical frame. Recorded CSVs are staged and marked "staged"
 * before any rename, so an interrupted run resumes without negating twice. Concurrent calls share the run in progress.
 */
export function runFrameBackfill(deps: Partial<FrameBackfillDeps> = {}): Promise<void> {
  running ??= backfill({ ...defaultDeps, ...deps }).finally(() => { running = null; });
  return running;
}
