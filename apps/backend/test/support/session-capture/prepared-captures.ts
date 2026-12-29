import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { inArray } from "drizzle-orm";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { clearCaptureManifestCache } from "@raceiq/backend-core/session-capture/source-loader";
import { client, db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import type { GameId } from "@raceiq/shared/games/ids";
import { CACHE_ROOT, cacheEntry, removeDirectory, sha256 } from "../content-cache";
import { forzaLapWithPositions, gt7Frames, iracingFramesFromIbt, slowForzaLap } from "./generated-frames";
import { recordCapture, recordingFrames, type CaptureFrame, type RecordedCapture } from "./record-capture";

const ROOT = resolve(import.meta.dir, "../../../../..");
const SESSIONS = "packages/test-fixtures/artifacts/sessions";
const SUPERSEDED_ENTRY_MS = 24 * 60 * 60 * 1000;

interface Recording {
  readonly game: GameId;
  /** Path from the repository root; a `fixture.json` names its parts and their hash. */
  readonly source: string;
  readonly frames: (source: string) => AsyncIterable<CaptureFrame> | Iterable<CaptureFrame> | Promise<Iterable<CaptureFrame>>;
  readonly lapLimit: number;
  readonly recordLmuOpponents?: true;
}

const fixture = (game: GameId, file: string, lapLimit: number): Recording =>
  ({ game, source: `${SESSIONS}/${file}`, frames: (source) => recordingFrames(game, source), lapLimit });

/** These recordings are older than the recorder clock; today's recorder stamps every AMS2 frame. */
async function* withRecorderClock(frames: AsyncIterable<CaptureFrame>, intervalMs: number): AsyncGenerator<CaptureFrame> {
  let frameTimeMs = 1_790_000_000_000;
  let count = 0;
  for await (const { frame } of frames) {
    yield { frame, frameTimeMs };
    frameTimeMs += intervalMs + (count++ % 3);
  }
}
const clocked = (file: string, lapLimit: number, intervalMs: number): Recording =>
  ({ game: "ams2", source: `${SESSIONS}/${file}`, frames: (source) => withRecorderClock(recordingFrames("ams2", source), intervalMs), lapLimit });

async function* firstFrames(frames: AsyncIterable<CaptureFrame>, count: number): AsyncGenerator<CaptureFrame> {
  let taken = 0;
  for await (const frame of frames) {
    yield frame;
    if (++taken === count) return;
  }
}

const FORZA = "fm-2023-2026-04-09T21-55-03-186Z/fixture.json";
const FORZA_LAP_NUMBER = 1;
const IRACING = "iracing-navarra-mx5-2026-10-19.ibt";
type Move = (fraction: number) => number;
const movedForza = (move: Move): Recording =>
  ({ ...fixture("fm-2023", FORZA, Infinity), frames: (source) => forzaLapWithPositions(recordingFrames("fm-2023", source), FORZA_LAP_NUMBER, move) });
const movedIracing = (move: Move): Recording => ({ ...fixture("iracing", IRACING, 1), frames: (source) => iracingFramesFromIbt(source, move) });

/** Spins at 52% of the lap, goes back to 48% and drives on. */
const spin: Move = (fraction) => fraction < 0.52 ? fraction
  : fraction < 0.54 ? 0.52 - (fraction - 0.52) * 2
    : fraction < 0.6 ? 0.48 + (fraction - 0.54) * 2 : fraction;
const lostPosition = (missing: number): Move => (fraction) => fraction > 0.3 && fraction < 0.4 ? missing : fraction;
const jumpingPosition: Move = (fraction) => fraction > 0.5 && fraction < 0.6 && Math.floor(fraction * 1000) % 3 === 0 ? fraction + 0.25 : fraction;
const returnToPits: Move = (fraction) => fraction < 0.8 ? fraction : 0.05 + (fraction - 0.8) * 0.1;

const RECORDINGS = {
  "f1-2025-2026-04-22T11-42-43-029Z": fixture("f1-2025", "f1-2025-2026-04-22T11-42-43-029Z/fixture.json", 2),
  "fm-2023-2026-04-09T21-55-03-186Z": fixture("fm-2023", FORZA, 4),
  "fm-2023-with-pitting": fixture("fm-2023", "fm-2023-with-pitting/fixture.json", 3),
  "acc-2026-04-23T16-42-16-158Z": fixture("acc", "acc-2026-04-23T16-42-16-158Z/fixture.json", 4),
  "session-ac-evo-mid-2026-04-21T20-24-34-810Z": fixture("ac-evo", "session-ac-evo-mid-2026-04-21T20-24-34-810Z/fixture.json", 3),
  "ac-evo-eifel-restart-2026-12-12": fixture("ac-evo", "ac-evo-eifel-restart-2026-12-12/fixture.json", 2),
  "ams2-race-pit-stop": fixture("ams2", "ams2-race-pit-stop/fixture.json", 6),
  "ams2-race-pit-stop with recorder clock": clocked("ams2-race-pit-stop/fixture.json", 2, 109),
  "ams2-invalid-finish-pit-timer-clear": fixture("ams2", "ams2-invalid-finish-pit-timer-clear/fixture.json", 4),
  "ams2-invalid-finish-pit-timer-clear with recorder clock": clocked("ams2-invalid-finish-pit-timer-clear/fixture.json", 2, 10),
  "ams2-qualifying": fixture("ams2", "ams2-qualifying.bin.gz", 5),
  "lmu-2026-09-22T21-18-23-218Z": fixture("lmu", "lmu-2026-09-22T21-18-23-218Z/fixture.json", 2),
  // Each of its frames is over 700 kB, so the whole lap takes half a minute to record.
  "lmu-2026-10-22 first frames": {
    ...fixture("lmu", "lmu-2026-10-22T21-59-41-929Z/fixture.json", Infinity), frames: (source) => firstFrames(recordingFrames("lmu", source), 2_000),
  },
  "lmu-real-opponents-2026-10-22": {
    ...fixture("lmu", "", 4), source: "packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-2026-10-22.bin.gz", recordLmuOpponents: true,
  },
  "iracing-daytona-am-vantage-gt3-pit": fixture("iracing", "iracing-daytona-am-vantage-gt3-pit.bin.gz", 4),
  "iracing-road-america-gt3": fixture("iracing", "iracing-road-america-gt3/fixture.json", 2),
  "iracing-navarra-mx5-2026-10-19": { ...fixture("iracing", IRACING, 1), frames: (source) => iracingFramesFromIbt(source) },
  "gt7 generated": { game: "gt7", source: "packages/game-gt7/test/fixtures/gt7-format-c-packet.udp", frames: () => gt7Frames({ laps: 3, framesPerLap: 3_600 }), lapLimit: Infinity },
  "spin fm-2023": movedForza(spin),
  "spin iracing": movedIracing(spin),
  "lost position fm-2023": movedForza(lostPosition(Number.NaN)),
  "lost position iracing": movedIracing(lostPosition(-1)),
  "jumping position fm-2023": movedForza(jumpingPosition),
  "jumping position iracing": movedIracing(jumpingPosition),
  "return to pits fm-2023": movedForza(returnToPits),
  "return to pits iracing": movedIracing(returnToPits),
  "slow fm-2023": { ...fixture("fm-2023", FORZA, Infinity), frames: (source) => slowForzaLap(recordingFrames("fm-2023", source), FORZA_LAP_NUMBER, 10) },
} satisfies Record<string, Recording>;

export type PreparedRecording = keyof typeof RECORDINGS;

type Row = Record<string, string | number | null>;
interface StoredCapture {
  readonly capture: Omit<RecordedCapture, "dispose">;
  readonly rows: { readonly sessions: Row[]; readonly laps: Row[] };
}

let recorderHash: Promise<string> | undefined;
/** Everything that decides what the recorder writes: product code, catalogs and this support code, but no tests. */
function hashRecorder(): Promise<string> {
  return recorderHash ??= (async () => {
    const listing = Bun.spawn(["git", "ls-files", "-coz", "--exclude-standard", "packages", "apps/backend/src", "apps/backend/test/support/session-capture", "bun.lock"], { cwd: ROOT, stdout: "pipe" });
    const listed = (await new Response(listing.stdout).text()).split("\0");
    if (await listing.exited !== 0) throw new Error("git ls-files failed");
    const inputs = [...new Set(listed)].filter((path) => /\.(?:ts|json|csv|sql|lock)$/.test(path) && !/^packages\/(?:[^/]+\/test|test-fixtures)\//.test(path)).sort();
    return sha256(...inputs.flatMap((path) => existsSync(join(ROOT, path)) ? [path, readFileSync(join(ROOT, path))] : []));
  })();
}

/** Rows whose file columns went through `change`: relative to the data directory in the cache, absolute in a test. */
function mapPaths(rows: Row[], change: (path: string) => string): Row[] {
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([name, value]) => [name, name.endsWith("_file") && typeof value === "string" ? change(value) : value])));
}

