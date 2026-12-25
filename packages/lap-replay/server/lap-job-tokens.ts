import type { LapSetAlignmentIndex } from "@raceiq/analysis-core/racing/laps/alignment/build";
import type { LapReplaySource } from "@raceiq/backend-core/db/telemetry-replay-storage";
import type { MarkerReferenceLap } from "@raceiq/backend-core/live-strategy/input-markers";
import type { MarkerLapJob } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import type { RacingLineBuildJob } from "@raceiq/backend-core/racing-line/worker";
import type { SessionCaptureSource } from "@raceiq/backend-core/session-capture/source-loader";
import type { SuspensionStops } from "@raceiq/lap-replay-contracts";
import type { LapMeta, ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { defineWorkerJob } from "@raceiq/worker-pool/job";

export type AlignedLapSetInput = {
  ids: number[];
  step: 1 | 0.1;
  start?: number;
  end?: number;
  processing: [number, ProcessingMetadata][];
  alignmentIndex?: LapSetAlignmentIndex;
  trackLengthMeters?: number | null;
};

export type AlignedLapSetResult =
  | { ok: true; body: Uint8Array<ArrayBuffer>; alignmentIndex?: LapSetAlignmentIndex }
  | { ok: false; status: 400 | 404; error: string };

export interface ReplayCapture { path: string; artifact?: SessionCaptureSource["artifact"] }
export type ReplayFailure = { status: 200 | 400 | 404 | 409 | 422; json: object };

export interface SemanticReplayInput {
  lapId: number;
  meta: LapMeta;
  source: LapReplaySource;
  capture: ReplayCapture | undefined;
  semanticIds: string[];
  motionOnly: boolean;
  compact: boolean;
  unit: "metric" | "imperial";
  suspensionStops: SuspensionStops | null;
  /** Answers decided on the main thread that apply once the lap is known to parse; a lap that cannot parse is reported first. */
  beforeCapture?: ReplayFailure;
  afterCapture?: ReplayFailure;
}

export type SemanticReplayResult = { ok: true; contentType: string; body: Uint8Array<ArrayBuffer> } | ({ ok: false } & ReplayFailure);

export const alignedLapSetToken = defineWorkerJob<AlignedLapSetInput, AlignedLapSetResult>("aligned-lap-set", "lap-replay");
export const semanticReplayToken = defineWorkerJob<SemanticReplayInput, SemanticReplayResult>("semantic-replay", "lap-replay");
export const markerLapToken = defineWorkerJob<MarkerLapJob, MarkerReferenceLap | null>("marker-lap", "lap-replay");
export const racingLineToken = defineWorkerJob<RacingLineBuildJob, PersonalRacingLine>("racing-line", "racing-line");
