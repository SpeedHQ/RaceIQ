import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { chmod, copyFile, link, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// CI resolves fixtures before installing dependencies, so this module may only use Bun and Node built-ins.

const PIN_PATH = "packages/test-fixtures/remote-fixtures.json";
const GAME_PACKS_REPOSITORY = "https://github.com/SpeedHQ/raceiq-game-packs";
export const GAME_PACKS_PIN_PATH = "packages/shared/data/game-packs.json";
const SHARED_TRACKS = "packages/shared/data/tracks";
/** Every track map, picture and data file of every game, stored in SpeedHQ/raceiq-game-packs. */
export const GAME_FILES = ["packages/game-*/assets/**", `${SHARED_TRACKS}/**`] as const;
const READ_ONLY = 0o444;
const WRITE_BITS = 0o222;
// An in-place edit moves the time, which tells a changed blob apart without hashing it.
const SEALED_TIME = new Date("2000-01-01T00:00:00Z");

interface RemoteFixturePin {
  repository: string;
  commit: string;
}

interface RemoteFixtureOptions {
  root?: string;
  cacheDir?: string;
  overrideDir?: string;
  /** Tries for each download when the connection fails. */
  attempts?: number;
}

interface GameFileOptions extends RemoteFixtureOptions {
  repository?: string;
}

interface PullResult {
  matched: number;
  downloaded: number;
}

interface GameFilePullResult extends PullResult {
  /** Files left alone because a developer changed them. */
  kept: string[];
}

/** Where a file of the source repository belongs in this repository. */
type Target = (path: string) => string;

const IGNORE_HEADING = "# Stored in SpeedHQ/raceiq-fixtures";

/** Repo-relative paths of the files stored in SpeedHQ/raceiq-fixtures: the `.gitignore` block naming it. */
export function remoteFixturePaths(root: string): string[] {
  if (!existsSync(resolve(root, ".gitignore"))) return [];
  const lines = readFileSync(resolve(root, ".gitignore"), "utf8").split(/\r?\n/);
  const heading = lines.findIndex((line) => line.startsWith(IGNORE_HEADING));
  if (heading < 0) return [];
  const paths: string[] = [];
  for (const line of lines.slice(heading + 1)) {
    if (!line.startsWith("/")) break;
    paths.push(line.slice(1));
  }
  return paths;
}

async function git(args: string[], stdin?: string): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) throw new Error(`git ${args.find((arg) => !arg.startsWith("-"))} failed: ${stderr.trim()}`);
  return stdout;
}

const FETCH_ATTEMPTS = 5;
const PARALLEL_BLOBS = 8;

/** Tries again when the connection fails: a CI machine can lose its name lookup for a minute or two. */
async function fetchFixtures(args: string[], attempts: number, input?: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await git(args, input);
      return;
    } catch (error) {
      if (attempt >= attempts || !(error instanceof Error) || !error.message.includes("unable to access")) throw error;
      console.warn(`${error.message}; retrying in ${attempt * 10}s`);
      await Bun.sleep(attempt * 10_000);
    }
  }
}

async function writeAtomically(destination: string, write: (temporary: string) => Promise<void>): Promise<void> {
  await mkdir(dirname(destination), { recursive: true });
  const temporary = `${destination}.${randomUUID()}`;
  try {
    await write(temporary);
    await rename(temporary, destination);
  } catch (error) {
    // Windows refuses to rename over a read-only file; a parallel pull of the same pin already placed it.
    if (!existsSync(destination)) throw error;
  } finally {
    await rm(temporary, { force: true });
  }
}

async function withRemote<T>(pin: RemoteFixturePin, use: (gitDir: string) => Promise<T>): Promise<T> {
  const gitDir = await mkdtemp(join(tmpdir(), "raceiq-fixtures-"));
  try {
    await git(["init", "--quiet", "--bare", gitDir]);
    await git([`--git-dir=${gitDir}`, "remote", "add", "origin", pin.repository]);
    await git([`--git-dir=${gitDir}`, "config", "remote.origin.promisor", "true"]);
    await git([`--git-dir=${gitDir}`, "config", "remote.origin.partialclonefilter", "blob:none"]);
    return await use(gitDir);
  } finally {
    await rm(gitDir, { recursive: true, force: true });
  }
}

async function seal(path: string): Promise<void> {
  await chmod(path, 0o644);
  await utimes(path, SEALED_TIME, SEALED_TIME);
  await chmod(path, READ_ONLY);
}

/** The name git gives a file with this content. */
function blobOid(content: Uint8Array): string {
  return createHash("sha1").update(`blob ${content.byteLength}\0`).update(content).digest("hex");
}

async function hashFile(path: string): Promise<string> {
  return blobOid(await readFile(path));
}

