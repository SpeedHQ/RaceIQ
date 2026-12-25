import { createHash, randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile, type FileHandle } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { computeParaglideInputHash, type ParaglideHashInput } from "./paraglide-cache";
import { emitParaglideDeclarations } from "./paraglide-declarations";
import { PRODUCTION_PARAGLIDE_DIR } from "./paraglide-paths";
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

const BUILD_PROFILE = "paraglide-build-v2|message-modules|localStorage,baseLocale|native-ts-declarations";
const OUTPUT_DIR = PRODUCTION_PARAGLIDE_DIR;
const BUILD_LOCK = "project.inlang/.cache/raceiq-paraglide-build.lock";
const MANIFEST = "project.inlang/.cache/raceiq-paraglide-build.json";
const LOCKFILE = "../../bun.lock";
const BUILD_OPTIONS = ["--output-structure", "message-modules", "--strategy", "localStorage", "baseLocale", "--no-emit-ts-declarations"] as const;
const inFlight = new Map<string, Promise<void>>();

/** Windows watchers and scanners can briefly retain file handles during installation. */
export async function renameParaglideOutput(from: string, to: string, operation: (from: string, to: string) => Promise<void> = rename, platform: NodeJS.Platform = process.platform): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await operation(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(code ?? "") || attempt >= 10) throw error;
      await Bun.sleep(250);
    }
  }
}

async function compilerVersion(clientRoot: string): Promise<string> {
  const require = createRequire(join(clientRoot, "package.json"));
  try {
    const packagePath = require.resolve("@inlang/paraglide-js/package.json");
    return JSON.parse(await readFile(packagePath, "utf8")).version;
  } catch {
    // Package export maps may hide package.json; resolve executable's package from installed node_modules.
    const packagePath = resolve(clientRoot, "node_modules/@inlang/paraglide-js/package.json");
    return JSON.parse(await readFile(packagePath, "utf8")).version;
  }
}

async function buildInputs(clientRoot: string): Promise<ParaglideHashInput[]> {
  const messages = join(clientRoot, "messages");
  const names = (await readdir(messages)).filter((name) => name.endsWith(".json")).sort();
  const inputs: ParaglideHashInput[] = [];
  for (const name of names) inputs.push([`messages/${name}`, await readFile(join(messages, name), "utf8")]);
  inputs.push(["project.inlang/settings.json", await readFile(join(clientRoot, "project.inlang/settings.json"), "utf8")]);
  inputs.push(["package.json", await readFile(join(clientRoot, "package.json"), "utf8")]);
  inputs.push(["bun.lock", await readFile(resolve(clientRoot, LOCKFILE), "utf8")]);
  inputs.push(["build-options", JSON.stringify(BUILD_OPTIONS)]);
  return inputs;
}

export async function getParaglideBuildKey(clientRoot: string): Promise<string> {
  const root = resolve(clientRoot);
  return computeParaglideInputHash(await buildInputs(root), `${BUILD_PROFILE}|${await compilerVersion(root)}`);
}

interface OutputDigest {
  files: Record<string, string>;
  digest: string;
}

async function outputDigest(root: string): Promise<OutputDigest> {
  const files: Record<string, string> = Object.create(null);
  async function visit(dir: string, relative = ""): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await visit(path, name);
      else if (entry.isFile()) files[name] = createHash("sha256").update(await readFile(path)).digest("hex");
      else throw new Error(`Unexpected Paraglide output entry: ${path}`);
    }
  }
  await visit(root);
  const digest = createHash("sha256").update(JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)))).digest("hex");
  return { files, digest };
}

