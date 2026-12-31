import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { REPO, WORK } from "./lib.mjs";

// The database stores recordings as /tmp/..., which Windows resolves from the root of the repo's drive.
const data = resolve(REPO, "/tmp/raceiq-promo-test-data"), home = `${WORK}/home`;
if (!existsSync(data)) {
  mkdirSync(dirname(data), { recursive: true });
  const unpacked = mkdtempSync(`${dirname(data)}/raceiq-promo-`);
  execFileSync("tar", ["-xf", "-"], { cwd: unpacked, input: zstdDecompressSync(readFileSync(`${import.meta.dirname}/../demo-data/demo-data.tar.zst`)) });
  renameSync(`${unpacked}/raceiq-promo-test-data`, data);
  if (!existsSync(home)) renameSync(`${unpacked}/home`, home);
}

const cache = process.env.XDG_CACHE_HOME ?? `${homedir()}/.cache`;
const start = (cmd, args, cwd, env) => spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: "inherit" });
execFileSync("bun", ["packages/tooling/dev/paraglide-dev.ts", "--once", "--js-only"], { cwd: REPO, stdio: "inherit" });
// Track scenery is served only to requests carrying the token both servers share, as in `bun run dev`.
const token = randomBytes(32).toString("hex");
const children = [
  start(process.execPath, [`${import.meta.dirname}/replies.mjs`], REPO),
  start("bun", ["--env-file=.env.development", "run", "apps/backend/src/bootstrap.ts", "--onboarding", "false"], REPO, { XDG_CACHE_HOME: cache, HOME: home, USERPROFILE: home, SERVER_PORT: "3917", UDP_PORT: "15917", DATA_DIR: data, DEV_LOCAL_AI_PROXY_TOKEN: token }),
  start("bun", ["run", "dev", "--", "--host", "127.0.0.1", "--port", "5917"], `${REPO}/apps/client`, { SERVER_PORT: "3917", DEV_LOCAL_AI_PROXY_TOKEN: token }),
];
const stop = () => { for (const c of children) c.kill(); process.exit(); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