const samePath: Target = (path) => path;

/** Pictures and track maps, which a build may leave to the packs. Lists and corner data go to the metadata package. */
const HEAVY_FILE = /^[^/]+\/(?:images\/|tracks\/(?:source\/|[^/]+\.svg$))|^ac-evo\/tracks\/eifel\./;

/** Where a file of raceiq-game-packs goes in this repository. */
export const gameFilePlacement: Target = (path) => {
  if (path.startsWith("shared/")) return `packages/shared/data/${path.slice("shared/".length)}`;
  const slash = path.indexOf("/");
  return `packages/game-${path.slice(0, slash)}${HEAVY_FILE.test(path) ? "" : "-metadata"}/assets/${path.slice(slash + 1)}`;
};

/** A pattern can cover files of both packages of a game, for example `acc/**`. */
function gameFilePattern(pattern: string): string {
  if (pattern.startsWith("packages/") || pattern.startsWith("shared/")) return pattern.replace(/^shared\//, "packages/shared/data/");
  const slash = pattern.indexOf("/");
  const game = `game-${pattern.slice(0, slash)}`;
  return `packages/{${game},${game}-metadata}/assets/${pattern.slice(slash + 1)}`;
}

function parseTree(listing: string, target: Target = samePath): Map<string, string> {
  const blobs = new Map<string, string>();
  for (const entry of listing.split("\0")) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
    if (match?.[2]?.includes("/") && !match[2].startsWith(".github/")) blobs.set(target(match[2]), match[1]!);
  }
  return blobs;
}

async function readTree(pin: RemoteFixturePin, cacheDir: string, attempts: number, target: Target): Promise<Map<string, string>> {
  const cached = join(cacheDir, "trees", pin.commit);
  if (!existsSync(cached)) {
    const listing = await withRemote(pin, async (gitDir) => {
      await fetchFixtures([`--git-dir=${gitDir}`, "fetch", "--quiet", "--depth=1", "--no-tags", "--filter=blob:none", "origin", pin.commit], attempts);
      return git([`--git-dir=${gitDir}`, "ls-tree", "-r", "-z", pin.commit]);
    });
    await writeAtomically(cached, (temporary) => writeFile(temporary, listing));
  }
  return parseTree(await readFile(cached, "utf8"), target);
}

function defaultCacheDir(): string {
  return process.env.RACEIQ_FIXTURES_CACHE ?? join(homedir(), ".cache", "raceiq", "fixtures");
}

function readPin(root: string): RemoteFixturePin {
  return JSON.parse(readFileSync(join(root, PIN_PATH), "utf8")) as RemoteFixturePin;
}

function blobPath(cacheDir: string, oid: string): string {
  return join(cacheDir, "blobs", oid);
}

async function downloadBlobs(pin: RemoteFixturePin, cacheDir: string, oids: string[], attempts: number): Promise<void> {
  await withRemote(pin, async (gitDir) => {
    await fetchFixtures([`--git-dir=${gitDir}`, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "--stdin", "origin"], attempts, `${oids.join("\n")}\n`);
    const queue = [...oids];
    const results = await Promise.allSettled(Array.from({ length: PARALLEL_BLOBS }, async () => {
      for (let oid = queue.pop(); oid; oid = queue.pop()) await extractBlob(gitDir, cacheDir, oid);
    }));
    for (const result of results) if (result.status === "rejected") throw result.reason;
  });
}

async function extractBlob(gitDir: string, cacheDir: string, oid: string): Promise<void> {
  const destination = blobPath(cacheDir, oid);
  if (existsSync(destination)) return;
  await writeAtomically(destination, async (temporary) => {
    const proc = Bun.spawn(["git", `--git-dir=${gitDir}`, "cat-file", "blob", oid], { stdout: Bun.file(temporary), stderr: "pipe" });
    const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    if (exitCode !== 0) throw new Error(`git cat-file failed for ${oid}: ${stderr.trim()}`);
    await seal(temporary);
  });
}

/** Whether the cache holds the blob; one that was edited through a hardlink is dropped. */
async function hasIntactBlob(cacheDir: string, oid: string): Promise<boolean> {
  const path = blobPath(cacheDir, oid);
  const info = await stat(path).catch(() => undefined);
  if (!info) return false;
  if ((info.mode & WRITE_BITS) === 0 && info.mtimeMs === SEALED_TIME.getTime()) return true;
  if ((await hashFile(path)) === oid) {
    await seal(path);
    return true;
  }
  await rm(path, { force: true });
  return false;
}

function overrideMarker(cacheDir: string, oid: string): string {
  return join(cacheDir, "overrides", oid);
}

