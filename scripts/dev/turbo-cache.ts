import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cacheDir = join(tmpdir(), "turbo-cache");

if (process.argv.includes("--clean")) {
  const target = process.env.TURBO_CACHE_DIR || cacheDir;
  rmSync(target, { recursive: true, force: true });
  console.log(`Removed Turbo cache: ${target}`);
  process.exit(0);
}

// CI restores `.turbo/cache` via actions/cache. Keyed on GITHUB_ACTIONS because agent shells set CI=true.
if (process.env.GITHUB_ACTIONS) process.exit(0);

const configDir = resolve(import.meta.dir, "../../.turbo");
const configPath = join(configDir, "config.json");
const config: Record<string, unknown> = existsSync(configPath)
  ? JSON.parse(readFileSync(configPath, "utf8"))
  : {};

if (config.cacheDir !== cacheDir) {
  mkdirSync(configDir, { recursive: true });
  writeFileSync(configPath, `${JSON.stringify({ ...config, cacheDir }, null, 2)}\n`);
}