async function isFresh(clientRoot: string, key: string): Promise<boolean> {
  try {
    const manifest = JSON.parse(await readFile(join(clientRoot, MANIFEST), "utf8")) as { key?: string; files?: Record<string, string>; digest?: string };
    if (manifest.key !== key || !manifest.files || !manifest.digest) return false;
    const current = await outputDigest(join(clientRoot, OUTPUT_DIR));
    return current.digest === manifest.digest && JSON.stringify(Object.entries(current.files).sort(([a], [b]) => a.localeCompare(b))) === JSON.stringify(Object.entries(manifest.files).sort(([a], [b]) => a.localeCompare(b)));
  } catch {
    return false;
  }
}
function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function withBuildLock<T>(clientRoot: string, operation: () => Promise<T>): Promise<T> {
  const lockPath = join(clientRoot, BUILD_LOCK);
  await mkdir(dirname(lockPath), { recursive: true });
  let lock: FileHandle | undefined;
  for (;;) {
    try {
      lock = await open(lockPath, "wx");
      await lock.writeFile(`${process.pid}\n`);
      await lock.close();
      break;
    } catch (error) {
      if (lock) {
        await lock.close().catch(() => {});
        await rm(lockPath, { force: true });
        throw error;
      }
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let owner: string;
      try {
        owner = await readFile(lockPath, "utf8");
      } catch (readError) {
        if ((readError as NodeJS.ErrnoException).code === "ENOENT") continue;
        await Bun.sleep(100);
        continue;
      }
      const pid = Number(owner.trim());
      if (Number.isSafeInteger(pid) && pid > 0 && !processExists(pid)) {
        const stalePath = `${lockPath}.${randomUUID()}.stale`;
        try {
          await rename(lockPath, stalePath);
          await rm(stalePath, { force: true });
          continue;
        } catch (staleError) {
          if ((staleError as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw staleError;
        }
      }
      await Bun.sleep(100);
    }
  }
  try {
    return await operation();
  } finally {
    await rm(lockPath, { force: true });
  }
}

export async function withParaglideBuildLock<T>(clientRoot: string, operation: () => Promise<T>): Promise<T> {
  return withBuildLock(resolve(clientRoot), operation);
}

async function installInPlace(
  staged: string,
  output: string,
  backup: string,
  generated: OutputDigest,
  undo: Array<() => Promise<void>>,
): Promise<void> {
  const previous = (await outputDigest(output)).files;
  for (const [file, digest] of Object.entries(generated.files)) {
    if (previous[file] === digest) continue;
    const destination = join(output, file);
    if (previous[file] !== undefined) {
      const saved = join(backup, file);
      await mkdir(dirname(saved), { recursive: true });
      await copyFile(destination, saved);
      await renameParaglideOutput(join(staged, file), destination);
      undo.push(() => renameParaglideOutput(saved, destination));
    } else {
      await mkdir(dirname(destination), { recursive: true });
      await renameParaglideOutput(join(staged, file), destination);
      undo.push(() => rm(destination, { force: true }));
    }
  }
  for (const file of Object.keys(previous)) {
    if (generated.files[file] !== undefined) continue;
    const destination = join(output, file);
    const saved = join(backup, file);
    await mkdir(dirname(saved), { recursive: true });
    await renameParaglideOutput(destination, saved);
    undo.push(() => renameParaglideOutput(saved, destination));
  }
  if ((await outputDigest(output)).digest !== generated.digest) {
    throw new Error("Installed Paraglide output does not match the staged build");
  }
}

/** Paraglide exits 0 when a plugin fails to load, emitting an empty message index. */
async function assertAllMessagesCompiled(clientRoot: string, outdir: string): Promise<void> {
  const settings = JSON.parse(await readFile(join(clientRoot, "project.inlang/settings.json"), "utf8"));
  const baseMessagesPath = join(clientRoot, settings["plugin.inlang.messageFormat"].pathPattern.replace("{locale}", settings.baseLocale));
  const expected = Object.keys(JSON.parse(await readFile(baseMessagesPath, "utf8"))).filter((key) => key !== "$schema").length;
  const compiled = (await readdir(join(outdir, "messages"))).filter((file) => file.endsWith(".js") && file !== "_index.js").length;
  if (compiled !== expected) {
    throw new Error(`Paraglide compiled ${compiled} of ${expected} base-locale messages; check plugin load errors above`);
  }
}

async function compile(clientRoot: string, key: string): Promise<void> {
  const startedAt = performance.now();
  const elapsed = () => `${((performance.now() - startedAt) / 1000).toFixed(1)}s`;
  console.log("[Paraglide] Compiling translations (cache miss)...");
  const cacheDir = dirname(join(clientRoot, MANIFEST));
  await mkdir(cacheDir, { recursive: true });
  const stage = await mkdtemp(join(cacheDir, "paraglide-build-"));
  const stageOut = join(stage, "output");
  const output = join(clientRoot, OUTPUT_DIR);
  const backup = join(stage, "previous-output");
  const undo: Array<() => Promise<void>> = [];
  let preserveBackup = false;
  try {
    const child = Bun.spawn(["bunx", "paraglide-js", "compile", "--project", "./project.inlang", "--outdir", stageOut, ...BUILD_OPTIONS], {
      cwd: clientRoot, stdin: "ignore", stdout: "inherit", stderr: "inherit",
    });
    const heartbeat = setInterval(() => {
      console.log(`[Paraglide] Still compiling — ${elapsed()} elapsed`);
    }, 10_000);
    let status: number;
    try {
      status = await child.exited;
    } finally {
      clearInterval(heartbeat);
    }
    if (status !== 0) throw new Error(`Paraglide compile failed (${status})`);
    await assertAllMessagesCompiled(clientRoot, stageOut);
    await emitParaglideDeclarations(clientRoot, stageOut);
    console.log("[Paraglide] Validating generated output...");
    const generated = await outputDigest(stageOut);
    if (!Object.keys(generated.files).length) throw new Error("Paraglide compile produced no output");
    console.log("[Paraglide] Installing output...");
    const manifest = join(stage, "manifest.json");
    await writeFile(manifest, `${JSON.stringify({ key, files: generated.files, digest: generated.digest }, null, 2)}\n`);
    // Keep watched output directories in place when replacing an existing build.
    const previous = await lstat(output).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (previous?.isDirectory()) {
      await installInPlace(stageOut, output, backup, generated, undo);
    } else if (previous) {
      throw new Error(`Expected Paraglide output directory: ${output}`);
    } else {
      await renameParaglideOutput(stageOut, output);
      undo.push(() => rm(output, { recursive: true, force: true }));
    }
    await rename(manifest, join(clientRoot, MANIFEST));
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const restore of undo.reverse()) {
      try {
        await restore();
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length) {
      preserveBackup = true;
      throw new AggregateError([error, ...rollbackErrors], `Paraglide rollback incomplete; backup kept at ${backup}`);
    }
    throw error;
  } finally {
    if (!preserveBackup) await rm(stage, { recursive: true, force: true });
  }
  console.log(`[Paraglide] Complete — ${elapsed()}`);
}

export async function ensureParaglideBuild(clientRoot: string): Promise<void> {
  const root = resolve(clientRoot);
  const pending = inFlight.get(root);
  if (pending) return pending;
  const build = withBuildLock(root, async () => {
    const key = await getParaglideBuildKey(root);
    if (await isFresh(root, key)) {
      console.log("[Paraglide] Reusing validated translations");
      return;
    }
    await compile(root, key);
  }).finally(() => inFlight.delete(root));
  inFlight.set(root, build);
  return build;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let root = resolve(SCRIPT_DIR, "../../../packages/client-platform");
  let keyOnly = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--client-root" && args[i + 1]) root = resolve(args[++i]);
    else if (args[i] === "--key") keyOnly = true;
    else throw new Error(`Unknown or incomplete argument: ${args[i]}`);
  }
  if (keyOnly) console.log(await getParaglideBuildKey(root));
  else await ensureParaglideBuild(root);
}

if (import.meta.main) await main();