/** Whether a pull placed this content before, so replacing it loses no work. */
async function isKnownContent(cacheDir: string, oid: string): Promise<boolean> {
  if (existsSync(blobPath(cacheDir, oid)) || existsSync(overrideMarker(cacheDir, oid))) return true;
  const trees = join(cacheDir, "trees");
  for (const commit of await readdir(trees).catch(() => [])) {
    if ((await readFile(join(trees, commit), "utf8")).includes(` blob ${oid}\t`)) return true;
  }
  return false;
}

interface FixtureSource {
  path: string;
  oid: string;
  /** Override files stay the contributor's own, so they are copied. */
  shared: boolean;
}

/** Puts a file in place; false when the existing one is a developer's own work, which stays. */
async function placeFile(source: FixtureSource, target: string, cacheDir: string): Promise<boolean> {
  const [wanted, existing] = await Promise.all([
    stat(source.path, { bigint: true }),
    stat(target, { bigint: true }).catch(() => undefined),
  ]);
  if (existing) {
    if (source.shared && existing.ino === wanted.ino && existing.dev === wanted.dev) return true;
    const present = await hashFile(target);
    if (present === source.oid) return true;
    if (!(await isKnownContent(cacheDir, present))) return false;
    await rm(target, { force: true });
  }
  await writeAtomically(target, async (temporary) => {
    if (source.shared) {
      const linked = await link(source.path, temporary).then(() => true, () => false);
      if (linked) return;
    }
    await copyFile(source.path, temporary);
    await chmod(temporary, READ_ONLY);
  });
  return true;
}

/**
 * Whether a remote fixture is present with the pinned content. A writable file is a
 * developer's own copy and counts as current, as does everything under an override.
 */
export function isCurrentRemoteFixture(root: string, path: string): boolean {
  const target = resolve(root, path);
  const existing = statSync(target, { bigint: true, throwIfNoEntry: false });
  if (!existing) return false;
  if (process.env.RACEIQ_FIXTURES_DIR || (Number(existing.mode) & WRITE_BITS) !== 0) return true;
  const cacheDir = defaultCacheDir();
  const tree = join(cacheDir, "trees", readPin(root).commit);
  if (!existsSync(tree)) return false;
  const oid = parseTree(readFileSync(tree, "utf8")).get(path);
  if (!oid) return false;
  const cached = statSync(blobPath(cacheDir, oid), { bigint: true, throwIfNoEntry: false });
  if (cached?.ino === existing.ino && cached.dev === existing.dev) return true;
  return blobOid(readFileSync(target)) === oid;
}

function matchPaths(available: Iterable<string>, patterns: string[]): string[] {
  const paths = [...available];
  if (patterns.length === 0) return paths;
  const selected = new Set<string>();
  for (const pattern of patterns) {
    const glob = new Bun.Glob(pattern);
    const matches = paths.filter((path) => path === pattern || glob.match(path));
    if (matches.length === 0) throw new Error(`No remote file matches "${pattern}"`);
    for (const path of matches) selected.add(path);
  }
  return [...selected];
}

interface PullOptions {
  root: string;
  cacheDir: string;
  overrideDir: string | undefined;
  attempts: number;
  target: Target;
  readPin(): RemoteFixturePin;
}

interface Pulled extends GameFilePullResult {
  /** Files of the pinned commit; null when they came from a local checkout. */
  tree: Map<string, string> | null;
}

async function pullLocal(overrideDir: string, patterns: string[], { root, cacheDir, target }: PullOptions): Promise<Pulled> {
  const local = new Map([...new Bun.Glob("*/**").scanSync({ cwd: overrideDir, onlyFiles: true })].map((file) => {
    const path = file.replaceAll("\\", "/");
    return [target(path), join(overrideDir, path)];
  }));
  const selected = matchPaths(local.keys(), patterns);
  const kept: string[] = [];
  for (const path of selected) {
    const source = local.get(path)!;
    const oid = await hashFile(source);
    const marker = overrideMarker(cacheDir, oid);
    if (!existsSync(marker)) await writeAtomically(marker, (temporary) => writeFile(temporary, ""));
    if (!(await placeFile({ path: source, oid, shared: false }, join(root, path), cacheDir))) kept.push(path);
  }
  return { matched: selected.length, downloaded: 0, kept, tree: null };
}