async function selectRows(table: "sessions" | "laps", column: string, ids: readonly number[]): Promise<Row[]> {
  const { columns, rows } = await client.execute(`SELECT * FROM ${table} WHERE ${column} IN (${ids.join(",")}) ORDER BY id`);
  return rows.map((row) => Object.fromEntries(columns.map((name) => [name, row[name] as Row[string]])));
}

async function insertRows(table: "sessions" | "laps", rows: readonly Row[]): Promise<void> {
  for (const row of rows) {
    const columns = Object.keys(row);
    await client.execute({ sql: `INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`, args: Object.values(row) });
  }
}

/** Gives each recording its own ids, so that several fit into one database without rewriting their manifests. */
async function startIdsAt(key: string): Promise<void> {
  const first = (Number.parseInt(key.slice(0, 8), 16) % 2_000_000 + 1) * 100;
  for (const table of ["sessions", "laps"]) {
    await client.execute({ sql: "DELETE FROM sqlite_sequence WHERE name = ?", args: [table] });
    await client.execute({ sql: "INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)", args: [table, first] });
  }
}

async function build(name: PreparedRecording, key: string, directory: string): Promise<void> {
  const { game, source, frames, lapLimit, recordLmuOpponents }: Recording = RECORDINGS[name];
  console.log(`[Prepared captures] recording ${name}`);
  await startIdsAt(key);
  const { dispose, ...capture } = await recordCapture(game, await frames(source), { lapLimit, recordLmuOpponents });
  const root = resolveDataDir();
  const inside = (path: string) => relative(root, path);
  const stored: StoredCapture = {
    capture: { ...capture, manifestPaths: capture.manifestPaths.map(inside), laps: capture.laps.map((lap) => ({ ...lap, path: inside(lap.path) })) },
    rows: { sessions: mapPaths(await selectRows("sessions", "id", capture.sessionIds), inside), laps: mapPaths(await selectRows("laps", "session_id", capture.sessionIds), inside) },
  };
  for (const path of capture.manifestPaths) cpSync(dirname(path), join(directory, "data", dirname(inside(path))), { recursive: true });
  writeFileSync(join(directory, "capture.json"), JSON.stringify(stored));
  await dispose();
}

