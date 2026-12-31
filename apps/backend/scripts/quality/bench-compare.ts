#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import type { BenchmarkContext, BenchmarkMetric, BenchmarkMetricReport, BenchmarkUnit } from "../../test/benchmarks/benchmark-metrics";
import { median, pairedHierarchicalMedianChange, type RelativeEstimate } from "../../test/benchmarks/benchmark-statistics";

const args = process.argv.slice(2);
const option = (name: string): string | undefined => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
const numberOption = (name: string, fallback: number): number => {
  const value = Number(option(name) ?? fallback);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be finite and non-negative`);
  return value;
};
const medianThreshold = numberOption("--median-threshold", 10);
const retainedHeapThreshold = numberOption("--retained-heap-threshold", 10);
const maxCpuError = numberOption("--max-cpu-error", 3);
const maxRetainedHeapError = numberOption("--max-retained-heap-error", 5);
const bootstrapSamples = numberOption("--bootstrap-samples", 10_000);
const title = option("--title") ?? "Benchmark comparison";
const expectedSuites = option("--expect-suites")?.split(",").filter(Boolean) ?? [];
const files = args.filter((arg) => !arg.startsWith("--"));
if (files.length === 0 || files.length % 2 !== 0 || !Number.isInteger(bootstrapSamples) || bootstrapSamples <= 0) throw new Error("Expected paired report files and positive integer bootstrap samples");

function fail(message: string): never { throw new Error(message); }
function finite(value: unknown): value is number { return typeof value === "number" && Number.isFinite(value); }
function isContext(value: unknown): value is BenchmarkContext {
  if (typeof value !== "object" || value === null) return false;
  const context = value as Record<string, unknown>;
  const cpu = context.cpu as Record<string, unknown> | undefined;
  const os = context.os as Record<string, unknown> | undefined;
  return typeof context.runtime === "string" && typeof cpu?.name === "string" && Number.isInteger(cpu.logicalCount) && Number(cpu.logicalCount) > 0
    && typeof os?.platform === "string" && typeof os.release === "string" && typeof os.arch === "string";
}

const cpuBudget = { threshold: medianThreshold, maxError: maxCpuError };
const budgets: Record<BenchmarkUnit, { threshold: number; maxError: number }> = {
  ns: cpuBudget,
  "ns/frame": cpuBudget,
  "ns/packet": cpuBudget,
  bytes: { threshold: retainedHeapThreshold, maxError: maxRetainedHeapError },
};
function isMetric(value: unknown): value is BenchmarkMetric {
  if (typeof value !== "object" || value === null) return false;
  const metric = value as Record<string, unknown>;
  return typeof metric.name === "string" && typeof metric.unit === "string" && Object.hasOwn(budgets, metric.unit)
    && (metric.error === undefined || typeof metric.error === "string")
    && Array.isArray(metric.samples)
    && metric.samples.every((group) => Array.isArray(group) && group.length > 0 && group.every(finite));
}
function readReport(path: string): BenchmarkMetricReport | null {
  if (!existsSync(path)) return null;
  let value: unknown;
  try { value = JSON.parse(readFileSync(path, "utf8")); } catch (error) { fail(`Malformed JSON in ${path}: ${error instanceof Error ? error.message : String(error)}`); }
  if (typeof value !== "object" || value === null) fail(`${path}: report must be object`);
  const report = value as Record<string, unknown>;
  if (report.schemaVersion !== 3 || typeof report.suite !== "string" || typeof report.config !== "object" || report.config === null || !isContext(report.context)) fail(`${path}: invalid schema version, suite, config, or context`);
  if (!Array.isArray(report.metrics) || report.metrics.length === 0) fail(`${path}: metrics must not be empty`);
  const malformed = report.metrics.findIndex((metric) => !isMetric(metric));
  if (malformed !== -1) fail(`${path}: metric ${malformed} is malformed`);
  return value as BenchmarkMetricReport;
}
function equal(a: unknown, b: unknown): boolean { return JSON.stringify(a) === JSON.stringify(b); }

type Pair = { base: BenchmarkMetricReport | null; current: BenchmarkMetricReport | null };
const suites = new Map<string, Pair[]>();
const missingReports: string[] = [];
for (let index = 0; index < files.length; index += 2) {
  const [base, current] = [files[index]!, files[index + 1]!].map((path) => {
    const report = readReport(path);
    if (!report) missingReports.push(basename(path));
    return report;
  }) as [Pair["base"], Pair["current"]];
  if (base && current && (base.suite !== current.suite || !equal(base.context, current.context) || !equal(base.config, current.config))) fail(`Pair ${index / 2 + 1}: base/current suite, context, or config mismatch`);
  const suite = (current ?? base)?.suite;
  if (suite) suites.set(suite, [...suites.get(suite) ?? [], { base, current }]);
}
if (suites.size === 0) fail("No benchmark report was produced");

function classify(result: RelativeEstimate | null, { threshold, maxError }: { threshold: number; maxError: number }): "PASS" | "REGRESSION" | "INCONCLUSIVE" {
  if (!result) return "INCONCLUSIVE";
  if (result.ci95[0] > threshold) return "REGRESSION";
  if (result.ci95[1] <= threshold && result.marginPct <= maxError) return "PASS";
  return "INCONCLUSIVE";
}
function findMetric(report: BenchmarkMetricReport | null, name: string): BenchmarkMetric | undefined {
  return report?.metrics.find((metric) => metric.name === name);
}
function samplesOf(report: BenchmarkMetricReport | null, name: string): number[][] | null {
  const samples = findMetric(report, name)?.samples;
  return samples?.length ? samples : null;
}

const uncollected = new Map<string, Set<string>>();
function noteUncollected(suite: string, side: keyof Pair, report: BenchmarkMetricReport | null, name: string): void {
  if (!report || samplesOf(report, name)) return;
  const metric = findMetric(report, name);
  // A metric the base never declared is new, which its table row already says.
  if (!metric && side === "base") return;
  const reason = (metric?.error ?? "absent from the report").split("\n", 1)[0]!.slice(0, 300);
  const key = `${suite} (${side}) did not collect: ${reason}`;
  uncollected.set(key, (uncollected.get(key) ?? new Set()).add(name));
}

type Row = { status: "PASS" | "REGRESSION" | "INCONCLUSIVE" | "NEW" | "NO BASE" | "MISSING"; text: string };
function compareMetric(suite: string, pairs: readonly Pair[], { name, unit }: BenchmarkMetric): Row {
  const rounds = pairs.map(({ base, current }) => {
    noteUncollected(suite, "base", base, name);
    noteUncollected(suite, "current", current, name);
    return { base: samplesOf(base, name), current: samplesOf(current, name) };
  });
  const paired = rounds.flatMap(({ base, current }) => base && current ? [{ base, current }] : []);
  const base = paired[0]?.base ?? rounds.find((round) => round.base)?.base;
  const current = paired[0]?.current ?? rounds.find((round) => round.current)?.current;
  const row = (status: Row["status"], change: string, margin: string): Row => ({
    status,
    text: `| ${suite} | ${name} | ${unit} | ${base ? median(base.flat()).toFixed(2) : "—"} | ${current ? median(current.flat()).toFixed(2) : "—"} | ${change} | ${margin} | ${status} |`,
  });
  if (!current) return row("MISSING", "not collected", "—");
  if (!base) {
    const isNew = pairs.some((pair) => pair.base) && !pairs.some((pair) => findMetric(pair.base, name));
    return row(isNew ? "NEW" : "NO BASE", isNew ? "new metric" : "base not collected", "—");
  }
  const result = pairedHierarchicalMedianChange(paired, { bootstrapSamples, seed: 0x322 });
  const status = classify(result, budgets[unit]);
  if (!result) return row(status, "unmeasurable", "—");
  return row(status, `${result.estimatePct.toFixed(2)}% (${result.ci95[0].toFixed(2)}%, ${result.ci95[1].toFixed(2)}%)`, `${result.marginPct.toFixed(2)}%`);
}
function compareSuite([suite, pairs]: [string, Pair[]]): Row[] {
  const metrics = new Map<string, BenchmarkMetric>();
  for (const report of [...pairs.map((pair) => pair.current), ...pairs.map((pair) => pair.base)]) {
    for (const metric of report?.metrics ?? []) if (!metrics.has(metric.name)) metrics.set(metric.name, metric);
  }
  return [...metrics.values()].map((metric) => compareMetric(suite, pairs, metric));
}
function suiteCollected(suite: string): boolean {
  return (suites.get(suite) ?? []).some(({ current }) => current?.metrics.some((metric) => metric.samples.length > 0));
}

const rows = [...suites].flatMap(compareSuite);
const warnings = [
  ...[...new Set([...expectedSuites, ...suites.keys()])].filter((suite) => !suiteCollected(suite)).map((suite) => `Missing metric group: **${suite}**`),
  ...missingReports.map((file) => `Report not produced: \`${file}\``),
  ...[...uncollected].map(([reason, names]) => `${reason} — ${[...names].map((name) => `\`${name}\``).join(", ")}`),
];
const reports = [...suites.values()].map((pairs) => pairs.flatMap(({ base, current }) => current ?? base ?? [])[0]!);
const context = reports[0]!.context;
const sections = [
  `## ${title}`,
  ...(warnings.length > 0 ? [`> [!WARNING]\n> Some benchmark metrics are missing from this comparison.\n${warnings.map((warning) => `> - ${warning}`).join("\n")}`] : []),
  `Runtime: \`${context.runtime}\`; CPU: \`${context.cpu.name}\` (${context.cpu.logicalCount} logical); OS: \`${context.os.platform} ${context.os.release} ${context.os.arch}\``,
  reports.map(({ suite, config }) => `- ${suite}: ${Object.entries(config).map(([key, value]) => `${key}=${value}`).join(", ")}`).join("\n"),
  `| Suite | Metric | Unit | Baseline median | Current median | Estimated change (95% CI) | CI margin | Result |\n|---|---|---|---:|---:|---:|---:|---|\n${rows.map((row) => row.text).join("\n")}`,
];
console.log(sections.join("\n\n"));
if (args.includes("--fail-on-regression") && rows.some((row) => row.status === "REGRESSION")) process.exit(1);
