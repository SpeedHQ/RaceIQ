#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { JSONReport, JSONReportSpec, JSONReportSuite } from "@playwright/test/reporter";
import { listTestFiles } from "../test/list-test-files";
import { seededAreaDirectories, selectableProjects, webgpuProject } from "./e2e-project-inventory";
import { median, type SpecSeconds, type SpecTimings } from "./e2e-runner-plan";

export interface TimedRun {
  id: string;
  /** Result of the whole CI run; absent for reports read from a directory. */
  conclusion?: string;
  reports: JSONReport[];
}

export interface TimingUpdate {
  timings: SpecTimings;
  used: string[];
  ignored: { id: string; problem: string }[];
  /** Repository paths of specs without a recorded time. */
  unrecorded: string[];
}

const root = resolve(import.meta.dir, "../../..");
const timingsPath = join(root, "packages/tooling/ci/e2e-spec-timings.json");
const artifactPrefix = "e2e-report-";
const minimumValues = 3;
const projects: readonly string[] = selectableProjects;
const specLocation = /(?:^|\/)(?:packages\/([^/]+)\/test\/e2e|apps\/e2e\/tests)\/(.+\.spec\.tsx?)$/;
const specsOutsideCi = /^apps\/e2e\/tests\/(?:recording|setup|upgrade)\//;

function runProblem({ conclusion = "success", reports }: TimedRun): string | undefined {
  if (conclusion !== "success") return `the run ended with ${conclusion || "no result"}`;
  if (reports.length === 0) return "it has no E2E timing report";
  if (reports.some(({ errors, stats }) => errors.length > 0 || stats.unexpected > 0)) return "a test failed";
  const shards = reports.flatMap(({ config }) => config.shard ?? []);
  const reported = new Set(shards.map(({ current }) => current)).size;
  if (shards.some(({ total }) => reported < total)) return "a shard has no report";
  return undefined;
}

function* specsOf(suites: readonly JSONReportSuite[]): Generator<JSONReportSpec> {
  for (const suite of suites) {
    yield* suite.specs;
    yield* specsOf(suite.suites ?? []);
  }
}

/** Specs in `seeded-imports` count for the feature that owns them, not for that shared project. */
function sharedSpecOwner(owningPackage: string | undefined, file: string): string {
  if (owningPackage) return owningPackage;
  const directory = file.split("/")[1]!;
  const area = Object.entries(seededAreaDirectories).find(([, directories]) => (directories as readonly string[]).includes(directory));
  return area?.[0] ?? directory;
}

function locate(project: string, path: string): { feature: string; file: string } {
  const [, owningPackage, file] = specLocation.exec(path) ?? [];
  if (!file) throw new Error(`Unexpected E2E spec location: ${path}`);
  return { feature: project === "seeded-imports" ? sharedSpecOwner(owningPackage, file) : project, file };
}

function runSeconds(reports: readonly JSONReport[]): SpecSeconds {
  const seconds: SpecSeconds = {};
  for (const { config, suites } of reports) {
    for (const spec of specsOf(suites)) {
      const path = posix.join(config.rootDir.replaceAll("\\", "/"), spec.file.replaceAll("\\", "/"));
      for (const test of spec.tests) {
        const result = test.results.at(-1);
        if (!result || test.status === "skipped" || !projects.includes(test.projectName)) continue;
        const { feature, file } = locate(test.projectName, path);
        const files = seconds[feature] ??= {};
        files[file] = (files[file] ?? 0) + result.duration / 1000;
      }
    }
  }
  return seconds;
}

function specPaths(feature: string, file: string): string[] {
  const owningPackage = feature === webgpuProject ? "lap-replay" : feature;
  return [`packages/${owningPackage}/test/e2e/${file}`, `apps/e2e/tests/${file}`];
}

function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a < b ? -1 : 1));
}

function mergeSeconds(previous: SpecSeconds, runs: readonly SpecSeconds[], exists: (feature: string, file: string) => boolean): SpecSeconds {
  const merged: SpecSeconds = {};
  for (const feature of new Set([previous, ...runs].flatMap(Object.keys))) {
    const files: Record<string, number> = {};
    for (const file of new Set([previous, ...runs].flatMap((times) => Object.keys(times[feature] ?? {})))) {
      if (!exists(feature, file)) continue;
      const values = runs.flatMap((times) => times[feature]?.[file] ?? []);
      const time = values.length >= minimumValues ? Math.max(1, Math.round(median(values)!)) : previous[feature]?.[file];
      if (time !== undefined) files[file] = time;
    }
    if (Object.keys(files).length > 0) merged[feature] = sortKeys(files);
  }
  return sortKeys(merged);
}

