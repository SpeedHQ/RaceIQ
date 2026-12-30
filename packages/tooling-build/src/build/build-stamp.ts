import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

// Content stamp for dist/. A build is skipped only when the stamp written by the last successful build
// equals the key of the current inputs exactly and every output is still in place.

const STAMP_VERSION = "raceiq-build-stamp-v1";
export const STAMP_FILE = ".build-stamp";

/** Entry points of `bun compile` in build.ts: the server plus every worker it starts by path. */
const COMPILE_ENTRIES = [
  "apps/backend/src/bootstrap.ts",
  "packages/experiments/lap-issues-worker.ts",
  "apps/backend/src/runtime/startup-worker-entry.ts",
  "apps/backend/src/runtime/online-worker-entry.ts",
  "apps/backend/src/live-worker/entry.ts",
  "apps/backend/src/radio-worker/entry.ts",
  "packages/capture-splitting/src/worker.ts",
  "packages/capture-formats/src/session/source-writer-worker.ts",
  "packages/lap-replay/server/scene-worker.ts",
  "apps/backend/src/session-capture/live-worker-entry.ts",
  "apps/backend/src/worker-pool/entry.ts",
  "packages/backend-core/session-capture/lmu-opponent-index-worker.ts",
  "packages/game-lmu/src/duckdb-worker.ts",
  "apps/backend/src/driver-profile/corners/duckdb-worker.ts",
  "packages/voice-chat/server/recognition-worker.ts",
];

/** Build-time environment that reaches the compiled binary or the copied files. */
const KEYED_ENVIRONMENT = ["RACEIQ_DOCKER_BUILD", "RACEIQ_RELEASE_BUILD"];

/** Every file under repo-relative `directory` (empty when absent), forward-slash paths. */
function directoryFiles(root: string, directory: string): string[] {
  const absolute = resolve(root, directory);
  if (!existsSync(absolute)) return [];
  const files: string[] = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".turbo") continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) visit(path);
      else files.push(relative(root, path).split("\\").join("/"));
    }
  };
  visit(absolute);
  return files;
}

/** Files copy-shared-data.ts reads that are not imported by the compiled entries. */
function copiedDataFiles(root: string): string[] {
  const dataExtension = /\.(?:csv|json|svg)$/;
  const files = directoryFiles(root, "packages/shared").filter((file) => dataExtension.test(file));
  for (const name of readdirSync(join(root, "packages")).filter((entry) => entry.startsWith("game-"))) {
    if (name.endsWith("-metadata")) {
      files.push(...directoryFiles(root, `packages/${name}/src`).filter((file) => dataExtension.test(file)));
    } else {
      // Game assets ship wholesale except URL-addressed public/, which the client build owns.
      files.push(...directoryFiles(root, `packages/${name}/assets`).filter((file) => !file.startsWith(`packages/${name}/assets/public/`)));
    }
  }
  return files;
}

/**
 * Files the compile entries can reach. The scan lives in tooling-data (it must also run before dependencies
 * are installed for the CI seed key), and TypeScript project references forbid importing it, so run its CLI.
 */
function compiledSourceFiles(root: string): string[] {
  const result = Bun.spawnSync(
    [process.execPath, "packages/tooling-data/src/data/source-graph.ts", root, ...COMPILE_ENTRIES, "packages/tooling-build/src/build/build.ts"],
    { cwd: root, stdout: "pipe", stderr: "inherit" },
  );
  if (result.exitCode !== 0) throw new Error(`source graph scan exited with ${result.exitCode}`);
  return (JSON.parse(result.stdout.toString()) as { files: string[] }).files;
}

/** Content key of everything that determines dist/ for this host, including uncommitted edits. */
export function buildInputKey(root: string): string {
  const files = new Set([
    ...compiledSourceFiles(root),
    ...directoryFiles(root, "packages/tooling-build/src/build"),
    ...copiedDataFiles(root),
    ...directoryFiles(root, "apps/client/dist"),
    "packages/backend-core/runtime/platform/credstore.ps1",
    "assets/raceiq.ico",
    "bun.lock",
    "package.json",
  ]);
  const hash = createHash("sha256");
  hash.update(`${STAMP_VERSION}\0platform=${process.platform}\0arch=${process.arch}\0bun=${Bun.version}\0`);
  for (const name of KEYED_ENVIRONMENT) hash.update(`${name}=${process.env[name] ?? "<unset>"}\0`);
  for (const file of [...files].sort()) {
    hash.update(`\0file:${file}\0`);
    try {
      hash.update(readFileSync(resolve(root, file)));
    } catch {
      hash.update("<missing>");
    }
  }
  return hash.digest("hex");
}

export function readStamp(distDir: string): string | undefined {
  try {
    return readFileSync(join(distDir, STAMP_FILE), "utf8").trim();
  } catch {
    return undefined;
  }
}

export function writeStamp(distDir: string, key: string): void {
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, STAMP_FILE), `${key}\n`);
}

export function missingOutputs(distDir: string, outputs: string[]): string[] {
  return outputs.filter((output) => !existsSync(join(distDir, output)));
}
