import { getLapsByIds, type LapIdentity } from "@raceiq/backend-core/db/lap-read-queries";
import { computeLineSpreadTrace, type LineSpreadTrace } from "@raceiq/backend-core/lap-analysis/consistency";
import type { Corner } from "@raceiq/backend-core/lap-analysis/corners";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { defineWorkerJob } from "@raceiq/worker-pool/job";

const MIN_SPREAD_FRAMES = 30;
const READY: ProcessingMetadata = { state: "ready", stage: null, error: null };

type ReviewLineSpreadTrace = Omit<LineSpreadTrace, "lapLines">;
type ResolveLapCorners = (trackId: string | null | undefined, gameId: string | null | undefined, telemetry: TelemetryPacket[]) => Promise<Corner[]>;

/** The caller has already checked that every lap's recording is processed. */
export interface ReviewLineSpreadInput {
  lapIds: readonly number[];
}

export interface ReviewLineSpreadResult {
  /** The requested laps that still existed when telemetry was loaded. */
  laps: LapIdentity[];
  trace: ReviewLineSpreadTrace;
  /** False when a lap was missing or its telemetry could not be read. */
  allDecoded: boolean;
}

export type ReviewLineSpreadRunner = (input: ReviewLineSpreadInput, signal: AbortSignal) => Promise<ReviewLineSpreadResult>;

export const reviewLineSpreadJob = defineWorkerJob<ReviewLineSpreadInput, ReviewLineSpreadResult>("review-line-spread", "line-spread");

function emptyTrace(lapCount: number): ReviewLineSpreadTrace {
  return { fracs: [], spreadM: [], perCorner: [], lowTrust: false, consistencyScore: 0, overallSpreadM: 0, lapCount };
}

export async function computeReviewLineSpread({ lapIds }: ReviewLineSpreadInput, resolveLapCorners: ResolveLapCorners): Promise<ReviewLineSpreadResult> {
  const loaded = await getLapsByIds([...lapIds], {
    cacheTelemetry: false,
    processingByLapId: new Map(lapIds.map((id) => [id, READY])),
  });
  const laps = loaded.map(({ id, gameId, sessionId }) => ({ id, gameId, sessionId }));
  const allDecoded = loaded.length === lapIds.length && loaded.every((lap) => !lap.parseError);
  const usable = loaded.filter((lap) => lap.telemetry.length >= MIN_SPREAD_FRAMES);
  const first = usable[0];
  if (!first) return { laps, trace: emptyTrace(0), allDecoded };
  const corners = await resolveLapCorners(first.trackId, first.gameId, first.telemetry);
  const trace = computeLineSpreadTrace(usable.map((lap) => lap.telemetry), usable.map((lap) => lap.id), corners);
  if (!trace) return { laps, trace: emptyTrace(usable.length), allDecoded };
  const { lapLines: _lapLines, ...compactTrace } = trace;
  return { laps, trace: compactTrace, allDecoded };
}
