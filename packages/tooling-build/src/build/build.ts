import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { releaseFeatureFlags } from "@raceiq/shared/platform/runtime/release-feature-flags";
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

async function main() {
  releaseFeatureFlags({
    RACEIQ_FEATURE_F1_EXPERIMENTS: process.env.RACEIQ_FEATURE_F1_EXPERIMENTS,
    RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER: process.env.RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER,
    RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER_GAME_IDS: process.env.RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER_GAME_IDS,
  });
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

  const compileArgs = [
    "bun",
    "build",
    "--compile",
    "--root",
    ".",
    "--define",
    'process.env.NODE_ENV="production"',
    "--external",
    "@duckdb/node-bindings-*",
  ];
  compileArgs.push(
    "--define",
    `process.env.RACEIQ_FEATURE_F1_EXPERIMENTS=${JSON.stringify(process.env.RACEIQ_FEATURE_F1_EXPERIMENTS)}`,
    "--define",
    "--define",
    `process.env.RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER=${JSON.stringify(process.env.RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER)}`,
    "--define",
    `process.env.RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER_GAME_IDS=${JSON.stringify(process.env.RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER_GAME_IDS)}`,
    "--define",
  );

  if (process.env.RACEIQ_DOCKER_BUILD === "1") {
    compileArgs.push("--define", 'process.env.RACEIQ_DISABLE_IN_APP_UPDATE="1"');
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

  compileArgs.push("apps/backend/src/bootstrap.ts", "packages/experiments/lap-issues-worker.ts", "apps/backend/src/runtime/startup-worker-entry.ts",
    "packages/capture-splitting/src/worker.ts", "packages/capture-formats/src/session/source-writer-worker.ts",
    "packages/lap-replay/server/scene-worker.ts", "packages/lap-replay/server/scene-engine/decode-worker.ts",
    "apps/backend/src/session-capture/live-worker-entry.ts", "packages/backend-core/session-capture/lmu-opponent-index-worker.ts", "--outfile", join(distDir, "raceiq"));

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
