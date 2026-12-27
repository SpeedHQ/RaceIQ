#!/usr/bin/env bun
/**
 * Runs the features of one browser runner in a few parallel lanes. Each feature is its own Playwright process with
 * its own server, data directory, output directory and receipt, and each lane has its own ports. A failed feature
 * does not stop the others.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { selectableProjects } from "./e2e-project-inventory";
import { receiptFileName, type FeatureReceipt, type ReceiptStatus } from "./e2e-receipt";
import { lanesPerRunner, unitId, unitName, type RunnerUnit } from "./e2e-runner-plan";

interface Lane {
  /** Ports the lane's servers must release before its next feature starts. */
  ports: readonly number[];
  env: Record<string, string>;
}

interface RunOptions {
  units: readonly RunnerUnit[];
  /** The Playwright workspace; output, data and receipt directories are created inside it. */
  directory: string;
  /** Command that runs Playwright's `test` with the given arguments. */
  command: readonly string[];
  /** One feature at a time runs in each lane, on that lane's ports. */
  lanes: readonly Lane[];
  portReleaseMs: number;
}

const portVariables = {
  PW_FRESH_INSTALL_PORT: 3118, PW_TUNES_PORT: 3119, PW_SEEDED_E2E_PORT: 3120, PW_TUNES_UNSEEDED_PORT: 3121,
  PW_SERVERS_READY_PORT: 3139,
};
const udpPortVariables = {
  PW_FRESH_INSTALL_UDP_PORT: 15318, PW_TUNES_UDP_PORT: 15319, PW_SEEDED_E2E_UDP_PORT: 15320, PW_TUNES_UNSEEDED_UDP_PORT: 15321,
};

export function createLanes(count: number): Lane[] {
  return Array.from({ length: count }, (_, lane) => {
    const shifted = (variables: Record<string, number>) => Object.entries(variables).map(([name, port]) => [name, port + lane * 100] as const);
    const ports = shifted(portVariables);
    return {
      ports: ports.map(([, port]) => port),
      env: Object.fromEntries([...ports, ...shifted(udpPortVariables)].map(([name, port]) => [name, String(port)])),
    };
  });
}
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

/** Names the feature on each line, because lanes write at the same time. GitHub reads `::error` only at the start of a line. */
async function forwardLines(stream: ReadableStream<Uint8Array>, name: string) {
  const decoder = new TextDecoder();
  let rest = "";
  const print = (line: string) => console.log(line.startsWith("::") ? line : `[${name}] ${line}`);
  for await (const chunk of stream) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines) print(line);
  }
  if (rest) print(rest);
}

interface SpawnOptions {
  name: string;
  cwd: string;
  env: Record<string, string | undefined>;
}

async function runWithin(command: string[], { name, ...options }: SpawnOptions, limitMs: number): Promise<ReceiptStatus> {
  const child = Bun.spawn(command, { ...options, stdout: "pipe", stderr: "pipe" });
  const forwarded = Promise.all([forwardLines(child.stdout, name), forwardLines(child.stderr, name)]);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(child.pid);
  }, limitMs);
  const exitCode = await child.exited;
  clearTimeout(timer);
  // A server that outlives Playwright keeps the pipes open, so do not wait for their end without a limit.
  await Promise.race([forwarded, Bun.sleep(2_000)]);
  if (timedOut) return "timed-out";
  return exitCode === 0 ? "passed" : "failed";
}

function unitEnvironment(unit: RunnerUnit, lane: Lane, data: string, report: string) {
  return {
    ...process.env,
    ...lane.env,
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
async function runUnit(unit: RunnerUnit, lane: Lane, options: RunOptions, data: string, output: string, report: string): Promise<ReceiptStatus> {
  const spawnOptions = { name: unitName(unit), cwd: options.directory, env: unitEnvironment(unit, lane, data, report) };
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

async function runFeature(unit: RunnerUnit, lane: Lane, options: RunOptions): Promise<FeatureReceipt> {
  const data = join(options.directory, "test-data-runner", unitId(unit));
  const output = join(options.directory, "test-results", unitId(unit));
  const report = join(output, "e2e-report.json");
  const { feature, part, parts, files } = unit;
  const receipt = (status: ReceiptStatus, seconds: number, counts = { tests: 0, passed: 0 }): FeatureReceipt =>
    ({ feature, part, parts, status, ...counts, seconds, files });
  const busy = await waitForFreePorts(lane.ports, options.portReleaseMs);
  if (busy.length > 0) {
    console.error(`${unitName(unit)}: not started, ports ${busy.join(", ")} are still in use`);
    return receipt("not-started", 0);
  }
  rmSync(data, { recursive: true, force: true });
  mkdirSync(data, { recursive: true });
  const started = Date.now();
  const status = await runUnit(unit, lane, options, data, output, report);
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
  const waiting = [...options.units.entries()];
  await Promise.all(options.lanes.map(async (lane) => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [index, unit] = next;
      console.log(`${unitName(unit)}: started`);
      const receipt = await runFeature(unit, lane, options);
      writeFileSync(join(receiptDirectory, receiptFileName(unit)), JSON.stringify(receipt));
      console.log(`${unitName(unit)}: ${receipt.status}, ${receipt.passed}/${receipt.tests} tests, ${receipt.seconds} s`);
      receipts[index] = receipt;
    }
  }));
  return receipts;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "../../..");
  const receipts = await runFeatures({
    units: parseUnits(process.env.E2E_UNITS),
    directory: join(root, "apps", "e2e"),
    command: [process.execPath, join(root, "packages", "tooling", "playwright-ci.ts"), "test"],
    lanes: createLanes(lanesPerRunner),
    portReleaseMs: 15_000,
  });
  process.exit(receipts.every(({ status }) => status === "passed") ? 0 : 1);
}
