import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { replaceGameFile } from "../../../src/data/replace-game-file";

const TOOL = resolve(import.meta.dir, "../../../src/data/remote-fixtures.ts");
const RECORDING = "recordings/lap.bin.gz";
const OTHER = "models/car.glb";
let sandbox: string;
let remote: string;

function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", "-C", remote, "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

function write(base: string, path: string, content: string): void {
  mkdirSync(dirname(join(base, path)), { recursive: true });
  writeFileSync(join(base, path), content);
}

function publish(content: string): string {
  write(remote, RECORDING, content);
  git("add", "-A");
  git("commit", "-q", "-m", content);
  return git("rev-parse", "HEAD");
}

function worktree(name: string, commit: string): string {
  const root = join(sandbox, name);
  write(root, "packages/test-fixtures/remote-fixtures.json", JSON.stringify({ repository: pathToFileURL(remote).href, commit }));
  return root;
}

function pull(root: string, patterns: string[] = [], env: Record<string, string> = {}) {
  return runPull("pullRemoteFixtures", patterns, { root }, env);
}

const TRACK = "acc/tracks/monza.track.svg";
const PLACED_TRACK = "packages/game-acc/assets/tracks/monza.track.svg";

function publishGameFile(path: string, content: string): string {
  write(remote, path, content);
  git("add", "-A");
  git("commit", "-q", "-m", content);
  return git("rev-parse", "HEAD");
}

function pullGames(root: string, sourceCommit: string, patterns: string[] = [], env: Record<string, string> = {}) {
  write(root, "packages/shared/data/game-packs.json", JSON.stringify({ packageVersion: "1.0.0", sourceCommit }));
  return runPull("pullGameFiles", patterns, { root, repository: pathToFileURL(remote).href, attempts: 1 }, env);
}

async function runPull(name: string, patterns: string[], options: object, env: Record<string, string>) {
  const script = `import { ${name} } from ${JSON.stringify(TOOL)};
    try { console.log(JSON.stringify(await ${name}(${JSON.stringify(patterns)}, ${JSON.stringify(options)}))); }
    catch (error) { console.error(error.message); process.exit(1); }`;
  const proc = Bun.spawn([process.execPath, "-e", script], {
    env: { ...process.env, RACEIQ_FIXTURES_DIR: "", RACEIQ_GAME_PACKS_DIR: "", RACEIQ_FIXTURES_CACHE: join(sandbox, "cache"), ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { exitCode, stderr, result: stdout ? JSON.parse(stdout) : undefined };
}

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "raceiq-remote-fixtures-"));
  remote = join(sandbox, "remote");
  mkdirSync(remote);
  git("init", "-q", "-b", "main");
  git("config", "uploadpack.allowFilter", "true");
  git("config", "uploadpack.allowAnySHA1InWant", "true");
  write(remote, OTHER, "model");
});

afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

test("downloads only requested files and shares them with a second worktree while offline", async () => {
  const commit = publish("first");
  const first = worktree("first", commit);
  expect(await pull(first, ["recordings/*"])).toMatchObject({ exitCode: 0, result: { matched: 1, downloaded: 1 } });
  expect(readFileSync(join(first, RECORDING), "utf8")).toBe("first");
  expect(existsSync(join(first, OTHER))).toBe(false);

  const second = worktree("second", commit);
  rmSync(remote, { recursive: true, force: true });
  expect(await pull(second, ["recordings/*"])).toMatchObject({ exitCode: 0, result: { matched: 1, downloaded: 0 } });
  expect(readFileSync(join(second, RECORDING), "utf8")).toBe("first");

  const uncached = await pull(second, [OTHER]);
  expect(uncached.exitCode).toBe(1);
  expect(existsSync(join(second, OTHER))).toBe(false);
});

test("a corrupt download places and caches nothing, and a retry recovers", async () => {
  const root = worktree("corrupt", publish("intact recording"));
  const oid = git("rev-parse", `HEAD:${RECORDING}`);
  const objectPath = join(remote, ".git/objects", oid.slice(0, 2), oid.slice(2));
  const intact = readFileSync(objectPath);
  rmSync(objectPath, { force: true });
  writeFileSync(objectPath, intact.subarray(0, intact.length - 8));

  expect((await pull(root, [RECORDING])).exitCode).toBe(1);
  expect(existsSync(join(root, RECORDING))).toBe(false);
  expect(existsSync(join(sandbox, "cache/blobs", oid))).toBe(false);

  writeFileSync(objectPath, intact);
  expect(await pull(root, [RECORDING])).toMatchObject({ exitCode: 0, result: { downloaded: 1 } });
  expect(readFileSync(join(root, RECORDING), "utf8")).toBe("intact recording");
});

