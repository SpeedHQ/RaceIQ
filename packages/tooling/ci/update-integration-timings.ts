import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { discoverTestOwners, readSuiteFiles } from "../test/owners";
import type { IntegrationTimings } from "../test/suite-processes";

const [reports] = process.argv.slice(2);
if (!reports) {
  console.error("Usage: bun packages/tooling/ci/update-integration-timings.ts <directory of JUnit reports>");
  process.exit(2);
}

const root = resolve(import.meta.dir, "../../..");
const timingsPath = resolve(root, "packages/tooling/test/integration-timings.json");
const timings = JSON.parse(readFileSync(timingsPath, "utf8")) as IntegrationTimings;

/** Seconds per file from every report under the directory. */
function readReports(directory: string): Map<string, number[]> {
  const samples = new Map<string, number[]>();
  for (const report of new Bun.Glob("**/*.xml").scanSync({ cwd: directory, absolute: true })) {
    // Only a file's own suite has its path as the name; nested suites are describe blocks.
    for (const [, name, seconds] of readFileSync(report, "utf8").matchAll(/<testsuite name="([^"]+)" file="\1"[^>]*? time="([\d.]+)"/g)) {
      const file = name!.replaceAll("\\", "/");
      samples.set(file, [...(samples.get(file) ?? []), Number(seconds)]);
    }
  }
  return samples;
}

const samples = readReports(resolve(reports));
const files = discoverTestOwners(root).flatMap((owner) => readSuiteFiles(root, owner, "integration")).sort();
if (!files.some((file) => samples.has(file))) throw new Error(`${reports}: no times for any integration test file`);

function newTime(file: string): number | undefined {
  const values = samples.get(file)?.sort((a, b) => a - b);
  return values ? Math.round(values[values.length >> 1]! * 100) / 100 : timings.seconds[file];
}

const seconds = Object.fromEntries(files.flatMap((file) => {
  const time = newTime(file);
  return time === undefined ? [] : [[file, time]];
}));
writeFileSync(timingsPath, `${JSON.stringify({ ...timings, seconds }, null, 2)}\n`);
console.log(`${samples.size} files measured, ${files.length - Object.keys(seconds).length} without a time.`);
