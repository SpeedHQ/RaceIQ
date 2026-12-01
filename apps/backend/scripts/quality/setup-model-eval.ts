#!/usr/bin/env bun
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { evalStorageUrl } from "../../src/mastra/eval-storage-url";

const raceiqDataDir = await mkdtemp(`${tmpdir()}/raceiq-setup-model-eval-`);
try {
  const env = {
    ...process.env,
    DATA_DIR: raceiqDataDir,
    MASTRA_STORAGE_URL: evalStorageUrl(),
    MASTRA_OBSERVABILITY_PATH: process.env.MASTRA_OBSERVABILITY_PATH ?? resolve("data/mastra-model-evals-observability.duckdb"),
  };
  const child = Bun.spawn([process.execPath, resolve(import.meta.dir, "run-setup-model-eval.ts"), ...process.argv.slice(2)], { env, stdout: "inherit", stderr: "inherit" });
  process.exitCode = await child.exited;
} finally {
  await rm(raceiqDataDir, { recursive: true, force: true });
}