test("parallel pulls into the same worktree all succeed and leave no partial files", async () => {
  const root = worktree("parallel", publish("content"));
  const pulls = await Promise.all(Array.from({ length: 4 }, () => pull(root)));
  expect(pulls.map((entry) => entry.stderr)).toEqual(["", "", "", ""]);
  expect(readdirSync(join(root, "recordings"))).toEqual(["lap.bin.gz"]);
  expect(readFileSync(join(root, RECORDING), "utf8")).toBe("content");
});

test("moving the pin replaces the file, and an older pin still resolves", async () => {
  const oldCommit = publish("old");
  const newCommit = publish("new");
  const root = worktree("pinned", oldCommit);
  await pull(root);
  worktree("pinned", newCommit);
  expect((await pull(root)).exitCode).toBe(0);
  expect(readFileSync(join(root, RECORDING), "utf8")).toBe("new");
  worktree("pinned", oldCommit);
  expect((await pull(root)).exitCode).toBe(0);
  expect(readFileSync(join(root, RECORDING), "utf8")).toBe("old");
});

test("keeps a developer's edited fixture and protects the shared cache from writes", async () => {
  const root = worktree("edited", publish("original"));
  await pull(root);
  // CI runs as root, which can write to read-only files, so check the mode instead of a failed write.
  expect(statSync(join(root, RECORDING)).mode & 0o222).toBe(0);
  rmSync(join(root, RECORDING), { force: true });
  write(root, RECORDING, "my edit");
  const refused = await pull(root, [RECORDING]);
  expect(refused.exitCode).toBe(1);
  expect(refused.stderr).toContain("has local changes");
  expect(readFileSync(join(root, RECORDING), "utf8")).toBe("my edit");
});

test("keeps an edited fixture that is still read-only", async () => {
  const root = worktree("edited-readonly", publish("original"));
  write(root, RECORDING, "my edit");
  chmodSync(join(root, RECORDING), 0o444);
  expect((await pull(root, [RECORDING])).stderr).toContain("has local changes");
  expect(readFileSync(join(root, RECORDING), "utf8")).toBe("my edit");
});

test("an edit written through to the shared cache never reaches another worktree", async () => {
  const commit = publish("original");
  const root = worktree("editor", commit);
  await pull(root);
  chmodSync(join(root, RECORDING), 0o644);
  writeFileSync(join(root, RECORDING), "tampered");
  const other = worktree("other", commit);
  expect(await pull(other, [RECORDING])).toMatchObject({ exitCode: 0, result: { downloaded: 1 } });
  expect(readFileSync(join(other, RECORDING), "utf8")).toBe("original");
  expect((await pull(root, [RECORDING])).stderr).toContain("has local changes");
  expect(readFileSync(join(root, RECORDING), "utf8")).toBe("tampered");
});

test("the test preload sees a fixture left over from an older pin as outdated", async () => {
  const newCommit = (publish("old"), publish("new"));
  const oldCommit = git("rev-parse", "HEAD~1");
  const root = worktree("stale", oldCommit);
  await pull(root);
  const isCurrent = () => Bun.spawnSync([process.execPath, "-e", `import { isCurrentRemoteFixture } from ${JSON.stringify(TOOL)};
    console.log(isCurrentRemoteFixture(${JSON.stringify(root)}, ${JSON.stringify(RECORDING)}));`], {
    env: { ...process.env, RACEIQ_FIXTURES_DIR: "", RACEIQ_FIXTURES_CACHE: join(sandbox, "cache") },
  }).stdout.toString().trim();
  expect(isCurrent()).toBe("true");
  worktree("stale", newCommit);
  expect(isCurrent()).toBe("false");
  await pull(root);
  expect(isCurrent()).toBe("true");
});

test("RACEIQ_FIXTURES_DIR supplies unmerged fixtures without the network", async () => {
  const root = worktree("override", "0".repeat(40));
  const local = join(sandbox, "checkout");
  write(local, "recordings/unmerged.bin.gz", "unmerged");
  expect((await pull(root, ["recordings/*"], { RACEIQ_FIXTURES_DIR: local })).exitCode).toBe(0);
  expect(readFileSync(join(root, "recordings/unmerged.bin.gz"), "utf8")).toBe("unmerged");
});

