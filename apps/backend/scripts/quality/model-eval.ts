#!/usr/bin/env bun
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { evalStorageUrl } from "../../src/mastra/eval-storage-url";

const args = process.argv.slice(2);
const compareLuna = args.includes("--compare-luna");
const coachingLuna = args.includes("--coaching-luna");
if ((compareLuna || coachingLuna) && args.length !== 1) throw Error("Luna evaluation modes take no other flags");
const subscription = args.includes("--provider=chatgpt-subscription");
const directory = subscription ? undefined : await mkdtemp(`${tmpdir()}/raceiq-model-eval-`);
let observations: string | undefined;
try {
  const env = directory ? {
    ...process.env,
    DATA_DIR: directory,
    MASTRA_STORAGE_URL: evalStorageUrl(),
    MASTRA_OBSERVABILITY_PATH: process.env.MASTRA_OBSERVABILITY_PATH ?? resolve("data/mastra-model-evals-observability.duckdb"),
    ...(compareLuna || coachingLuna ? {
      ...(coachingLuna ? { COACHING_RESULTS: resolve(directory, "coaching.jsonl") } : {}),
      EVAL_RACEIQ_ACCOUNT_DIR: process.env.EVAL_RACEIQ_ACCOUNT_DIR ?? resolve(process.env.DATA_DIR || "data"),
      MASTRA_STORAGE_URL: `file:${resolve(directory, "mastra.db")}`,
      MASTRA_OBSERVABILITY_PATH: resolve(directory, "observability.duckdb"),
    } : {}),
  } : process.env;
  const script = coachingLuna ? "coaching-luna-eval.ts" : compareLuna ? "compare-luna-eval.ts" : subscription ? "subscription-model-eval.ts" : "run-model-eval.ts";
  const child = Bun.spawn([process.execPath, resolve(import.meta.dir, script), ...args], { env, stdout: "inherit", stderr: "inherit" });
  process.exitCode = await child.exited;
  if (coachingLuna && directory) observations = await Bun.file(resolve(directory, "coaching.jsonl")).text();
} finally {
  if (directory) await rm(directory, { recursive: true, force: true });
}
if (observations) {
  const store = evalStorageUrl();
  const report = Bun.spawn([process.execPath, resolve(import.meta.dir, "coaching-studio.ts")], { env: { ...process.env, MASTRA_STORAGE_URL: store }, stdin: new Blob([observations]), stdout: "inherit", stderr: "inherit" });
  if (await report.exited) process.exitCode = 1;
}
