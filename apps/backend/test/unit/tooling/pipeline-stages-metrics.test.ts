import { describe, expect, test } from "bun:test";
import { pipelineMetrics } from "../../benchmarks/pipeline-stages-metrics";
import type { PipelineGame, StageMemory } from "../../benchmarks/pipeline-stages-memory";

const stageMemory = (retained: number, peak: number): StageMemory => ({
  samples: [{ retainedAdditionalBytes: retained, peakAdditionalBytes: peak }],
  retainedAdditionalBytes: retained,
  peakAdditionalBytes: peak,
});
const game: PipelineGame = {
  gameId: "acc", fixture: "acc.bin.gz", sourceHash: "s", workloadHash: "w", sourceFrames: 10, records: 10, contextRecords: 0, segmentRecords: 0,
  parse: { samplesSeconds: [0.000001, 0.000002], medianSeconds: 0.0000015, nsPerFrame: 150, nsPerPacket: 300, acceptedPackets: 5 },
  pipeline: { samplesSeconds: [0.000004], medianSeconds: 0.000004, nsPerFrame: 400, nsPerPacket: 800, processedPackets: 5 },
  memory: {
    method: "stage-code-memory-v4", metric: "bun-post-gc-live-heap-bytes", pid: 1, hostPid: 1, profileTrials: 3, exclusions: "", limitations: "",
    parse: stageMemory(1, 2), pipeline: stageMemory(3, 4),
  },
};

describe("pipeline stage metrics", () => {
  test("scales each stage by its own frames and packets", () => {
    const metrics = pipelineMetrics({ gameIds: ["acc"], memory: "on", games: [game], errors: [] });
    const values = Object.fromEntries(metrics.map(({ name, unit, samples }) => [name, [unit, samples[0]!.map(Math.round)]]));
    expect(values).toEqual({
      "acc/parse.nsPerFrame": ["ns/frame", [100, 200]],
      "acc/parse.nsPerPacket": ["ns/packet", [200, 400]],
      "acc/memory.parse.retainedAdditionalBytes": ["bytes", [1]],
      "acc/memory.parse.peakAdditionalBytes": ["bytes", [2]],
      "acc/pipeline.nsPerFrame": ["ns/frame", [400]],
      "acc/pipeline.nsPerPacket": ["ns/packet", [800]],
      "acc/memory.pipeline.retainedAdditionalBytes": ["bytes", [3]],
      "acc/memory.pipeline.peakAdditionalBytes": ["bytes", [4]],
    });
  });
  test("lists every metric of a failed game with its error", () => {
    const metrics = pipelineMetrics({ gameIds: ["lmu"], memory: "on", games: [], errors: [{ gameId: "lmu", error: "Missing fixture" }] });
    expect(metrics).toHaveLength(8);
    expect(metrics.every(({ samples, error }) => samples.length === 0 && error === "Missing fixture")).toBe(true);
  });
  test("a failed memory profile leaves the timings collected", () => {
    const metrics = pipelineMetrics({ gameIds: ["acc"], memory: "on", games: [{ ...game, memory: { error: "killed" } }], errors: [{ gameId: "acc", error: "killed" }] });
    expect(metrics.filter(({ error }) => error === "killed").map(({ unit }) => unit)).toEqual(["bytes", "bytes", "bytes", "bytes"]);
  });
  test("throughput-only runs do not expect memory metrics", () => {
    const metrics = pipelineMetrics({ gameIds: ["acc"], memory: "off", games: [{ ...game, memory: undefined }], errors: [] });
    expect(metrics.map(({ name }) => name)).toEqual(["acc/parse.nsPerFrame", "acc/parse.nsPerPacket", "acc/pipeline.nsPerFrame", "acc/pipeline.nsPerPacket"]);
  });
});
