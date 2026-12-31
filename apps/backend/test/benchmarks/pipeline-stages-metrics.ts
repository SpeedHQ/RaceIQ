import type { BenchmarkMetric } from "./benchmark-metrics";
import type { PipelineGame } from "./pipeline-stages-memory";

const STAGES = ["parse", "pipeline"] as const;
const MEMORY_FIELDS = ["retainedAdditionalBytes", "peakAdditionalBytes"] as const;

type PipelineResults = {
  gameIds: readonly string[];
  memory: "off" | "on";
  games: readonly PipelineGame[];
  errors: readonly { gameId: string; error: string }[];
};

function metric(name: string, unit: BenchmarkMetric["unit"], samples: number[], error: string | undefined): BenchmarkMetric {
  if (samples.length > 0) return { name, unit, samples: [samples] };
  return { name, unit, samples: [], error: error ?? "no samples" };
}

/** Lists the metrics of every selected game under their report field names, including those that were not collected. */
export function pipelineMetrics({ gameIds, memory, games, errors }: PipelineResults): BenchmarkMetric[] {
  return gameIds.flatMap((gameId) => {
    const game = games.find((candidate) => candidate.gameId === gameId);
    const error = errors.find((candidate) => candidate.gameId === gameId)?.error;
    const profile = game?.memory && "method" in game.memory ? game.memory : undefined;
    return STAGES.flatMap((stage) => {
      const result = game?.[stage];
      const nanoseconds = (result?.samplesSeconds ?? []).map((seconds) => seconds * 1e9);
      const frames = game?.sourceFrames ?? 0;
      const packets = result?.acceptedPackets ?? result?.processedPackets ?? 0;
      const timing = [
        metric(`${gameId}/${stage}.nsPerFrame`, "ns/frame", nanoseconds.map((value) => value / frames), error),
        metric(`${gameId}/${stage}.nsPerPacket`, "ns/packet", nanoseconds.map((value) => value / packets), error),
      ];
      if (memory === "off") return timing;
      return [
        ...timing,
        ...MEMORY_FIELDS.map((field) =>
          metric(`${gameId}/memory.${stage}.${field}`, "bytes", profile?.[stage].samples.map((sample) => sample[field]) ?? [], error)),
      ];
    });
  });
}
