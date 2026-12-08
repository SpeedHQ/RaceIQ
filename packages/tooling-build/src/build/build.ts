import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { releaseFeatureFlags } from "@raceiq/shared/platform/runtime/release-feature-flags";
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

/**
 * Name of the `@libsql/<target>` package holding the native addon for the
 * host. Mirrors the target selection in `node_modules/libsql/index.js`.
 */
function libsqlTarget(): string {
  const { platform, arch } = process;
  if (platform === "win32") {
    return arch === "arm64" ? "win32-arm64-msvc" : "win32-x64-msvc";
  }
  if (platform === "darwin") {
    return arch === "arm64" ? "darwin-arm64" : "darwin-x64";
  }
  if (platform === "linux") {
    // libsql treats Bun's musl report as glibc when glibc is actually present.
    const report = process.report?.getReport() as
      | { header?: { glibcVersionRuntime?: string } }
      | undefined;
    const libc = report?.header?.glibcVersionRuntime ? "gnu" : "musl";
    if (arch === "arm64") return `linux-arm64-${libc}`;
    if (arch === "arm") return `linux-arm-${libc === "gnu" ? "gnueabihf" : "musleabihf"}`;
    return `linux-x64-${libc}`;
  }
  throw new Error(`Unsupported platform for libsql native addon: ${platform}/${arch}`);
}

/**
 * Copy the libsql native addon next to the binary — native `.node` modules
 * can't be embedded in a Bun single-file executable (oven-sh/bun#18909), so
 * the compiled binary resolves `@libsql/<target>` from `node_modules` beside
 * itself at runtime (hence the binary is launched with cwd = dist/).
 *
 * Resolved via `Bun.resolveSync` rather than a hardcoded
 * `node_modules/@libsql/...` path so this also works with Bun's isolated
 * node_modules layout, where the package only exists under `node_modules/.bun`.
 */
function copyLibsqlAddon() {
  const target = libsqlTarget();
  // Resolve from the `libsql` package first: the platform packages are its
  // optional deps, so under an isolated layout they only sit next to it.
  const from: string[] = [root];
  try {
    from.unshift(dirname(Bun.resolveSync("libsql/package.json", root)));
  } catch {}
  let pkgDir: string | undefined;
  for (const dir of from) {
    try {
      pkgDir = dirname(Bun.resolveSync(`@libsql/${target}/package.json`, dir));
      break;
    } catch {}
  }
  if (!pkgDir) {
    throw new Error(
      `Could not resolve @libsql/${target} — install it before building ` +
        `(the compiled binary needs the native addon copied into dist/node_modules).`,
    );
  }
  const destDir = join(distDir, "node_modules", "@libsql", target);
  mkdirSync(destDir, { recursive: true });
  cpSync(join(pkgDir, "index.node"), join(destDir, "index.node"));
  cpSync(join(pkgDir, "package.json"), join(destDir, "package.json"));
  console.log(`→ Copied libsql native addon (@libsql/${target})`);
}


async function main() {
  releaseFeatureFlags({
    RACEIQ_FEATURE_F1_EXPERIMENTS: process.env.RACEIQ_FEATURE_F1_EXPERIMENTS,
  });
  // Skip the clean + compile when dist/ was produced from exactly these inputs. RACEIQ_FORCE_BUILD=1 bypasses.
  const key = existsSync(join(root, "client", "dist", "index.html")) ? buildInputKey(root) : undefined;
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

  compileArgs.push("apps/backend/src/bootstrap.ts", "server/experiments/lap-issues-worker.ts", "apps/backend/src/runtime/startup-worker-entry.ts",
    "packages/capture-splitting/src/worker.ts", "packages/capture-formats/src/session/source-writer-worker.ts",
    "packages/lap-replay/server/scene-worker.ts",
    "apps/backend/src/session-capture/live-worker-entry.ts", "server/session-capture/lmu-opponent-index-worker.ts", "--outfile", join(distDir, "raceiq"));

  await run(compileArgs, { env: { NODE_ENV: "production" } });
  // Bun's compiled Mach-O can retain an invalid linker signature after bundling.
  // macOS kills it before startup unless the final executable is signed again.
  if (process.platform === "darwin") {
    const binary = join(distDir, "raceiq");
    await run(["codesign", "--force", "--sign", "-", binary]);
    await run(["codesign", "--verify", binary]);
  }

  copyLibsqlAddon();
  await run(["bun", "packages/tooling-build/src/build/copy-duckdb-runtime.ts"]);
  if (key) writeStamp(distDir, key);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
