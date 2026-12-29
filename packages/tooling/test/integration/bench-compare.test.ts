import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempDirs: string[] = [];
afterEach(() => { for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

type Metric = { name: string; unit: string; samples: number[][]; error?: string };
type Options = {
  timing?: number[][];
  heap?: number[];
  runtime?: string;
  suite?: string;
  metrics?: Metric[];
};
function report(options: Options = {}): string {
  const timing = options.timing ?? [Array(20).fill(100), Array(20).fill(100), Array(20).fill(100)];
  const heap = options.heap ?? Array(15).fill(100);
  return JSON.stringify({
    schemaVersion: 3, suite: options.suite ?? "replay",
    config: { processes: 3, caseOrder: "forward" },
    context: { runtime: options.runtime ?? "Bun test", cpu: { name: "test CPU", logicalCount: 4 }, os: { platform: "test", release: "1", arch: "arm64" } },
    metrics: options.metrics ?? [
      { name: "replay/sample (CPU)", unit: "ns", samples: timing },
      { name: "replay/sample (retained heap)", unit: "bytes", samples: heap.map((value) => [value]) },
    ],
  });
}
const parseMetric: Metric = { name: "fm-2023/parse.nsPerFrame", unit: "ns/frame", samples: [[200, 200, 200]] };
const memoryMetric: Metric = { name: "fm-2023/memory.parse.retainedAdditionalBytes", unit: "bytes", samples: [[50, 50, 50]] };
const pipeline = (...metrics: Metric[]): string => report({ suite: "pipeline", metrics });
const expectBoth = "--expect-suites=replay,pipeline";
/** A null report is a file the benchmark run never wrote. */
async function compare(reports: (string | null)[], extra: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "raceiq-compare-"));
  tempDirs.push(dir);
  const paths: string[] = [];
  for (const [index, contents] of reports.entries()) {
    const path = join(dir, `${index}.json`);
    if (contents !== null) await Bun.write(path, contents);
    paths.push(path);
  }
  const proc = Bun.spawn([process.execPath, "apps/backend/scripts/quality/bench-compare.ts", ...paths, "--bootstrap-samples=200", ...extra], { stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code, output: `${stdout}\n${stderr}` };
}
function paired(baseTiming: number[][], currentTiming: number[][], baseHeap = Array(15).fill(100), currentHeap = Array(15).fill(100)): string[] {
  return [report({ timing: baseTiming, heap: baseHeap }), report({ timing: currentTiming, heap: currentHeap }), report({ timing: baseTiming, heap: baseHeap }), report({ timing: currentTiming, heap: currentHeap })];
}

describe("paired benchmark comparison", () => {
  test("identical reports are deterministic zero-width PASS", async () => {
    const result = await compare(paired([Array(20).fill(100), Array(20).fill(100), Array(20).fill(100)], [Array(20).fill(100), Array(20).fill(100), Array(20).fill(100)]), ["--fail-on-regression"]);
    expect(result.code).toBe(0);
    expect(result.output).toContain("0.00%");
    expect(result.output.match(/PASS/g)?.length).toBe(2);
  });
  test("narrow CPU and heap regressions fail", async () => {
    const result = await compare(paired([Array(20).fill(100), Array(20).fill(100), Array(20).fill(100)], [Array(20).fill(112), Array(20).fill(112), Array(20).fill(112)], Array(15).fill(100), Array(15).fill(112)), ["--median-threshold=10", "--retained-heap-threshold=10", "--fail-on-regression"]);
    expect(result.code).toBe(1);
    expect(result.output.match(/REGRESSION/g)?.length).toBe(2);
  });
  test("precise sub-threshold changes pass", async () => {
    const result = await compare(paired([Array(20).fill(100), Array(20).fill(100), Array(20).fill(100)], [Array(20).fill(105), Array(20).fill(105), Array(20).fill(105)]), ["--fail-on-regression"]);
    expect(result.code).toBe(0);
    expect(result.output).toContain("PASS");
  });
  test("threshold crossing, error budget overflow, and unmeasurable heap are inconclusive", async () => {
    const crossing = await compare(paired([Array(20).fill(100), Array(20).fill(100), Array(20).fill(100)], [Array(20).fill(50), Array(20).fill(100), Array(20).fill(200)]), ["--fail-on-regression"]);
    expect(crossing.code).toBe(0);
    expect(crossing.output).toContain("INCONCLUSIVE");
    const noisyGroups = Array.from({ length: 3 }, () => [...Array(10).fill(50), ...Array(10).fill(150)]);
    const noisy = await compare(paired([Array(20).fill(100), Array(20).fill(100), Array(20).fill(100)], noisyGroups), ["--max-cpu-error=0.1", "--fail-on-regression"]);
    expect(noisy.output).toContain("INCONCLUSIVE");
    const heap = await compare(paired([Array(20).fill(100), Array(20).fill(100), Array(20).fill(100)], [Array(20).fill(100), Array(20).fill(100), Array(20).fill(100)], Array(15).fill(0), Array(15).fill(10)), ["--fail-on-regression"]);
    expect(heap.output).toContain("unmeasurable");
  });
  test("rejects malformed and mismatched reports", async () => {
    const malformed = await compare(["{}", report()], ["--fail-on-regression"]);
    expect(malformed.code).toBe(1);
    const mismatch = await compare([report(), report({ runtime: "other" })]);
    expect(mismatch.code).toBe(1);
  });
  test("repeated seeded runs emit identical output", async () => {
    const reports = paired([Array(20).fill(100), Array(20).fill(101), Array(20).fill(99)], [Array(20).fill(103), Array(20).fill(104), Array(20).fill(102)]);
    const first = await compare(reports);
    const second = await compare(reports);
    expect(first.output).toBe(second.output);
  });
  test("pipeline metrics share the table with their report name and unit", async () => {
    const result = await compare([report(), report(), pipeline(parseMetric, memoryMetric), pipeline(parseMetric, memoryMetric)], [expectBoth]);
    expect(result.code).toBe(0);
    expect(result.output).toContain("| pipeline | fm-2023/parse.nsPerFrame | ns/frame | 200.00 | 200.00 | 0.00% (0.00%, 0.00%) | 0.00% | PASS |");
    expect(result.output).toContain("| pipeline | fm-2023/memory.parse.retainedAdditionalBytes | bytes | 50.00 | 50.00 |");
    expect(result.output).toContain("| replay | replay/sample (CPU) | ns |");
    expect(result.output).not.toContain("[!WARNING]");
  });
  test("an omitted pipeline group is named in a warning", async () => {
    const result = await compare([report(), report()], [expectBoth]);
    expect(result.output).toContain("[!WARNING]");
    expect(result.output).toContain("Missing metric group: **pipeline**");
    expect(result.output).not.toContain("Missing metric group: **replay**");
  });
  test("a report file that was never written is named and its group is missing", async () => {
    const result = await compare([report(), report(), pipeline(parseMetric), null], [expectBoth]);
    expect(result.code).toBe(0);
    expect(result.output).toContain("Report not produced: `3.json`");
    expect(result.output).toContain("Missing metric group: **pipeline**");
    expect(result.output).toContain("| pipeline | fm-2023/parse.nsPerFrame | ns/frame | 200.00 | — | not collected | — | MISSING |");
  });
  test("a metric without a base value is new and does not fail the run", async () => {
    const result = await compare([pipeline(memoryMetric), pipeline(memoryMetric, parseMetric)], ["--fail-on-regression"]);
    expect(result.code).toBe(0);
    expect(result.output).toContain("| pipeline | fm-2023/parse.nsPerFrame | ns/frame | — | 200.00 | new metric | — | NEW |");
    expect(result.output).not.toContain("[!WARNING]");
  });
  test("a metric whose base collection failed is not called new", async () => {
    const noBase = "| pipeline | fm-2023/parse.nsPerFrame | ns/frame | — | 200.00 | base not collected | — | NO BASE |";
    const crashed = await compare([null, pipeline(parseMetric)]);
    expect(crashed.output).toContain(noBase);
    expect(crashed.output).toContain("Report not produced: `0.json`");
    const failed = await compare([pipeline({ ...parseMetric, samples: [], error: "Missing fixture" }), pipeline(parseMetric)]);
    expect(failed.output).toContain(noBase);
    expect(failed.output).toContain("pipeline (base) did not collect: Missing fixture");
  });
  test("a metric that failed to collect keeps its row and reports the reason", async () => {
    const failed = { ...parseMetric, samples: [], error: "Missing fixture: fm.bin.gz\nstack" };
    const result = await compare([pipeline(memoryMetric, parseMetric), pipeline(memoryMetric, failed)], ["--expect-suites=pipeline"]);
    expect(result.output).toContain("| not collected | — | MISSING |");
    expect(result.output).toContain("pipeline (current) did not collect: Missing fixture: fm.bin.gz — `fm-2023/parse.nsPerFrame`");
    expect(result.output).not.toContain("Missing metric group");
  });
  test("a metric dropped from the current report is missing, not hidden", async () => {
    const result = await compare([pipeline(memoryMetric, parseMetric), pipeline(memoryMetric)]);
    expect(result.output).toContain("pipeline (current) did not collect: absent from the report — `fm-2023/parse.nsPerFrame`");
  });
  test("a round that failed on one side is left out of the comparison", async () => {
    const result = await compare([pipeline(parseMetric), null, pipeline(parseMetric), pipeline(parseMetric)], ["--expect-suites=pipeline"]);
    expect(result.output).toContain("| 0.00% (0.00%, 0.00%) | 0.00% | PASS |");
    expect(result.output).toContain("Report not produced: `1.json`");
  });
});
