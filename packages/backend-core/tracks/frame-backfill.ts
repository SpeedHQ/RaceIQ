import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { db, readClient, readDb } from "@raceiq/db";
import { frameBackfills, trackOutlines } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { userGameDir } from "@raceiq/shared/racing/tracks/storage/files";

/** AC EVO is absent: its raw world coordinates, Tourist included, already match the canonical frame. */
const BACKFILL_GAMES = ["f1-2025", "fm-2023", "lmu", "ams2", "iracing"] as const;
/** LMU and AMS2 raw world frames are a half turn from canonical (x = east, z = south); F1, FM 2023 and iRacing only mirror X. */
function negatesZ(gameId: string): boolean {
  return gameId === "lmu" || gameId === "ams2";
}

const STORES = ["recorded-outlines", "track-outlines"] as const;
const STAGING_DIR = ".frame-backfill-staging";
const MANIFEST_FILE = ".frame-backfill-manifest.json";
const FRAME_MIGRATION_VERSION = 91;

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

export function negateCsvAxes(content: string, negateZ: boolean): string | null {
  const lines = content.split("\n");
  const header = lines[0].replace(/\r$/, "").split(",").map((cell) => cell.trim().toLowerCase());
  const xIndex = header.indexOf("x");
  const zIndex = header.indexOf("z");
  if (xIndex < 0 || zIndex < 0) return null;
  return lines
    .map((line, index) => {
      if (index === 0 || line.trim() === "") return line;
      const cr = line.endsWith("\r") ? "\r" : "";
      const cells = (cr ? line.slice(0, -1) : line).split(",");
      if (xIndex < cells.length) cells[xIndex] = negateCell(cells[xIndex]);
      if (negateZ && zIndex < cells.length) cells[zIndex] = negateCell(cells[zIndex]);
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

type FileState = "pending" | "staged" | "done";

interface FileEntry { state: FileState; mtimeMs: number; size: number }

interface Manifest { files: Record<string, FileEntry> }

function writeManifest(dir: string, manifest: Manifest): void {
  const target = join(dir, MANIFEST_FILE);
  const temp = `${target}.tmp`;
  writeFileSync(temp, JSON.stringify(manifest));
  renameSync(temp, target);
}

function readManifest(dir: string): Manifest | null {
  const path = join(dir, MANIFEST_FILE);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as Manifest;
}

function removeRunArtifacts(dir: string): void {
  rmSync(join(dir, STAGING_DIR), { recursive: true, force: true });
  rmSync(join(dir, MANIFEST_FILE), { force: true });
  rmSync(join(dir, `${MANIFEST_FILE}.tmp`), { force: true });
}

/** Recordings written after the frame migration ran come from canonical parsers and must never be negated. */
async function frameUpgradeCutoffMs(): Promise<number> {
  const result = await readClient.execute({ sql: "SELECT applied_at FROM schema_migrations WHERE version = ?", args: [FRAME_MIGRATION_VERSION] });
  return Date.parse(`${String(result.rows[0]!.applied_at).replace(" ", "T")}Z`) + 1_000;
}

function snapshotRecordedOutlines(dir: string, cutoffMs: number, negateZ: boolean): Manifest {
  const files: Manifest["files"] = {};
  for (const name of readdirSync(dir)) {
    if (!name.toLowerCase().endsWith(".csv")) continue;
    const path = join(dir, name);
    const { mtimeMs, size } = statSync(path);
    if (mtimeMs >= cutoffMs) continue;
    if (negateCsvAxes(readFileSync(path, "utf8"), negateZ) === null) continue;
    files[name] = { state: "pending", mtimeMs, size };
  }
  return { files };
}

function matchesSnapshot(path: string, entry: FileEntry): boolean {
  if (!existsSync(path)) return false;
  const { mtimeMs, size } = statSync(path);
  return mtimeMs === entry.mtimeMs && size === entry.size;
}

function advanceFile(dir: string, name: string, manifest: Manifest, deps: FrameBackfillDeps, negateZ: boolean): void {
  const entry = manifest.files[name]!;
  const original = join(dir, name);
  const staged = join(dir, STAGING_DIR, name);
  const finish = () => {
    entry.state = "done";
    writeManifest(dir, manifest);
  };

  if (entry.state === "pending") {
    if (!matchesSnapshot(original, entry)) return finish();
    const flipped = negateCsvAxes(readFileSync(original, "utf8"), negateZ);
    if (flipped === null) return finish();
    mkdirSync(join(dir, STAGING_DIR), { recursive: true });
    deps.writeStaged(staged, flipped);
    entry.state = "staged";
    writeManifest(dir, manifest);
  }

  if (!existsSync(staged)) return finish();
  if (matchesSnapshot(original, entry)) deps.renameFile(staged, original);
  else rmSync(staged, { force: true });
  finish();
}

async function flipRecordedOutlines(gameId: string, state: BackfillState | null, deps: FrameBackfillDeps): Promise<void> {
  const dir = deps.gameDir(gameId);
  if (state === null) {
    removeRunArtifacts(dir);
    writeManifest(dir, snapshotRecordedOutlines(dir, await frameUpgradeCutoffMs(), negatesZ(gameId)));
    await setState("recorded-outlines", gameId, "staged", deps.now());
  }
  const manifest = readManifest(dir);
  let remaining = 0;
  if (manifest) {
    for (const name of Object.keys(manifest.files)) {
      if (manifest.files[name]!.state === "done") continue;
      try {
        advanceFile(dir, name, manifest, deps, negatesZ(gameId));
      } catch (error) {
        remaining++;
        console.error(`[frame-backfill] recorded-outlines ${gameId} ${name} failed:`, error);
      }
    }
  }
  if (remaining > 0) {
    console.error(`[frame-backfill] recorded-outlines ${gameId}: ${remaining} file(s) remain`);
    throw new Error(`${remaining} recorded outline file(s) unfinished`);
  }
  removeRunArtifacts(dir);
  await setState("recorded-outlines", gameId, "done", deps.now());
}

interface OutlinePoint { x: number; z: number; speed?: number }

function flipOutlineBlob(blob: Buffer, negateZ: boolean): Buffer {
  const bytes = Bun.gunzipSync(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength) as ArrayBuffer);
  const points = JSON.parse(new TextDecoder().decode(bytes)) as OutlinePoint[];
  const flipped = points.map((point) => ({ ...point, x: -point.x, ...(negateZ ? { z: -point.z } : {}) }));
  return Buffer.from(Bun.gzipSync(new TextEncoder().encode(JSON.stringify(flipped))));
}

async function flipTrackOutlines(gameId: string, deps: FrameBackfillDeps): Promise<void> {
  await withDatabaseWrite(() => db.transaction(async (tx) => {
    const rows = await tx.select({ id: trackOutlines.id, outline: trackOutlines.outline })
      .from(trackOutlines).where(eq(trackOutlines.gameId, gameId)).all();
    for (const row of rows) {
      await tx.update(trackOutlines).set({ outline: flipOutlineBlob(row.outline as Buffer, negatesZ(gameId)) }).where(eq(trackOutlines.id, row.id)).run();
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
