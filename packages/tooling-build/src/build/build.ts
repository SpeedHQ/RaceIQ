import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { copyLibsqlAddon, libsqlTarget } from "./copy-libsql-addon";
import { buildInputKey, missingOutputs, readStamp, writeStamp } from "./build-stamp";

const root = process.cwd();
const distDir = join(root, "dist");

async function run(cmd: string[], opts: { cwd?: string; env?: Record<string, string> } = {}) {
  const proc = Bun.spawn(cmd, {
    cwd: opts.cwd ?? root,
    env: { ...process.env, ...(opts.env ?? {}) },
    stdout: "inherit",
    stderr: "inherit",
  });
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`Command failed (${code}): ${cmd.join(" ")}`);
  }
}

/** Pulled game files are read-only, and installers must be able to sign and replace the copies. */
function makeFilesWritable(folder: string): void {
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) chmodSync(join(entry.parentPath, entry.name), 0o644);
  }
}

async function main() {
  // Skip the clean + compile when dist/ was produced from exactly these inputs. RACEIQ_FORCE_BUILD=1 bypasses.
  const key = existsSync(join(root, "apps", "client", "dist", "index.html")) ? buildInputKey(root) : undefined;
  if (key && process.env.RACEIQ_FORCE_BUILD !== "1" && readStamp(distDir) === key) {
    const missing = missingOutputs(distDir, [
      process.platform === "win32" ? "raceiq.exe" : "raceiq",
      "public/index.html",
      "credstore.ps1",
      "data",
      `node_modules/@libsql/${libsqlTarget()}/index.node`,
      "node_modules/@duckdb",
    ]);
    if (missing.length === 0) {
      console.log("→ dist/ is up to date for these inputs; skipping build (RACEIQ_FORCE_BUILD=1 forces one)");
      return;
    }
    console.log(`→ build stamp matches but dist/ is missing ${missing.join(", ")}; rebuilding`);
  }
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });
  await run(["bun", "packages/tooling-build/src/build/copy-shared-data.ts"]);
  await run(["bun", "packages/tooling-build/src/build/copy-client-dist.ts"]);
  makeFilesWritable(distDir);

  const compileArgs = [
    "bun",
    "compile",
    "--root",
    ".",
    "--define",
    'process.env.NODE_ENV="production"',
    "--external",
    "@duckdb/node-bindings-*",
  ];

  if (process.env.RACEIQ_RELEASE_BUILD === "1") {
    compileArgs.push("--define", 'process.env.RACEIQ_RELEASE_BUILD="1"');
  }

  if (process.env.RACEIQ_UPLOAD_SIGNING_KEY) {
    compileArgs.push("--define", `process.env.RACEIQ_UPLOAD_SIGNING_KEY=${JSON.stringify(process.env.RACEIQ_UPLOAD_SIGNING_KEY)}`);
  }

  if (process.env.RACEIQ_DOCKER_BUILD === "1") {
    compileArgs.push("--define", 'process.env.RACEIQ_DISABLE_IN_APP_UPDATE="1"', "--define", 'process.env.RACEIQ_DOCKER_BUILD="1"');
  }

  if (process.platform === "win32") {
    const iconPath = join(root, "assets", "raceiq.ico");
    if (existsSync(iconPath)) {
      compileArgs.push(`--windows-icon=${iconPath}`);
    }
    compileArgs.push(
      "--windows-title=RaceIQ",
      "--windows-publisher=SpeedHQ",
      '--windows-description=RaceIQ',
    );
  }

  compileArgs.push("apps/backend/src/bootstrap.ts", "packages/experiments/lap-issues-worker.ts", "apps/backend/src/runtime/startup-worker-entry.ts", "apps/backend/src/runtime/online-worker-entry.ts", "apps/backend/src/live-worker/entry.ts", "apps/backend/src/radio-worker/entry.ts",
    "packages/capture-splitting/src/worker.ts", "packages/capture-formats/src/session/source-writer-worker.ts",
    "packages/lap-replay/server/scene-worker.ts",
    "apps/backend/src/session-capture/live-worker-entry.ts", "apps/backend/src/worker-pool/entry.ts", "packages/backend-core/session-capture/lmu-opponent-index-worker.ts", "packages/game-lmu/src/duckdb-worker.ts", "apps/backend/src/driver-profile/corners/duckdb-worker.ts", "packages/voice-chat/server/recognition-worker.ts",
    // The speech runtime is downloaded on demand and loaded from the data directory.
    "--external", "sherpa-onnx-node", "--compile-autoload-package-json", "--outfile", join(distDir, "raceiq"));

  await run(compileArgs, { env: { NODE_ENV: "production" } });
  // Bun's compiled Mach-O can retain an invalid linker signature after bundling.
  // macOS kills it before startup unless the final executable is signed again.
  if (process.platform === "darwin") {
    const binary = join(distDir, "raceiq");
    await run(["codesign", "--force", "--sign", "-", binary]);
    await run(["codesign", "--verify", binary]);
  }

  copyLibsqlAddon(distDir);
  await run(["bun", "packages/tooling-build/src/build/copy-duckdb-runtime.ts"]);
  if (key) writeStamp(distDir, key);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