function removeSupersededEntries(prefix: string, current: string): void {
  for (const entry of readdirSync(CACHE_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix) || entry.name === current) continue;
    const usedAt = statSync(join(CACHE_ROOT, entry.name, "complete.json"), { throwIfNoEntry: false })?.mtimeMs;
    if (usedAt !== undefined && Date.now() - usedAt > SUPERSEDED_ENTRY_MS) removeDirectory(join(CACHE_ROOT, entry.name));
  }
}

/**
 * A plain, not yet compressed capture of the recording, copied into this process's database and data directory.
 * The recording is played once per version of the recording code; tests may change or damage their copy.
 */
export async function prepareCapture(name: PreparedRecording): Promise<RecordedCapture> {
  const { source } = RECORDINGS[name];
  const key = sha256(await hashRecorder(), name, readFileSync(join(ROOT, source)), process.platform);
  const prefix = `capture-${name.replaceAll(/[^\w-]/g, "_")}-`;
  const entryName = `${prefix}${key.slice(0, 32)}`;
  const entry = await cacheEntry(entryName, async (directory) => {
    await build(name, key, directory);
    removeSupersededEntries(prefix, entryName);
  });
  const { capture, rows } = JSON.parse(readFileSync(join(entry, "capture.json"), "utf8")) as StoredCapture;
  const root = resolveDataDir();
  const absolute = (path: string) => join(root, path);
  const manifestPaths = capture.manifestPaths.map(absolute);
  for (const [position, path] of manifestPaths.entries()) {
    const stored = join(entry, "data", dirname(capture.manifestPaths[position]!));
    mkdirSync(dirname(path), { recursive: true });
    for (const file of readdirSync(stored)) if (basename(path) !== file) copyFileSync(join(stored, file), join(dirname(path), file));
    copyFileSync(join(stored, basename(path)), path);
    // A later copy at the same path is a new bundle for the compressor, which remembers bundles by path and time.
    const now = new Date();
    utimesSync(path, now, now);
    clearCaptureManifestCache(path);
  }
  await insertRows("sessions", mapPaths(rows.sessions, absolute));
  await insertRows("laps", mapPaths(rows.laps, absolute));
  for (const { lapId } of capture.laps) cacheDelete(lapId);
  return {
    ...capture, manifestPaths, laps: capture.laps.map((lap) => ({ ...lap, path: absolute(lap.path) })),
    dispose: async () => {
      await db.delete(laps).where(inArray(laps.sessionId, [...capture.sessionIds])).run();
      await db.delete(sessions).where(inArray(sessions.id, [...capture.sessionIds])).run();
      for (const { lapId } of capture.laps) cacheDelete(lapId);
      for (const path of manifestPaths) removeDirectory(dirname(path));
    },
  };
}
