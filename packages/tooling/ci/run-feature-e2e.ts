#!/usr/bin/env bun
/**
 * Runs the features of one browser runner one after another, each as its own Playwright process with its own
 * server, data directory, output directory and receipt. A failed feature does not stop the ones after it.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { selectableProjects } from "./e2e-project-inventory";
import { receiptFileName, type FeatureReceipt, type ReceiptStatus } from "./e2e-receipt";
import { unitId, unitName, type RunnerUnit } from "./e2e-runner-plan";

interface RunOptions {
  units: readonly RunnerUnit[];
  /** The Playwright workspace; output, data and receipt directories are created inside it. */
  directory: string;
  /** Command that runs Playwright's `test` with the given arguments. */
  command: readonly string[];
  /** Ports every feature's servers must release before the next feature starts. */
  ports: readonly number[];
  portReleaseMs: number;
}

/** Fresh-install, tunes, seeded, unseeded tunes and the server launcher's readiness port. */
const serverPorts = [3118, 3119, 3120, 3121, 3139];
const knownFeatures: readonly string[] = selectableProjects;

function isUnit(value: unknown): value is RunnerUnit {
  const { feature, part, parts, serverSet, projects, files, timeLimitSeconds } = (value ?? {}) as Partial<RunnerUnit>;
  return [
    typeof feature === "string" && typeof serverSet === "string",
    Number.isInteger(part) && Number.isInteger(parts),
    Array.isArray(files) && files.every((file) => typeof file === "string" && file !== ""),
    typeof timeLimitSeconds === "number" && timeLimitSeconds > 0,
    // A bare or unknown name would become a Playwright file filter and run every project.
    Array.isArray(projects) && projects.length > 0 && projects.every((project) => knownFeatures.includes(project)),
  ].every(Boolean);
}

export function parseUnits(json: string | undefined): RunnerUnit[] {
  const units: unknown = JSON.parse(json || "null");
  if (!Array.isArray(units) || units.length === 0 || !units.every(isUnit)) {
    throw new Error("E2E_UNITS must be a non-empty JSON list of planned units with known Playwright projects");
  }
  return units;
}

function listening(port: number, host: string): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ port, host });
    const settle = (result: boolean) => { socket.destroy(); done(result); };
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

async function busyPorts(ports: readonly number[]): Promise<number[]> {
  const busy = await Promise.all(ports.map(async (port) => (await listening(port, "127.0.0.1")) || (await listening(port, "::1"))));
  return ports.filter((_, index) => busy[index]);
}

async function waitForFreePorts(ports: readonly number[], timeoutMs: number): Promise<number[]> {
  const deadline = Date.now() + timeoutMs;
  let busy = await busyPorts(ports);
  while (busy.length > 0 && Date.now() < deadline) {
    await Bun.sleep(200);
    busy = await busyPorts(ports);
  }
  return busy;
}

/** Playwright starts servers in their own process groups, so walk the parent links instead of signalling a group. */
function processTree(pid: number): number[] {
  const rows = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).stdout.trim().split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number));
  const tree = [pid];
  for (const parent of tree) tree.push(...rows.filter(([, ppid]) => ppid === parent).map(([child]) => child!));
  return tree;
}

