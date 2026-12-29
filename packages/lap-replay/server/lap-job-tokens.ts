import type { LapSetAlignmentIndex } from "@raceiq/analysis-core/racing/laps/alignment/build";
import type { LapReplaySource } from "@raceiq/backend-core/db/telemetry-replay-storage";
import type { MarkerReferenceLap } from "@raceiq/backend-core/live-strategy/input-markers";
import type { MarkerLapJob } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import type { RacingLineBuildJob } from "@raceiq/backend-core/racing-line/worker";
import type { SessionCaptureSource } from "@raceiq/backend-core/session-capture/source-loader";
import type { ReplayPartsResponse, SuspensionStops } from "@raceiq/lap-replay-contracts";
import type { LapMeta, ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import type { SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { defineWorkerJob } from "@raceiq/worker-pool/job";
import type { ReplayClock } from "../shared/prepare-samples";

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
  /** Parked height stored with the session; a lap without one is searched for its own parked frames. */
  suspensionIdle: SuspensionIdle | null;
  /** Answers decided on the main thread that apply once the lap is known to parse; a lap that cannot parse is reported first. */
  beforeCapture?: ReplayFailure;
  afterCapture?: ReplayFailure;
}

export type SemanticReplayResult = { ok: true; contentType: string; body: Uint8Array<ArrayBuffer> } | ({ ok: false } & ReplayFailure);

export interface ReplayPartsInput {
  lapId: number;
  meta: LapMeta;
  source: LapReplaySource;
  capture: ReplayCapture | undefined;
  semanticIds: string[];
  /** Reading the lap in slices failed before. */
  wholeLap: boolean;
}

/** Where a part starts: a moment inside `slice` that needs nothing before the moment in front of it. */
export interface ReplayPartCut {
  slice: number;
  /** Whole-lap number of the first frame of the moment. */
  firstFrame: number;
  /** Whole-lap number of the frame after the moment. */
  momentEnd: number;
  time: number;
}

/** How a lap is read in parts. Worked out once per recording, then sent along with every part. */
export interface ReplayPartsLayout extends Omit<ReplayPartsResponse, "revision"> {
  /** Null when the only part is the whole lap. */
  sliced: { fileIdentity: string; clock: ReplayClock; distanceOrigin: number; cuts: ReplayPartCut[] } | null;
}

export type ReplayPartsResult = { ok: true; layout: ReplayPartsLayout } | ({ ok: false } & ReplayFailure);

export interface ReplayPartInput extends ReplayPartsInput {
  layout: ReplayPartsLayout;
  part: number;
}

export type ReplayPartResult =
  | { ok: true; body: Uint8Array<ArrayBuffer> }
  | ({ ok: false } & ReplayFailure)
  /** `inseparable`: the lap has to be read whole. `replaced`: the recording is no longer the one of the layout. */
  | { ok: false; layoutProblem: "inseparable" | "replaced" };

export type ReplaySummaryInput = Pick<SemanticReplayInput, "lapId" | "meta" | "unit" | "suspensionStops" | "suspensionIdle">;
export type ReplaySummaryResult = { ok: true; body: Uint8Array<ArrayBuffer> } | ({ ok: false } & ReplayFailure);

export const replayPartsToken = defineWorkerJob<ReplayPartsInput, ReplayPartsResult>("replay-parts", "replay-part");
export const replayPartToken = defineWorkerJob<ReplayPartInput, ReplayPartResult>("replay-part", "replay-part");
export const replaySummaryToken = defineWorkerJob<ReplaySummaryInput, ReplaySummaryResult>("replay-summary", "replay-summary");
export const alignedLapSetToken = defineWorkerJob<AlignedLapSetInput, AlignedLapSetResult>("aligned-lap-set", "lap-replay");
export const semanticReplayToken = defineWorkerJob<SemanticReplayInput, SemanticReplayResult>("semantic-replay", "lap-replay");
export const markerLapToken = defineWorkerJob<MarkerLapJob, MarkerReferenceLap | null>("marker-lap", "lap-replay");
export const racingLineToken = defineWorkerJob<RacingLineBuildJob, PersonalRacingLine>("racing-line", "racing-line");
