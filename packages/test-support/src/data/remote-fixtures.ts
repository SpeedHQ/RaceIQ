import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { chmod, copyFile, link, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// CI resolves fixtures before installing dependencies, so this module may only use Bun and Node built-ins.

const PIN_PATH = "packages/test-fixtures/remote-fixtures.json";
const READ_ONLY = 0o444;
const WRITE_BITS = 0o222;
// An in-place edit moves the time, which tells a changed blob apart without hashing it.
const SEALED_TIME = new Date("2000-01-01T00:00:00Z");

interface RemoteFixturePin {
  repository: string;
  commit: string;
}

export interface RemoteFixtureOptions {
  root?: string;
  cacheDir?: string;
  overrideDir?: string;
}

export interface PullResult {
  matched: number;
  downloaded: number;
}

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

/** Tries again when the connection fails: a CI machine can lose its name lookup for a minute or two. */
async function fetchFixtures(args: string[], input?: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await git(args, input);
      return;
    } catch (error) {
      if (attempt === FETCH_ATTEMPTS || !(error instanceof Error) || !error.message.includes("unable to access")) throw error;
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

async function hashFile(path: string): Promise<string> {
  return (await git(["hash-object", "--no-filters", path])).trim();
}

function parseTree(listing: string): Map<string, string> {
  const blobs = new Map<string, string>();
  for (const entry of listing.split("\0")) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
    if (match?.[2]?.includes("/") && !match[2].startsWith(".github/")) blobs.set(match[2], match[1]!);
  }
  return blobs;
}

async function readTree(pin: RemoteFixturePin, cacheDir: string): Promise<Map<string, string>> {
  const cached = join(cacheDir, "trees", pin.commit);
  if (!existsSync(cached)) {
    const listing = await withRemote(pin, async (gitDir) => {
      await fetchFixtures([`--git-dir=${gitDir}`, "fetch", "--quiet", "--depth=1", "--no-tags", "--filter=blob:none", "origin", pin.commit]);
      return git([`--git-dir=${gitDir}`, "ls-tree", "-r", "-z", pin.commit]);
    });
    await writeAtomically(cached, (temporary) => writeFile(temporary, listing));
  }
  return parseTree(await readFile(cached, "utf8"));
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

async function downloadBlobs(pin: RemoteFixturePin, cacheDir: string, oids: string[]): Promise<void> {
  await withRemote(pin, async (gitDir) => {
    await fetchFixtures([`--git-dir=${gitDir}`, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "--stdin", "origin"], `${oids.join("\n")}\n`);
    for (const oid of oids) {
      const destination = blobPath(cacheDir, oid);
      if (existsSync(destination)) continue;
      await writeAtomically(destination, async (temporary) => {
        const proc = Bun.spawn(["git", `--git-dir=${gitDir}`, "cat-file", "blob", oid], { stdout: Bun.file(temporary), stderr: "pipe" });
        const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
        if (exitCode !== 0) throw new Error(`git cat-file failed for ${oid}: ${stderr.trim()}`);
        await seal(temporary);
      });
    }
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

async function placeFile(source: FixtureSource, target: string, path: string, cacheDir: string): Promise<void> {
  const [wanted, existing] = await Promise.all([
    stat(source.path, { bigint: true }),
    stat(target, { bigint: true }).catch(() => undefined),
  ]);
  if (existing) {
    if (source.shared && existing.ino === wanted.ino && existing.dev === wanted.dev) return;
    const present = await hashFile(target);
    if (present === source.oid) return;
    if (!(await isKnownContent(cacheDir, present))) {
      throw new Error(`${path} has local changes. Move it away, then run: bun run fixtures:pull "${path}"`);
    }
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
  return createHash("sha1").update(`blob ${existing.size}\0`).update(readFileSync(target)).digest("hex") === oid;
}

function matchPaths(available: Iterable<string>, patterns: string[]): string[] {
  const paths = [...available];
  if (patterns.length === 0) return paths;
  const selected = new Set<string>();
  for (const pattern of patterns) {
    const glob = new Bun.Glob(pattern);
    const matches = paths.filter((path) => path === pattern || glob.match(path));
    if (matches.length === 0) throw new Error(`No remote fixture matches "${pattern}"`);
    for (const path of matches) selected.add(path);
  }
  return [...selected];
}

export async function pullRemoteFixtures(patterns: string[] = [], options: RemoteFixtureOptions = {}): Promise<PullResult> {
  const root = options.root ?? resolve(import.meta.dir, "../../../..");
  const cacheDir = options.cacheDir ?? defaultCacheDir();
  const overrideDir = options.overrideDir ?? process.env.RACEIQ_FIXTURES_DIR;

  if (overrideDir) {
    const local = [...new Bun.Glob("*/**").scanSync({ cwd: overrideDir, onlyFiles: true })].map((path) => path.replaceAll("\\", "/"));
    const selected = matchPaths(local, patterns);
    for (const path of selected) {
      const source = join(overrideDir, path);
      const oid = await hashFile(source);
      await writeAtomically(overrideMarker(cacheDir, oid), (temporary) => writeFile(temporary, ""));
      await placeFile({ path: source, oid, shared: false }, join(root, path), path, cacheDir);
    }
    return { matched: selected.length, downloaded: 0 };
  }

  const pin = readPin(root);
  const tree = await readTree(pin, cacheDir);
  const selected = matchPaths(tree.keys(), patterns);
  const missing: string[] = [];
  for (const oid of new Set(selected.map((path) => tree.get(path)!))) {
    if (!(await hasIntactBlob(cacheDir, oid))) missing.push(oid);
  }
  if (missing.length > 0) await downloadBlobs(pin, cacheDir, missing);
  for (const path of selected) {
    const oid = tree.get(path)!;
    await placeFile({ path: blobPath(cacheDir, oid), oid, shared: true }, join(root, path), path, cacheDir);
  }
  return { matched: selected.length, downloaded: missing.length };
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
