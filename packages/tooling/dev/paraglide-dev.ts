import { watch, type FSWatcher } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { computeParaglideInputHash, type ParaglideHashInput } from "./paraglide-cache";
import { emitParaglideDeclarations } from "./paraglide-declarations";

const ROOT = resolve(import.meta.dir, "../../..");
const PLATFORM = resolve(ROOT, "packages", "client-platform");
const MESSAGES_DIR = resolve(PLATFORM, "messages");
const SETTINGS_PATH = resolve(PLATFORM, "project.inlang/settings.json");
const CACHE_DIR = resolve(PLATFORM, "project.inlang/.cache");
const CACHE_PATH = resolve(CACHE_DIR, "raceiq-paraglide-dev.json");
const OUTDIR = resolve(PLATFORM, "src/paraglide");
const JS_MARKERS = ["messages.js", "runtime.js", "server.js", "messages/en.js", "messages/de.js"];
const DECLARATION_MARKERS = ["messages.d.ts", "runtime.d.ts", "server.d.ts", "messages/en.d.ts", "messages/de.d.ts"];
const COMPILER_FINGERPRINT = "paraglide-dev-v4|locale-modules|localStorage,baseLocale|native-ts-declarations";

let compilePromise: Promise<void> | null = null;
let debounceTimer: Timer | null = null;
let shuttingDown = false;
let compiler: Bun.Subprocess | undefined;
const shutdownController = new AbortController();

async function readInputs(): Promise<ParaglideHashInput[]> {
  const entries = await Array.fromAsync(new Bun.Glob("*.json").scan({ cwd: MESSAGES_DIR, absolute: false }));
  const inputs: ParaglideHashInput[] = [];
  for (const name of entries.sort()) {
    inputs.push([`messages/${name}`, await Bun.file(resolve(MESSAGES_DIR, name)).text()]);
  }
  inputs.push(["project.inlang/settings.json", await Bun.file(SETTINGS_PATH).text()]);
  return inputs;
}

async function currentHash(): Promise<string> {
  return computeParaglideInputHash(await readInputs(), COMPILER_FINGERPRINT);
}

interface DevCache {
  hash?: string;
  declarationsHash?: string;
  entryDigest?: string;
}

async function markersExist(markers: string[]): Promise<boolean> {
  return Promise.all(markers.map(async (name) => Bun.file(resolve(OUTDIR, name)).exists())).then((values) => values.every(Boolean));
}

async function readCache(): Promise<DevCache> {
  try {
    return JSON.parse(await readFile(CACHE_PATH, "utf8")) as DevCache;
  } catch {
    return {};
  }
}

// Production builds write message-modules into the same outdir; one module per message floods the dev webview.
async function entryDigest(): Promise<string> {
  return Bun.hash(await readFile(resolve(OUTDIR, "messages/_index.js"))).toString(16);
}

async function isJsFresh(hash: string): Promise<boolean> {
  if (!(await markersExist(JS_MARKERS))) return false;
  const cache = await readCache();
  return cache.hash === hash && cache.entryDigest === await entryDigest();
}

async function areDeclarationsFresh(hash: string): Promise<boolean> {
  return (await markersExist(DECLARATION_MARKERS)) && (await readCache()).declarationsHash === hash;
}

async function readLocales(): Promise<{ baseLocale: string; locales: string[] }> {
  const { baseLocale, locales } = JSON.parse(await Bun.file(SETTINGS_PATH).text()) as { baseLocale: string; locales: string[] };
  return { baseLocale, locales };
}

async function syncGeneratedFiles(sourceDir: string, destinationDir: string): Promise<void> {
  await mkdir(destinationDir, { recursive: true });
  for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
    const sourcePath = resolve(sourceDir, entry.name);
    const destinationPath = resolve(destinationDir, entry.name);
    if (entry.isDirectory()) {
      await syncGeneratedFiles(sourcePath, destinationPath);
      continue;
    }
    if (!entry.isFile()) continue;

    const sourceBytes = await Bun.file(sourcePath).arrayBuffer();
    if (await Bun.file(destinationPath).exists()) {
      const destinationBytes = await Bun.file(destinationPath).arrayBuffer();
      if (Buffer.from(sourceBytes).equals(Buffer.from(destinationBytes))) continue;
    }
    await Bun.write(destinationPath, sourceBytes);
  }
}