async function pull(patterns: string[], options: PullOptions): Promise<Pulled> {
  const { root, cacheDir, overrideDir, attempts, target } = options;
  if (overrideDir) return pullLocal(overrideDir, patterns, options);

  const pin = options.readPin();
  const tree = await readTree(pin, cacheDir, attempts, target);
  const selected = matchPaths(tree.keys(), patterns);
  const missing: string[] = [];
  for (const oid of new Set(selected.map((path) => tree.get(path)!))) {
    if (!(await hasIntactBlob(cacheDir, oid))) missing.push(oid);
  }
  if (missing.length > 0) await downloadBlobs(pin, cacheDir, missing, attempts);
  const kept: string[] = [];
  for (const path of selected) {
    const oid = tree.get(path)!;
    if (!(await placeFile({ path: blobPath(cacheDir, oid), oid, shared: true }, join(root, path), cacheDir))) kept.push(path);
  }
  return { matched: selected.length, downloaded: missing.length, kept, tree };
}

function pullOptions(options: RemoteFixtureOptions): Pick<PullOptions, "root" | "cacheDir" | "attempts"> {
  return {
    root: options.root ?? resolve(import.meta.dir, "../../../.."),
    cacheDir: options.cacheDir ?? defaultCacheDir(),
    attempts: options.attempts ?? FETCH_ATTEMPTS,
  };
}

/** Whether an earlier pull put exactly this file here, so that removing it loses no work. */
async function wasPlaced(cacheDir: string, path: string, oid: string): Promise<boolean> {
  const trees = join(cacheDir, "trees");
  for (const commit of await readdir(trees).catch(() => [])) {
    if (parseTree(await readFile(join(trees, commit), "utf8"), gameFilePlacement).get(path) === oid) return true;
  }
  return false;
}

/** Deletes files of an earlier pin that the current one no longer has. */
async function removeDroppedFiles(root: string, cacheDir: string, tree: Map<string, string>): Promise<void> {
  for (const file of GAME_FILES.flatMap((files) => [...new Bun.Glob(files).scanSync({ cwd: root, onlyFiles: true })])) {
    const path = file.replaceAll("\\", "/");
    if (!tree.has(path) && await wasPlaced(cacheDir, path, await hashFile(join(root, path)))) await rm(join(root, path), { force: true });
  }
}

/** Downloads the game files of the pinned pack repository commit into `packages/game-<gameId>/assets` and `packages/shared/data/tracks`. */
export async function pullGameFiles(patterns: string[] = [], options: GameFileOptions = {}): Promise<GameFilePullResult> {
  const base = pullOptions(options);
  const { matched, downloaded, kept, tree } = await pull(patterns.map(gameFilePattern), {
    ...base,
    overrideDir: options.overrideDir ?? process.env.RACEIQ_GAME_PACKS_DIR,
    target: gameFilePlacement,
    readPin: () => ({
      repository: options.repository ?? GAME_PACKS_REPOSITORY,
      commit: (JSON.parse(readFileSync(join(base.root, GAME_PACKS_PIN_PATH), "utf8")) as { sourceCommit: string }).sourceCommit,
    }),
  });
  if (tree && patterns.length === 0) await removeDroppedFiles(base.root, base.cacheDir, tree);
  if (kept.length > 0) {
    console.warn(`Kept your changes to game files, which git ignores here; copy them to a raceiq-game-packs clone to publish them, or delete them to get the pinned files back:\n${kept.map((path) => `  ${path}`).join("\n")}`);
  }
  return { matched, downloaded, kept };
}

const isGameFilePattern = (pattern: string): boolean => /^packages\/(?:game-[^/]+\/assets|shared\/data\/tracks)\//.test(pattern);

export async function pullRemoteFixtures(patterns: string[] = [], options: RemoteFixtureOptions = {}): Promise<PullResult> {
  const gamePatterns = patterns.filter(isGameFilePattern);
  const total = { matched: 0, downloaded: 0 };
  if (gamePatterns.length > 0) {
    const { root, cacheDir, attempts } = options;
    const everything = GAME_FILES.every((pattern) => gamePatterns.includes(pattern));
    const games = await pullGameFiles(everything ? [] : gamePatterns, { root, cacheDir, attempts });
    total.matched += games.matched;
    total.downloaded += games.downloaded;
    if (gamePatterns.length === patterns.length) return total;
  }

  const base = pullOptions(options);
  const { matched, downloaded, kept } = await pull(patterns.filter((pattern) => !isGameFilePattern(pattern)), {
    ...base,
    overrideDir: options.overrideDir ?? process.env.RACEIQ_FIXTURES_DIR,
    target: samePath,
    readPin: () => readPin(base.root),
  });
  if (kept.length > 0) throw new Error(`${kept[0]} has local changes. Move it away, then run: bun run fixtures:pull "${kept[0]}"`);
  return { matched: total.matched + matched, downloaded: total.downloaded + downloaded };
}

if (import.meta.main) {
  try {
    const result = await pullRemoteFixtures(process.argv.slice(2));
    console.log(`Fixtures ready: ${result.matched} files, ${result.downloaded} downloaded.`);
  } catch (error) {
    console.error(`Fixture pull failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
