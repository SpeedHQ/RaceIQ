import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { iterateSessionFrames } from "@raceiq/capture-formats/session/framing";
import { convertSeedFramesToSparse } from "@raceiq/tooling-data/data/seed-capture-conversion";
import Database from "libsql";
import { expect } from "bun:test";
import { initServerGameAdapters } from "../../../src/games/init";
import { cloneReleaseData } from "./clone-release-data";
import { removeProcessDirectory } from "./process";
import { createAccMigrationFixture, prepareOrganizedReleaseData, seedReleaseDatabase } from "./release-database";
import { ROOT, command, upgradeEnvironment } from "./upgrade-server";

const SESSIONS = join(ROOT, "packages/test-fixtures/artifacts/sessions");
const ACC_RECORDING = join(SESSIONS, "acc-2026-04-23T16-42-16-158Z.bin.gz");
const temporaryDirectories: string[] = [];
let shared: Promise<string> | undefined;
let accFixture: Promise<string> | undefined;
// Later schema versions add lap columns; upgrades only have to preserve the ones the release wrote.
let releaseLapColumns = new Set<string>();

function sharedDirectory(): Promise<string> {
  shared ??= mkdtemp(join(tmpdir(), "raceiq-classification-upgrade-"));
  return shared;
}

function supportedAccFixture(): Promise<string> {
  accFixture ??= sharedDirectory().then(createAccMigrationFixture);
  return accFixture;
}

const releases = {
  acc: { gameId: "acc", assignDriver: true, fixture: supportedAccFixture },
  f1: { gameId: "f1-2025", assignDriver: true, fixture: async () => join(SESSIONS, "f1-2025-2026-04-22T11-42-43-029Z.bin.gz") },
  ambiguousAcc: { gameId: "acc", assignDriver: false, fixture: async () => ACC_RECORDING },
  sparseAcc: { gameId: "acc", assignDriver: false, fixture: sparseAccFixture },
} as const;

async function sparseAccFixture(): Promise<string> {
  initServerGameAdapters();
  const sparse = await convertSeedFramesToSparse("acc", iterateSessionFrames(gunzipSync(Buffer.from(await Bun.file(ACC_RECORDING).arrayBuffer()))));
  temporaryDirectories.push(join(sparse.path, ".."));
  return sparse.path;
}

const prepared = new Map<keyof typeof releases, Promise<string>>();

async function prepare(name: keyof typeof releases): Promise<string> {
  const { gameId, assignDriver, fixture } = releases[name];
  const dataDir = join(await sharedDirectory(), name);
  await seedReleaseDatabase(dataDir, { gameId, paths: [await fixture()] });
  await prepareOrganizedReleaseData(dataDir);
  const database = new Database(join(dataDir, "app.db"));
  try {
    releaseLapColumns = new Set((database.prepare("PRAGMA table_info(laps)").all() as Array<{ name: string }>).map(({ name }) => name));
    // Assign a driver explicitly; ordinary startup separately backfills legacy NULL profiles.
    if (assignDriver) database.exec("UPDATE laps SET profile_id=1 WHERE profile_id IS NULL;");
  } finally {
    database.close();
  }
  return dataDir;
}

function baseline(name: keyof typeof releases): Promise<string> {
  let source = prepared.get(name);
  if (!source) prepared.set(name, source = prepare(name));
  return source;
}

export async function prepareBaselines(...names: (keyof typeof releases)[]): Promise<void> {
  await Promise.all(names.map(baseline));
}

/** Copy data the old release wrote into `dataDir`. Each kind is prepared once per test file. */
export async function cloneBaseline(name: keyof typeof releases, dataDir: string): Promise<void> {
  await cloneReleaseData(await baseline(name), dataDir);
}

/** The same ACC recording imported by the current code. */
export async function importCurrentAcc(): Promise<{ classifications: unknown[]; rawSource: string }> {
  const dataDir = join(await sharedDirectory(), "fresh-data");
  await command([process.execPath, "run", "db:seed", "--games=acc", `--fixtures=${await supportedAccFixture()}`], ROOT, upgradeEnvironment(dataDir));
  const database = new Database(join(dataDir, "app.db"));
  try {
    const { raw_file: rawSource } = database.prepare("SELECT raw_file FROM sessions WHERE EXISTS(SELECT 1 FROM laps WHERE laps.session_id=sessions.id) ORDER BY id LIMIT 1").get() as { raw_file: string };
    return { classifications: database.prepare("SELECT lap_number,classification FROM laps ORDER BY lap_number").all(), rawSource };
  } finally {
    database.close();
  }
}

export async function removeBaselines(): Promise<void> {
  if (shared) temporaryDirectories.push(await shared);
  shared = undefined;
  accFixture = undefined;
  prepared.clear();
  for (const directory of temporaryDirectories.splice(0)) await removeProcessDirectory(directory);
}

export function preservedLaps(database: InstanceType<typeof Database>) {
  return database.prepare("SELECT * FROM laps ORDER BY id").all().map((row) => {
    const { classification: _classification, is_valid: _valid, invalid_reason: _reason,
      capture_chunk_id: _captureChunk, source_frame_start: _sourceFrameStart, source_frame_count: _sourceFrameCount,
      tyre_compound: _tyreCompound, native_sector_times: _nativeSectorTimes, experiment_run_id: experimentRunId, experiment_outing: _experimentOuting,
      timing_source: timingSource, ...preserved } = row as Record<string, unknown>;
    expect(experimentRunId ?? null).toBeNull();
    expect(timingSource ?? null).toBeNull();
    return Object.fromEntries(Object.entries(preserved).filter(([column]) => releaseLapColumns.has(column)));
  });
}

export async function sourceChecksums(database: InstanceType<typeof Database>) {
  const sources = database.prepare("SELECT DISTINCT raw_file FROM sessions WHERE raw_file IS NOT NULL ORDER BY raw_file").all() as Array<{ raw_file: string }>;
  const checksums = [];
  for (const source of sources) {
    const hash = new Bun.CryptoHasher("sha256");
    for await (const chunk of Bun.file(source.raw_file).stream()) hash.update(chunk);
    checksums.push({ rawFile: source.raw_file, sha256: hash.digest("hex") });
  }
  return checksums;
}
