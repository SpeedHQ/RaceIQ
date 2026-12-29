import { tmpdir } from "node:os";
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifyPackedAssets } from "./smoke-packed-assets";

const [operation, ...args] = Bun.argv.slice(2);
const env = process.env;

function run(command: string[], cwd = process.cwd(), extraEnv: Record<string, string> = {}) {
  const result = Bun.spawnSync(command, {
    cwd,
    env: { ...env, ...extraEnv },
    stdout: "inherit",
    stderr: "inherit",
  });
  if (result.exitCode !== 0) process.exit(result.exitCode);
}

function summary(text: string) {
  const path = env.GITHUB_STEP_SUMMARY;
  if (!path) throw new Error("GITHUB_STEP_SUMMARY is required");
  appendFileSync(path, `${text}\n`);
}

const sessions = "packages/test-fixtures/artifacts/sessions";
const seedFixtures = [
  `${sessions}/acc-2026-04-10T02-59-28-972Z.bin.gz`,
  `${sessions}/{iracing-navarra-mx5-2026-10-19.ibt,iracing-daytona-am-vantage-gt3-pit.bin.gz}`,
  `${sessions}/{acc-2026-04-23T16-42-16-158Z,ac-evo-eifel-restart-2026-12-12,f1-2025-2026-04-22T11-42-43-029Z,session-ac-evo-mid-2026-04-21T20-24-34-810Z}/*`,
  `${sessions}/{fm-2023-2026-04-09T21-55-03-186Z,fm-2023-with-pitting,iracing-road-america-gt3,ams2-race-pit-stop}/*`,
  `${sessions}/lmu-2026-09-22T21-18-23-218Z/*`,
];
const replayBenchFixtures = [
  `${sessions}/fm-2023-2026-04-09T21-55-03-186Z/*`,
  `${sessions}/f1-2025-2026-04-09T21-34-10-190Z.bin.gz`,
  `${sessions}/f1-2025-2026-04-22T11-42-43-029Z/*`,
  `${sessions}/session-ac-evo-mid-2026-04-21T20-24-34-810Z/*`,
];

function pullPipelineBenchFixtures(root: string) {
  const tool = "packages/test-support/src/data/pull-fixtures-for.ts";
  const bench = "apps/backend/test/benchmarks/pipeline-stages.bench.ts";
  if (existsSync(join(root, tool)) && existsSync(join(root, bench))) run(["bun", tool, bench], root);
}

function pullFixtures(patterns: string[], root = process.cwd()) {
  const tool = "packages/test-support/src/data/remote-fixtures.ts";
  // A base revision without the pull tool still has its fixtures in git.
  if (existsSync(join(root, tool))) run(["bun", tool, ...patterns], root);
}