async function compileJs(hash: string): Promise<void> {
  const startedAt = performance.now();
  const elapsed = () => `${((performance.now() - startedAt) / 1000).toFixed(1)}s`;
  console.log("[Paraglide] Compiling translation messages...");
  await mkdir(CACHE_DIR, { recursive: true });
  const stagedOutdir = await mkdtemp(resolve(CACHE_DIR, "paraglide-output-"));
  try {
    if (shuttingDown) return;
    const child = compiler = Bun.spawn([
      "bunx",
      "paraglide-js",
      "compile",
      "--project",
      "./project.inlang",
      "--outdir",
      stagedOutdir,
      "--output-structure",
      "locale-modules",
      "--strategy",
      "localStorage",
      "baseLocale",
      "--no-emit-ts-declarations",
    ], { cwd: PLATFORM, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
    const heartbeat = setInterval(() => {
      console.log(`[Paraglide] Still compiling — ${elapsed()} elapsed`);
    }, 10_000);
    let exitCode: number;
    try {
      exitCode = await child.exited;
    } finally {
      clearInterval(heartbeat);
      compiler = undefined;
    }
    if (exitCode !== 0) throw new Error(`Paraglide compile failed (${exitCode})`);
    if (shuttingDown) return;
    console.log("[Paraglide] Installing generated output...");
    await syncGeneratedFiles(stagedOutdir, OUTDIR);
    await writeFile(CACHE_PATH, JSON.stringify({ hash, entryDigest: await entryDigest() } satisfies DevCache, null, 2) + "\n");
  } finally {
    await rm(stagedOutdir, { recursive: true, force: true });
  }
  console.log(`[Paraglide] Messages ready — ${elapsed()}`);
}

async function emitDeclarations(hash: string): Promise<void> {
  const startedAt = performance.now();
  console.log("[Paraglide] Generating type declarations...");
  await mkdir(CACHE_DIR, { recursive: true });
  const stagedOutdir = await mkdtemp(resolve(CACHE_DIR, "paraglide-declarations-"));
  try {
    if (shuttingDown) return;
    await emitParaglideDeclarations(PLATFORM, OUTDIR, {
      outDir: stagedOutdir,
      localeModules: await readLocales(),
      signal: shutdownController.signal,
    });
    if (shuttingDown) return;
    await syncGeneratedFiles(stagedOutdir, OUTDIR);
    // Messages edited meanwhile: the queued recompile redoes declarations.
    if (shuttingDown || (await currentHash()) !== hash) return;
    await writeFile(CACHE_PATH, JSON.stringify({ hash, declarationsHash: hash, entryDigest: await entryDigest() } satisfies DevCache, null, 2) + "\n");
  } finally {
    await rm(stagedOutdir, { recursive: true, force: true });
  }
  console.log(`[Paraglide] Type declarations ready — ${((performance.now() - startedAt) / 1000).toFixed(1)}s`);
}

async function ensureCompiled(jsOnly = false): Promise<void> {
  if (compilePromise) return compilePromise;
  compilePromise = (async () => {
    const startedAt = performance.now();
    const hash = await currentHash();
    let worked = false;
    if (!(await isJsFresh(hash))) {
      await compileJs(hash);
      worked = true;
    }
    if (jsOnly || shuttingDown) return;
    if (!(await areDeclarationsFresh(hash))) {
      await emitDeclarations(hash);
      worked = true;
    }
    if (worked && !shuttingDown) console.log(`[Paraglide] Complete — ${((performance.now() - startedAt) / 1000).toFixed(1)}s`);
  })().finally(() => {
    compilePromise = null;
  });
  return compilePromise;
}

function queueCompile(): void {
  if (shuttingDown) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void ensureCompiled().catch((error) => console.error("[Paraglide] Watch compile failed:", error));
  }, 150);
}

async function main(): Promise<void> {
  const watchers: FSWatcher[] = [];
  const { promise: stopped, resolve: stop } = Promise.withResolvers<void>();
  const shutdown = () => {
    shuttingDown = true;
    shutdownController.abort();
    clearTimeout(debounceTimer ?? undefined);
    for (const watcher of watchers) watcher.close();
    compiler?.kill();
    stop();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  // A killed terminal cannot forward signals to its surviving children.
  const parentCheck = setInterval(() => { if (process.ppid === 1) shutdown(); }, 1_000);
  try {
    const once = process.argv.includes("--once");
    await ensureCompiled(once && process.argv.includes("--js-only"));
    if (shuttingDown || once) return;
    watchers.push(
      watch(MESSAGES_DIR, { recursive: true }, queueCompile),
      watch(SETTINGS_PATH, queueCompile),
    );
    console.log("[Paraglide] Watching translation messages");
    await stopped;
    await compilePromise?.catch(() => {});
  } catch (error) {
    if (!shuttingDown) throw error;
  } finally {
    clearInterval(parentCheck);
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
  }
}

if (import.meta.main) await main();