/** `specs` lists the repository paths of all current spec files. */
export function updateTimings(previous: SpecTimings, runs: readonly TimedRun[], specs: readonly string[], date: string): TimingUpdate {
  const ignored = runs.flatMap((run) => {
    const problem = runProblem(run);
    return problem ? [{ id: run.id, problem }] : [];
  });
  const usable = runs.filter(({ id }) => !ignored.some((run) => run.id === id));
  const current = new Set(specs);
  const seconds = mergeSeconds(previous.seconds, usable.map(({ reports }) => runSeconds(reports)),
    (feature, file) => specPaths(feature, file).some((path) => current.has(path)));
  const recorded = new Set(Object.entries(seconds).flatMap(([feature, files]) => Object.keys(files).flatMap((file) => specPaths(feature, file))));
  const used = usable.map(({ id }) => id);
  return {
    timings: { ...previous, source: `Median of ${used.length} runs, ${date} (Build & Test ${used.join(", ")})`, seconds },
    used,
    ignored,
    unrecorded: specs.filter((path) => specLocation.test(path) && !specsOutsideCi.test(path) && !recorded.has(path)),
  };
}

function readReports(directory: string): JSONReport[] {
  return [...new Bun.Glob("**/*.json").scanSync({ cwd: directory, absolute: true })].map((path) => JSON.parse(readFileSync(path, "utf8")));
}

function gh(...args: string[]): string {
  return execFileSync("gh", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

function downloadRun(id: string, directory: string): TimedRun {
  const conclusion = gh("run", "view", id, "--json", "conclusion", "--jq", ".conclusion");
  if (conclusion !== "success") return { id, conclusion, reports: [] };
  const artifacts = gh("api", "--paginate", `repos/{owner}/{repo}/actions/runs/${id}/artifacts?per_page=100`, "--jq", ".artifacts[] | select(.expired | not) | .name");
  if (!artifacts.split("\n").some((name) => name.startsWith(artifactPrefix))) return { id, conclusion, reports: [] };
  const target = join(directory, id);
  gh("run", "download", id, "--dir", target, "--pattern", `${artifactPrefix}*`);
  return { id, conclusion, reports: readReports(target) };
}

function downloadRuns(ids: readonly string[]): TimedRun[] {
  const directory = mkdtempSync(join(tmpdir(), "raceiq-e2e-timings-"));
  try {
    return ids.map((id) => downloadRun(id, directory));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function readRuns(directory: string): TimedRun[] {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => ({ id: name, reports: readReports(join(directory, name)) }));
}

function requestedRuns(): TimedRun[] {
  const { values } = parseArgs({ options: { runs: { type: "string" }, reports: { type: "string" } } });
  if (values.reports && !values.runs) return readRuns(resolve(values.reports));
  const ids = [...new Set((values.runs ?? "").split(",").map((id) => id.trim()).filter(Boolean))];
  if (values.reports || ids.length === 0 || ids.some((id) => !/^\d+$/.test(id))) {
    throw new Error("Usage: bun packages/tooling/ci/update-e2e-timings.ts --runs <id>,<id>,<id> | --reports <directory with one folder per run>");
  }
  return downloadRuns(ids);
}

if (import.meta.main) {
  const previous = JSON.parse(readFileSync(timingsPath, "utf8")) as SpecTimings;
  const { timings, used, ignored, unrecorded } = updateTimings(previous, requestedRuns(), listTestFiles(root), new Date().toISOString().slice(0, 10));
  for (const { id, problem } of ignored) console.log(`Ignored run ${id}: ${problem}.`);
  if (used.length === 0) throw new Error("No usable run; the recorded times are unchanged.");
  writeFileSync(timingsPath, `${JSON.stringify(timings, null, 2)}\n`);
  console.log(`Updated the E2E times from ${used.length} runs.`);
  for (const path of unrecorded) console.log(`Unknown time: ${path}`);
}
