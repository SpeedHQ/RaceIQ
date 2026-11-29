#!/usr/bin/env bun
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const subscription = args.includes("--provider=chatgpt-subscription");
const directory = subscription ? undefined : await mkdtemp(`${tmpdir()}/raceiq-model-eval-`);
try {
  const env = directory ? {
    ...process.env,
    DATA_DIR: directory,
    MASTRA_STORAGE_URL: process.env.MASTRA_STORAGE_URL ?? `file:${resolve("data/mastra-model-evals.db")}`,
    MASTRA_OBSERVABILITY_PATH: process.env.MASTRA_OBSERVABILITY_PATH ?? resolve("data/mastra-model-evals-observability.duckdb"),
  } : process.env;
  const script = subscription ? "subscription-model-eval.ts" : "run-model-eval.ts";
  const child = Bun.spawn([process.execPath, resolve(import.meta.dir, script), ...args], { env, stdout: "inherit", stderr: "inherit" });
  process.exitCode = await child.exited;
} finally {
  if (directory) await rm(directory, { recursive: true, force: true });
}
