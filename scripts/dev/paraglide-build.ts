import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile, type FileHandle } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { computeParaglideInputHash, type ParaglideHashInput } from "./paraglide-cache";
import { emitParaglideDeclarations } from "./paraglide-declarations";
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

const BUILD_PROFILE = "paraglide-build-v2|message-modules|localStorage,baseLocale|native-ts-declarations";
const OUTPUT_DIR = "src/paraglide";
const BUILD_LOCK = "project.inlang/.cache/raceiq-paraglide-build.lock";
const MANIFEST = "project.inlang/.cache/raceiq-paraglide-build.json";
const LOCKFILE = "../bun.lock";
const BUILD_OPTIONS = ["--output-structure", "message-modules", "--strategy", "localStorage", "baseLocale", "--no-emit-ts-declarations"] as const;
const inFlight = new Map<string, Promise<void>>();

/** Windows watchers and scanners can briefly retain directory handles after compilation. */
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

async function outputDigest(root: string): Promise<{ files: Record<string, string>; digest: string }> {
  const files: Record<string, string> = {};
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

async function syncGeneratedFiles(sourceDir: string, destinationDir: string, files: Record<string, string>, previousFiles: Record<string, string>): Promise<void> {
  await mkdir(destinationDir, { recursive: true });
  for (const [relative, digest] of Object.entries(files)) {
    if (previousFiles[relative] === digest) continue;
    const destination = join(destinationDir, relative);
    await mkdir(dirname(destination), { recursive: true });
    await cp(join(sourceDir, relative), destination);
  }
  for (const relative of Object.keys(previousFiles)) {
    if (!(relative in files)) await rm(join(destinationDir, relative), { force: true });
  }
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
  let previousFiles: Record<string, string> | null = null;
  let installStarted = false;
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
    await emitParaglideDeclarations(clientRoot, stageOut);
    console.log("[Paraglide] Validating generated output...");
    const generated = await outputDigest(stageOut);
    if (!Object.keys(generated.files).length) throw new Error("Paraglide compile produced no output");
    let previous: { files: Record<string, string> } | null = null;
    try {
      previous = await outputDigest(output);
      previousFiles = previous.files;
      await cp(output, backup, { recursive: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    installStarted = true;
    await syncGeneratedFiles(stageOut, output, generated.files, previousFiles ?? {});
    const manifest = { key, files: generated.files, digest: generated.digest };
    await writeFile(join(cacheDir, "raceiq-paraglide-build.json.tmp"), `${JSON.stringify(manifest, null, 2)}\n`);
    await rename(join(cacheDir, "raceiq-paraglide-build.json.tmp"), join(clientRoot, MANIFEST));
  } catch (error) {
    if (installStarted) {
      const current = await outputDigest(output).catch((rollbackError: unknown) => {
        if ((rollbackError as NodeJS.ErrnoException).code === "ENOENT") return { files: {} };
        throw rollbackError;
      });
      if (previousFiles) await syncGeneratedFiles(backup, output, previousFiles, current.files);
      else await syncGeneratedFiles(stageOut, output, {}, current.files);
    }
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true });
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
  let root = resolve(SCRIPT_DIR, "../../client");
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
