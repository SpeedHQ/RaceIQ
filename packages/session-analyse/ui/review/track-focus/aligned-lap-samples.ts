import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { semanticTuneSamplesFromAlignedTrace, type SemanticTuneSample } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import type { GameId } from "@raceiq/shared/games/ids";

export function alignedLapSamples(alignedSet: AlignedLapSet | undefined, lapId: number | null, gameId: GameId, trackId: string | undefined): SemanticTuneSample[] | null {
  const lap = alignedSet?.laps.find((candidate) => candidate.lapId === lapId);
  return lap ? semanticTuneSamplesFromAlignedTrace(lap, gameId, trackId, alignedSet?.nominalSpanMeters ?? 0) : null;
}