switch (operation) {
  case "pull-seed-fixtures":
    pullFixtures(seedFixtures);
    break;
  case "install-retry": {
    const cwd = args[0] ?? process.cwd();
    const first = Bun.spawnSync(["bun", "install", "--frozen-lockfile"], { cwd, env, stdout: "inherit", stderr: "inherit" });
    if (first.exitCode === 0) break;
    rmSync(join(cwd, "node_modules"), { recursive: true, force: true });
    run(["bun", "install", "--frozen-lockfile", "--force"], cwd);
    break;
  }
  case "bench-install":
    run(["bun", "install", "--frozen-lockfile"], "pr");
    run(["bun", "install", "--no-save", "--ignore-scripts"], "base");
    mkdirSync("reports", { recursive: true });
    break;
  case "bench-run": {
    const preload = "packages/test-support/src/data/preload-recording-fixtures.ts";
    pullFixtures(replayBenchFixtures, "pr");
    pullFixtures(replayBenchFixtures, "base");
    pullPipelineBenchFixtures("pr");
    pullPipelineBenchFixtures("base");
    run(["bun", "run", preload], "pr");
    // The base revision may predate the move into packages/test-support.
    for (const candidate of [preload, "packages/tooling-data/src/data/preload-recording-fixtures.ts"]) {
      if (existsSync(join("base", candidate))) {
        run(["bun", "run", candidate], "base");
        break;
      }
    }
    run(["bun", "run", "packages/tooling/quality/run-bench-ci.ts", "--base=../base", "--current=.", "--reports=../reports"], "pr");
    break;
  }
  case "native-summary":
    summary(`## Native capture status\n\nCommitted replay lane ran for \`${env.GAME}\`.\n\nPhysical blocker: GitHub-hosted Windows runner has no installed game process, UDP/shared-memory telemetry provider, wheel hardware, or provider permissions. True unattended ACC, AC Evo, and iRacing capture (plus F1/FM UDP capture) cannot run here; this lane intentionally replays committed recordings only.`);
    break;
  case "add-worktree":
    run(["git", "worktree", "add", "--detach", join(env.RUNNER_TEMP!, "raceiq-base"), env.BASE_SHA!]);
    break;
  case "responsive-seed": {
    // Seed with the base revision: the PR build migrates the older schema forward, but the base build cannot open a database carrying the PR's newer migrations.
    const root = join(env.RUNNER_TEMP!, "raceiq-base");
    run(["bun", "install"], root);
    // Bases before the apps/e2e move keep the seed script under playwright/.
    const seedScript = ["apps/e2e/support/server/prepare-seeded-database.ts", "playwright/support/server/prepare-seeded-database.ts"].find((candidate) => existsSync(join(root, candidate)));
    if (!seedScript) throw new Error("Base revision has no prepare-seeded-database.ts");
    pullFixtures(seedFixtures, root);
    run(["bun", seedScript], root, { DATA_DIR: join(env.RUNNER_TEMP!, "test-data-responsive-seed") });
    break;
  }
  case "screenshot-current":
  case "screenshot-base": {
    const isBase = operation === "screenshot-base";
    const root = isBase ? join(env.RUNNER_TEMP!, "raceiq-base") : process.cwd();
    // The base revision may still gate iRacing behind its build flag; current builds ignore it.
    run(["bun", "run", "build"], root, { RACEIQ_FEATURE_IRACING_ADAPTER: "true" });
    const output = join(env.RUNNER_TEMP!, isBase ? "base-responsive" : "current-responsive");
    rmSync(output, { recursive: true, force: true });
    run(["bun", "run", "../../packages/tooling/playwright-ci.ts", "test", "--config=responsive-screenshots.config.ts", `--shard=${env.SHARD}/2`], "apps/e2e", {
      RACEIQ_APP_ROOT: root,
      PW_COMPILED_BINARY: join(root, "dist", process.platform === "win32" ? "raceiq.exe" : "raceiq"),
      PW_SEEDED_DATABASE: join(env.RUNNER_TEMP!, "test-data-responsive-seed", "app.db"),
      RACEIQ_SCREENSHOT_DIR: output,
      RACEIQ_SCREENSHOT_BASELINE: isBase ? "1" : "0",
      E2E_SERVER_MODE: "compiled",
      PW_SCREENSHOT_WORKERS: "2",
      PW_SERVER_SET: "seeded",
      PW_SCREENSHOT_ONLY: "1",
      PW_SEED_SCREENSHOTS: "1",
    });
    break;
  }
  case "save-render": {
    const artifact = join(env.RUNNER_TEMP!, `screenshot-render-${env.SHARD}`);
    mkdirSync(artifact, { recursive: true });
    for (const name of ["current-responsive", "base-responsive"]) {
      const source = join(env.RUNNER_TEMP!, name);
      if (existsSync(source)) cpSync(source, join(artifact, name), { recursive: true });
    }
    writeFileSync(join(artifact, "current-status.txt"), env.CURRENT_STATUS ?? "");
    writeFileSync(join(artifact, "base-status.txt"), env.BASE_STATUS ?? "");
    writeFileSync(join(artifact, "pr-number.txt"), env.PR_NUMBER ?? "");
    writeFileSync(join(artifact, "base-ref.txt"), env.BASE_REF ?? "");
    break;
  }
  case "fail-render":
    if (env.CURRENT_STATUS !== "success" || env.BASE_STATUS !== "success") {
      console.error("Responsive screenshot comparison unavailable: current or base capture failed; saved shard status is evidence, not a comparison.");
      process.exitCode = 1;
    }
    break;
  case "collect-screenshots": {
    const preview = join(env.GITHUB_WORKSPACE!, "pr-preview");
    run(["bun", "packages/tooling-ui/src/ui/merge-screenshot-renders.ts", "--input", join(env.RUNNER_TEMP!, "screenshot-renders"), "--output", preview]);
    break;
  }
  case "release-client":
    run(["bun", "install"], "apps/client");
    run(["bun", "run", "build"], "apps/client");
    // `client` build no longer typechecks; releases keep the gate.
    run(["bun", "check", "--build"], "apps/client");
    break;
  case "prepare-dist":
    mkdirSync("dist", { recursive: true });
    break;
  case "copy-client":
    cpSync("apps/client/dist", "dist/public", { recursive: true });
    break;
  case "copy-addon": {
    run(["bun", "packages/tooling-build/src/build/copy-libsql-addon.ts"]);
    run(["bun", "packages/tooling-build/src/build/copy-duckdb-runtime.ts"]);
    break;
  }
  case "patch-pe": {
    const rcedit = join(env.TEMP ?? env.RUNNER_TEMP ?? tmpdir(), "rcedit.exe");
    const response = await fetch("https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe");
    if (!response.ok) throw new Error(`rcedit download failed: ${response.status}`);
    await Bun.write(rcedit, response);
    run([rcedit, "dist/raceiq.exe", "--set-version-string", "ProductName", "RaceIQ", "--set-version-string", "InternalName", "RaceIQ"]);
    break;
  }
  case "smoke-server": {
    const executable = join(process.cwd(), "dist", process.platform === "win32" ? "raceiq.exe" : "raceiq");
    // Fails the job when the packaged binary cannot download and load the native speech library.
    run([executable, "speech-check"]);
    const server = Bun.spawn([executable], { cwd: "dist", stdout: "inherit", stderr: "inherit" });
    try {
      let ready = false;
      for (let attempt = 0; attempt < 30; attempt++) {
        if (server.exitCode !== null) throw new Error(`RaceIQ exited during startup with code ${server.exitCode}`);
        try {
          const response = await fetch("http://127.0.0.1:3117/");
          if (response.ok || response.status < 500) {
            ready = true;
            break;
          }
        } catch {}
        await Bun.sleep(1000);
      }
      if (!ready) throw new Error("RaceIQ did not listen on port 3117 within 30 seconds");
      const status = await fetch("http://127.0.0.1:3117/api/auth/status");
      if (!status.ok) throw new Error(`RaceIQ auth status failed: ${status.status}`);
      const body: unknown = await status.json();
      if (!body || typeof body !== "object" || !("features" in body) ||
          !body.features || typeof body.features !== "object" ||
          !("liveSpotterEngineer" in body.features) || body.features.liveSpotterEngineer !== true) {
        throw new Error("Packaged RaceIQ must ship with Live Spotter and Race Engineer enabled");
      }
      if (existsSync("dist/data/asset-packs.json")) await verifyPackedAssets("http://127.0.0.1:3117");
    } finally {
      server.kill();
    }
    break;
  }
  case "install-inno": {
    const installer = join(env.TEMP ?? env.RUNNER_TEMP ?? tmpdir(), "innosetup.exe");
    const response = await fetch("https://github.com/jrsoftware/issrc/releases/download/is-6_7_1/innosetup-6.7.1.exe");
    if (!response.ok) throw new Error(`Inno Setup download failed: ${response.status}`);
    await Bun.write(installer, response);
    run([installer, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/DIR=C:\\InnoSetup"]);
    if (env.GITHUB_PATH) appendFileSync(env.GITHUB_PATH, "C:\\InnoSetup\n");
    break;
  }
  case "safe-git":
    run(["git", "config", "--global", "--add", "safe.directory", env.GITHUB_WORKSPACE ?? process.cwd()]);
    break;
  case "release-summary":
    summary(env.SKIP_TESTS === "true" ? "## Release test mode\n\nPlaywright tests skipped by manual dispatch input after local verification." : "## Release test mode\n\nPlaywright tests enabled.");
    break;
  case "download-sizes": {
    const files = readdirSync(args[0]!, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:zip|exe|AppImage|gz)$/.test(entry.name))
      .map((entry) => `| ${entry.name} | ${(statSync(join(entry.parentPath, entry.name)).size / 1e6).toFixed(1)} MB |`)
      .sort();
    summary(`## Download sizes\n\n| File | Size |\n|---|---:|\n${files.join("\n")}`);
    break;
  }
  default:
    throw new Error(`Unknown workflow operation: ${operation}`);
}
