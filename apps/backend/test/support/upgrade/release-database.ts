import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { encodeMetaFrame, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { cacheEntry, sha256 } from "../content-cache";
import { cloneReleaseData } from "./clone-release-data";
import { ROOT, command, upgradeEnvironment } from "./upgrade-server";
import Database from "libsql";

export const CLASSIFICATION_BASELINE = "v0.19.2";

export interface ReleaseFixture {
  gameId: string;
  paths: string[];
}

/** Parts of the release that neither its install nor its seeder reads. */
const UNUSED_RELEASE_PATHS = [".claude", "assets", "test/artifacts"];

/** The pinned release with its own locked dependencies, limited to what its seeder needs. */
function releaseCheckout(commit: string, builderHash: string): Promise<string> {
  return cacheEntry(`release-${sha256(commit, builderHash).slice(0, 32)}`, async (directory) => {
    const archive = join(directory, "release.tar");
    await command(["git", "archive", "--format=tar", `--output=${archive}`, commit, "--", ".", ...UNUSED_RELEASE_PATHS.map((path) => `:(exclude,top)${path}`)]);
    const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
    await command([tar, "-xf", archive, "-C", directory]);
    rmSync(archive);
    // Lifecycle scripts only install Git hooks.
    await command([await releaseBun(directory), "install", "--frozen-lockfile", "--production", "--ignore-scripts", "--filter", "@raceiq/backend"], directory);
  });
}

/** The historical release's own Bun version, which its frozen lockfile requires. */
async function releaseBun(releaseDir: string): Promise<string> {
  const { packageManager } = JSON.parse(readFileSync(join(releaseDir, "package.json"), "utf8")) as { packageManager: string };
  if (!/^bun@\d+\.\d+\.\d+$/.test(packageManager)) throw new Error("Historical release must pin an exact Bun version");
  return (await command([process.execPath, "x", packageManager, "--print", "process.execPath"], releaseDir)).trim();
}

/**
 * Fill `dataDir` with historical rows written by the pinned release's real parser and storage path.
 * The release seeds each combination of commit, game, fixture bytes and seeding code once; every caller gets its own copy.
 */
export async function seedReleaseDatabase(dataDir: string, { gameId, paths }: ReleaseFixture): Promise<void> {
  const commit = (await command(["git", "rev-parse", "--verify", `${CLASSIFICATION_BASELINE}^{commit}`])).trim();
  const builderHash = sha256(readFileSync(import.meta.path), process.platform, process.arch);
  const key = sha256(commit, builderHash, gameId, ...paths.map((path) => readFileSync(path)));
  const entry = await cacheEntry(`data-${key.slice(0, 32)}`, async (directory) => {
    const releaseDir = await releaseCheckout(commit, builderHash);
    console.log(`[Release data] ${CLASSIFICATION_BASELINE} seeds ${gameId} from ${paths.map((path) => basename(path)).join(", ")} into ${directory}`);
    await command([await releaseBun(releaseDir), "apps/backend/scripts/data/seed-db.ts", `--games=${gameId}`, `--fixtures=${paths.join(",")}`],
      releaseDir, upgradeEnvironment(join(directory, "data")));
  });
  await cloneReleaseData(join(entry, "data"), dataDir);
}

/** The Tourist recording is stored in two parts; the seeder reads one file. */
export function writeTouristFixture(directory: string): string {
  const fixture = join(directory, "ac-evo-tourist.bin.gz");
  writeFileSync(fixture, Buffer.concat([1, 2].map((part) =>
    readFileSync(join(ROOT, `packages/test-fixtures/artifacts/sessions/ac-evo-tourist-2026-10-10.bin.gz.part${part}`)),
  )));
  return fixture;
}

/** Create captured ACC data ending after third-lap trigger; avoids post-reset detector drift. */
export function createAccMigrationFixture(temporary: string): string {
  const source = gunzipSync(readFileSync(join(ROOT, "packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz")));
  const triggerOffset = 63_967_244;
  const triggerLength = source.readUInt32LE(triggerOffset);
  const endOffset = triggerOffset + 4 + triggerLength;
  let frameCount = 0;
  for (const record of iterateSessionCaptureRecords(source)) {
    if (record.endOffset > endOffset) break;
    if (record.kind === "frame") frameCount++;
  }
  const cropped = Buffer.concat([encodeMetaFrame(frameCount), source.subarray(12, endOffset)]);
  const fixture = join(temporary, "acc-third-lap.bin.gz");
  writeFileSync(fixture, gzipSync(cropped));
  return fixture;
}

/** Prepare legacy fixture files in organized locations without upgrading legacy database schema. */
export async function prepareOrganizedReleaseData(dataDir: string): Promise<void> {
  const database = new Database(join(dataDir, "app.db"));
  try {
    const sessions = database.prepare("SELECT DISTINCT game_id,ownership,raw_file FROM sessions WHERE raw_file IS NOT NULL")
      .all() as Array<{ game_id: string; ownership: string | null; raw_file: string }>;
    const recordingDirectory = join(dataDir, "sessions");
    for (const session of sessions) {
      const owner = session.ownership === "others" ? "others" : "own";
      const destination = join(recordingDirectory, session.game_id, owner, basename(session.raw_file));
      if (destination !== session.raw_file) {
        mkdirSync(dirname(destination), { recursive: true });
        renameSync(session.raw_file, destination);
        database.prepare("UPDATE sessions SET raw_file=? WHERE raw_file=?").run(destination, session.raw_file);
      }
    }
    const settingsPath = join(dataDir, "settings.json");
    const settings = await Bun.file(settingsPath).json();
    await Bun.write(settingsPath, JSON.stringify({ ...settings, recordingDirectory }));
  } finally {
    database.close();
  }
}