test("override files are copies that a later pull may replace", async () => {
  const root = worktree("override-replaced", publish("merged"));
  const local = join(sandbox, "checkout");
  write(local, RECORDING, "unmerged");
  await pull(root, [RECORDING], { RACEIQ_FIXTURES_DIR: local });
  write(local, RECORDING, "unmerged, revised");
  expect(readFileSync(join(root, RECORDING), "utf8")).toBe("unmerged");
  expect((await pull(root, [RECORDING], { RACEIQ_FIXTURES_DIR: local })).exitCode).toBe(0);
  expect(readFileSync(join(root, RECORDING), "utf8")).toBe("unmerged, revised");
  expect((await pull(root, [RECORDING])).exitCode).toBe(0);
  expect(readFileSync(join(root, RECORDING), "utf8")).toBe("merged");
});

test("an unknown fixture name fails instead of pulling nothing", async () => {
  const result = await pull(worktree("unknown", publish("content")), ["recordings/missing.bin.gz"]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("recordings/missing.bin.gz");
});

test("game files go to their game package, shared track data to the shared package, and both follow the pinned commit, including removed files", async () => {
  const oldTrack = "acc/tracks/old.track.svg";
  write(remote, oldTrack, "old");
  write(remote, "shared/tracks/meta/monza.json", "corners");
  write(remote, "gt7/catalog/cars.json", "cars");
  const first = publishGameFile(TRACK, "first");
  const root = join(sandbox, "game-files");
  expect(await pullGames(root, first)).toMatchObject({ exitCode: 0, result: { downloaded: 5 } });
  expect(readFileSync(join(root, "packages/shared/data/tracks/meta/monza.json"), "utf8")).toBe("corners");
  expect(readFileSync(join(root, "packages/game-gt7-metadata/assets/catalog/cars.json"), "utf8")).toBe("cars");
  expect(readFileSync(join(root, PLACED_TRACK), "utf8")).toBe("first");
  expect(existsSync(join(root, "packages/game-acc/assets/tracks/old.track.svg"))).toBe(true);

  rmSync(join(remote, oldTrack));
  const second = publishGameFile(TRACK, "second");
  expect(await pullGames(root, second)).toMatchObject({ exitCode: 0, result: { downloaded: 1 } });
  expect(readFileSync(join(root, PLACED_TRACK), "utf8")).toBe("second");
  expect(existsSync(join(root, "packages/game-acc/assets/tracks/old.track.svg"))).toBe(false);

  rmSync(remote, { recursive: true, force: true });
  expect(await pullGames(root, second)).toMatchObject({ exitCode: 0, result: { downloaded: 0 } });
});

test("a developer's own game files survive a pull, and replacing a pulled file leaves the shared cache alone", async () => {
  const commit = publishGameFile(TRACK, "published");
  const [first, second] = [join(sandbox, "game-first"), join(sandbox, "game-second")];
  await pullGames(first, commit);
  replaceGameFile(join(first, PLACED_TRACK), "my edit");
  write(first, "packages/game-acc/assets/tracks/mine.track.svg", "new");

  const again = await pullGames(first, publishGameFile(TRACK, "published again"));
  expect(again).toMatchObject({ exitCode: 0, result: { kept: [PLACED_TRACK] } });
  expect(again.stderr).toContain(PLACED_TRACK);
  expect(readFileSync(join(first, PLACED_TRACK), "utf8")).toBe("my edit");
  expect(readFileSync(join(first, "packages/game-acc/assets/tracks/mine.track.svg"), "utf8")).toBe("new");

  await pullGames(second, commit);
  expect(readFileSync(join(second, PLACED_TRACK), "utf8")).toBe("published");
});

test("a local raceiq-game-packs checkout replaces the pinned files until it is no longer used", async () => {
  const commit = publishGameFile(TRACK, "published");
  const root = join(sandbox, "game-override");
  const checkout = join(sandbox, "checkout");
  write(checkout, TRACK, "local");
  await pullGames(root, commit);
  expect(await pullGames(root, commit, [], { RACEIQ_GAME_PACKS_DIR: checkout })).toMatchObject({ exitCode: 0 });
  expect(readFileSync(join(root, PLACED_TRACK), "utf8")).toBe("local");
  await pullGames(root, commit);
  expect(readFileSync(join(root, PLACED_TRACK), "utf8")).toBe("published");
});
