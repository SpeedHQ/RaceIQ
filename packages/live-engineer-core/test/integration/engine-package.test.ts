import { createHash } from "node:crypto";
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installPocketTtsEngine, pocketTtsEngineAsset, pocketTtsEngineUrl, type PocketTtsEngineAsset } from "../../src/engine-package";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function workspace() {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-engine-package-"));
  directories.push(directory);
  return directory;
}

async function zipFixture(directory: string, entries: Record<string, Uint8Array>) {
  const bytes = await new Bun.Archive(entries, { format: "zip" }).bytes();
  const archive = join(directory, "engine.zip");
  await writeFile(archive, bytes);
  const asset: PocketTtsEngineAsset = { name: "engine.zip", sha256: createHash("sha256").update(bytes).digest("hex"), format: "zip", executable: "engine/pocket-tts.exe" };
  return { archive, asset };
}

test("pins one asset per supported platform and rejects others", () => {
  expect(pocketTtsEngineAsset("win32", "x64")).toMatchObject({ name: "pocket-tts-3.3.0-x86_64-pc-windows-msvc.zip", executable: "pocket-tts-3.3.0-x86_64-pc-windows-msvc/pocket-tts.exe" });
  expect(pocketTtsEngineAsset("darwin", "arm64")?.name).toBe("pocket-tts-3.3.0-aarch64-apple-darwin.tar.gz");
  expect(pocketTtsEngineAsset("linux", "x64")?.executable).toBe("pocket-tts-3.3.0-x86_64-unknown-linux-gnu/pocket-tts");
  expect(pocketTtsEngineAsset("win32", "arm64")).toBeNull();
  expect(pocketTtsEngineAsset("freebsd", "x64")).toBeNull();
  expect(pocketTtsEngineUrl(pocketTtsEngineAsset("linux", "arm64")!)).toBe("https://github.com/SpeedHQ/raceiq-voices/releases/download/pocket-tts-v3.3.0/pocket-tts-3.3.0-aarch64-unknown-linux-gnu.tar.gz");
});

test("installs a verified archive and leaves no staging directory", async () => {
  const directory = await workspace();
  const { archive, asset } = await zipFixture(directory, { "engine/pocket-tts.exe": new Uint8Array([1, 2, 3]) });
  const root = join(directory, "root");
  const executable = await installPocketTtsEngine(archive, asset, root, "win32");
  expect(executable).toBe(join(root, "3.3.0", "engine", "pocket-tts.exe"));
  expect((await stat(executable)).size).toBe(3);
  expect(await readdir(root)).toEqual(["3.3.0"]);
});

test("rejects a checksum mismatch without creating the install root", async () => {
  const directory = await workspace();
  const { archive, asset } = await zipFixture(directory, { "engine/pocket-tts.exe": new Uint8Array([1]) });
  const root = join(directory, "root");
  await expect(installPocketTtsEngine(archive, { ...asset, sha256: "0".repeat(64) }, root, "win32")).rejects.toThrow("SHA-256 mismatch");
  expect(await readdir(root).catch(() => [])).toEqual([]);
});

test("rejects an archive without the executable and leaves nothing behind", async () => {
  const directory = await workspace();
  const { archive, asset } = await zipFixture(directory, { "engine/LICENSE": new Uint8Array([1]) });
  const root = join(directory, "root");
  await expect(installPocketTtsEngine(archive, asset, root, "win32")).rejects.toThrow("executable");
  expect(await readdir(root)).toEqual([]);
});

test("never writes archive paths outside the staging directory", async () => {
  const directory = await workspace();
  const bytes = await new Bun.Archive({ "__/evil.exe": new Uint8Array([1]), "engine/pocket-tts.exe": new Uint8Array([1]) }, { format: "zip" }).bytes();
  // Bun.Archive strips ".." when writing, so the traversal name is patched into the raw entry headers.
  for (let offset = 0; offset + 2 < bytes.length; offset++) {
    if (bytes[offset] === 0x5f && bytes[offset + 1] === 0x5f && bytes[offset + 2] === 0x2f) bytes.set([0x2e, 0x2e], offset);
  }
  const archive = join(directory, "engine.zip");
  await writeFile(archive, bytes);
  const asset: PocketTtsEngineAsset = { name: "engine.zip", sha256: createHash("sha256").update(bytes).digest("hex"), format: "zip", executable: "engine/pocket-tts.exe" };
  await installPocketTtsEngine(archive, asset, join(directory, "root"), "win32").catch(() => undefined);
  expect(await stat(join(directory, "evil.exe")).catch(() => null)).toBeNull();
});

test("an already installed engine is kept when a concurrent install finishes second", async () => {
  const directory = await workspace();
  const { archive, asset } = await zipFixture(directory, { "engine/pocket-tts.exe": new Uint8Array([1, 2, 3]) });
  const root = join(directory, "root");
  const [first, second] = await Promise.all([installPocketTtsEngine(archive, asset, root, "win32"), installPocketTtsEngine(archive, asset, root, "win32")]);
  expect(first).toBe(second);
  expect((await stat(first)).size).toBe(3);
  expect(await readdir(root)).toEqual(["3.3.0"]);
});
