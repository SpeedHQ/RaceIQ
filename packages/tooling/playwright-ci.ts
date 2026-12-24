#!/usr/bin/env bun

import { specFileFilters, unmatchedFilters } from "./ci/e2e-runner-plan";
import { pullSpecFixtures } from "./test/seeded-database";

const [command, ...commandArgs] = Bun.argv.slice(2);
const projectArgs = (Bun.env.PLAYWRIGHT_PROJECTS ?? "").trim().split(/\s+/).filter(Boolean);

if (!command) {
  console.error("Usage: bun packages/tooling/playwright-ci.ts <playwright-command> [args...]");
  process.exit(2);
}

const fileFilters = command === "test" ? specFileFilters(Bun.env.PLAYWRIGHT_SPEC_FILES) : [];
const playwrightArgs = [command, ...fileFilters, ...commandArgs, ...projectArgs];
const playwrightCli = Bun.resolveSync("@playwright/test/cli", process.cwd());
const nodeExecutable = Bun.which("node");

if (!nodeExecutable) {
  console.error("Node.js executable not found; Playwright requires Node.js 20 or newer.");
  process.exit(2);
}

if (command === "test" && !commandArgs.includes("--list")) await pullSpecFixtures();

const child = Bun.spawn([nodeExecutable, playwrightCli, ...playwrightArgs], {
  cwd: process.cwd(),
  env: Bun.env,
  stdout: "pipe",
  stderr: "pipe",
});

const captureStdout = command === "test" && commandArgs.includes("--list");
const hasShard = commandArgs.some((arg) => arg === "--shard" || arg.startsWith("--shard="));
const stdoutChunks: Uint8Array[] = [];

async function streamOutput(stream: ReadableStream<Uint8Array>, target: NodeJS.WriteStream, capture = false): Promise<void> {
  for await (const chunk of stream) {
    target.write(chunk);
    if (capture) stdoutChunks.push(chunk);
  }
}

const [exitCode] = await Promise.all([
  child.exited,
  streamOutput(child.stdout, process.stdout, captureStdout),
  streamOutput(child.stderr, process.stderr),
]);

const stdout = new TextDecoder().decode(Buffer.concat(stdoutChunks));

if (command === "test" && commandArgs.includes("--list")) {
  if (exitCode !== 0) process.exit(exitCode);
  if (!hasShard && !/Total:\s+[1-9]\d*\s+tests/.test(stdout)) {
    console.error(`No Playwright tests discovered for ${projectArgs.join(" ")}`);
    process.exit(1);
  }
  const unmatched = hasShard ? [] : unmatchedFilters(stdout, fileFilters);
  if (unmatched.length > 0) {
    console.error(`No Playwright tests discovered for: ${unmatched.join(", ")}`);
    process.exit(1);
  }
}

process.exit(exitCode);
