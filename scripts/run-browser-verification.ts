import { fileURLToPath } from "node:url";
import { seededDatabase } from "./test/seeded-database";

const [kind, ...args] = Bun.argv.slice(2);
const flags = {
  RACEIQ_FEATURE_F1_EXPERIMENTS: "true",
  RACEIQ_FEATURE_IRACING_ADAPTER: "true",
};
const root = fileURLToPath(new URL("..", import.meta.url));
const projects: Record<string, string[]> = {
  e2e: ["--workers=1", "--project=fresh-install", "--project=tunes", "--project=tunes-unseeded", "--project=seeded-e2e", "--project=seeded-routes", "--project=seeded-imports", "--project=lap-replay-webgpu", "--project=tracks-catalogue", "--project=cars-catalogue", "--project=lap-replay", "--project=sessions-page", "--project=session-analyse"],
  fresh: ["--project=fresh-install", "--max-failures=1"],
  tunes: ["--project=tunes", "--max-failures=1"],
  seeded: ["--project=seeded-e2e", "--project=lap-replay-webgpu", "--project=cars-catalogue", "--project=lap-replay", "--project=sessions-page", "--project=session-analyse", "--max-failures=1"],
};
if (kind !== "screenshots" && (!kind || !projects[kind])) throw new Error(`Unknown browser verification kind: ${kind}`);

const run = (command: string[], env: Record<string, string>) =>
  Bun.spawnSync(command, { cwd: root, env: { ...process.env, ...flags, ...env }, stdout: "inherit", stderr: "inherit" }).exitCode ?? 1;
// The fresh-install server is unseeded; every other kind starts a seeded server.
const seed = kind === "fresh" ? undefined : seededDatabase();

function verify(): number {
  let exitCode = run(["bun", "run", "build:browser"], flags);
  if (exitCode !== 0) return exitCode;
  if (seed) {
    exitCode = seed.prepare();
    if (exitCode !== 0) return exitCode;
  }
  if (kind === "screenshots") {
    return run(["bunx", "playwright", "test", "--config=playwright/responsive-screenshots.config.ts", ...args], {
      E2E_SERVER_MODE: "compiled", PW_SERVER_SET: "seeded", PW_SCREENSHOT_ONLY: "1", PW_SEED_SCREENSHOTS: "1", ...seed?.env,
    });
  }
  return run(["bunx", "turbo", "run", "test", "--filter=raceiq-e2e", "--", ...projects[kind!]!, ...args], {
    E2E_SERVER_MODE: "compiled", PW_SERVER_SET: kind === "e2e" ? "all" : kind!, ...seed?.env,
  });
}

let exitCode = 1;
try {
  exitCode = verify();
} finally {
  seed?.cleanup();
}
process.exit(exitCode);
