import { arch, cpus, platform, release } from "node:os";

export type BenchmarkUnit = "ns" | "ns/frame" | "ns/packet" | "bytes";

/** One comparable metric. `samples` holds one array per process, and is empty when collection failed. */
export type BenchmarkMetric = {
  name: string;
  unit: BenchmarkUnit;
  samples: number[][];
  error?: string;
};

export type BenchmarkContext = {
  runtime: string;
  cpu: { name: string; logicalCount: number };
  os: { platform: string; release: string; arch: string };
};

/** The part of every CI benchmark report that bench-compare.ts reads. */
export type BenchmarkMetricReport = {
  schemaVersion: 3;
  suite: string;
  config: Record<string, string | number>;
  context: BenchmarkContext;
  metrics: BenchmarkMetric[];
};

export function benchmarkContext(): BenchmarkContext {
  const processors = cpus();
  return {
    runtime: `Bun ${Bun.version}`,
    cpu: { name: processors[0]?.model ?? "unknown", logicalCount: processors.length },
    os: { platform: platform(), release: release(), arch: arch() },
  };
}