function killTree(pid: number) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"]);
    return;
  }
  for (const member of processTree(pid)) {
    try {
      process.kill(member, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
}

async function runWithin(command: string[], options: { cwd: string; env: Record<string, string | undefined> }, limitMs: number): Promise<ReceiptStatus> {
  const child = Bun.spawn(command, { ...options, stdout: "inherit", stderr: "inherit" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(child.pid);
  }, limitMs);
  const exitCode = await child.exited;
  clearTimeout(timer);
  if (timedOut) return "timed-out";
  return exitCode === 0 ? "passed" : "failed";
}

function unitEnvironment(unit: RunnerUnit, data: string, report: string) {
  return {
    ...process.env,
    PLAYWRIGHT_PROJECTS: unit.projects.map((project) => `--project=${project}`).join(" "),
    PLAYWRIGHT_SPEC_FILES: JSON.stringify(unit.files),
    PW_SERVER_SET: unit.serverSet,
    PW_WORKERS: "1",
    PW_SEEDED_E2E_DATA_DIR: join(data, "seeded"),
    PW_TUNES_DATA_DIR: join(data, "tunes"),
    PW_TUNES_UNSEEDED_DATA_DIR: join(data, "tunes-unseeded"),
    PW_FRESH_INSTALL_DATA_DIR: join(data, "fresh"),
    E2E_REPORT_FILE: report,
  };
}

/** Lists first, so a project or file filter that matches no test fails the feature. */
async function runUnit(unit: RunnerUnit, options: RunOptions, data: string, output: string, report: string): Promise<ReceiptStatus> {
  const spawnOptions = { cwd: options.directory, env: unitEnvironment(unit, data, report) };
  const deadline = Date.now() + unit.timeLimitSeconds * 1000;
  const listed = await runWithin([...options.command, "--list"], spawnOptions, unit.timeLimitSeconds * 1000);
  if (listed !== "passed") return listed;
  return runWithin([...options.command, `--output=${output}`], spawnOptions, Math.max(1, deadline - Date.now()));
}

function testCounts(report: string): { tests: number; passed: number } {
  if (!existsSync(report)) return { tests: 0, passed: 0 };
  const { stats } = JSON.parse(readFileSync(report, "utf8")) as { stats: Record<"expected" | "unexpected" | "flaky" | "skipped", number> };
  return { tests: stats.expected + stats.unexpected + stats.flaky + stats.skipped, passed: stats.expected + stats.flaky };
}

/** Keeps the server logs, then frees the disk the feature's databases used. */
function removeData(data: string, output: string) {
  if (!existsSync(data)) return;
  const logs = [...new Bun.Glob("**/{raceiq*,crash}.log").scanSync({ cwd: data })];
  for (const log of logs) {
    mkdirSync(join(output, "server-logs"), { recursive: true });
    copyFileSync(join(data, log), join(output, "server-logs", log.replaceAll(/[\\/]/g, "-")));
  }
  rmSync(data, { recursive: true, force: true });
}

async function runFeature(unit: RunnerUnit, options: RunOptions): Promise<FeatureReceipt> {
  const data = join(options.directory, "test-data-runner", unitId(unit));
  const output = join(options.directory, "test-results", unitId(unit));
  const report = join(output, "e2e-report.json");
  const { feature, part, parts, files } = unit;
  const receipt = (status: ReceiptStatus, seconds: number, counts = { tests: 0, passed: 0 }): FeatureReceipt =>
    ({ feature, part, parts, status, ...counts, seconds, files });
  const busy = await waitForFreePorts(options.ports, options.portReleaseMs);
  if (busy.length > 0) {
    console.error(`${unitName(unit)}: not started, ports ${busy.join(", ")} are still in use`);
    return receipt("not-started", 0);
  }
  rmSync(data, { recursive: true, force: true });
  mkdirSync(data, { recursive: true });
  const started = Date.now();
  const status = await runUnit(unit, options, data, output, report);
  const counts = testCounts(report);
  const result = receipt(status === "passed" && counts.tests === 0 ? "failed" : status, Math.round((Date.now() - started) / 1000), counts);
  removeData(data, output);
  return result;
}

export async function runFeatures(options: RunOptions): Promise<FeatureReceipt[]> {
  const receiptDirectory = join(options.directory, "test-results", "receipts");
  rmSync(receiptDirectory, { recursive: true, force: true });
  mkdirSync(receiptDirectory, { recursive: true });
  const receipts: FeatureReceipt[] = [];
  for (const unit of options.units) {
    console.log(`::group::${unitName(unit)}`);
    const receipt = await runFeature(unit, options);
    writeFileSync(join(receiptDirectory, receiptFileName(unit)), JSON.stringify(receipt));
    console.log(`::endgroup::\n${unitName(unit)}: ${receipt.status}, ${receipt.passed}/${receipt.tests} tests, ${receipt.seconds} s`);
    receipts.push(receipt);
  }
  return receipts;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "../../..");
  const receipts = await runFeatures({
    units: parseUnits(process.env.E2E_UNITS),
    directory: join(root, "apps", "e2e"),
    command: [process.execPath, join(root, "packages", "tooling", "playwright-ci.ts"), "test"],
    ports: serverPorts,
    portReleaseMs: 15_000,
  });
  if (receipts.some(({ status }) => status !== "passed")) process.exitCode = 1;
}
