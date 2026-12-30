import type { LapClassification } from "../lap-classification";
import type { RaceResultOutcomeStatus } from "../results/types";

import type { GameId } from "../../games/ids";

import type { TelemetryVersionIdentity } from "../../telemetry/version";

import type { DriverAttributionStint, LapDriverAttribution } from "../../driver-attribution";
export type SessionOwnership = "mine" | "others";

/** The driver's correction to automatic event grouping: begin a new event here, or join the previous one. */
export type SessionEventBoundary = "start" | "join";

type ProcessingStage = "capture" | "opponent-index";

export type OpponentIndexState =
  | "waiting-finalization"
  | "queued"
  | "building"
  | "ready"
  | "failed"
  | "not-required";

export type ProcessingMetadata =
  | { state: "queued" | "processing"; stage: ProcessingStage; error: null }
  | { state: "ready"; stage: null; error: null }
  /** Failed preparation exposes a non-empty, user-safe message. */
  | { state: "failed"; stage: ProcessingStage; error: string };

export interface LapMeta extends Partial<TelemetryVersionIdentity> {
  timingSource?: "native" | "derived-boundary" | null;
  processing: ProcessingMetadata;
  id: number;
  /** Stable original lap GUID; absent/null when legacy source lacks one. */
  lapGuid?: string | null;
  sessionId: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  classification: LapClassification | null;
  invalidReason?: string;
  notes?: string;
  createdAt: string;
  pi?: number;
  gameId?: GameId;
  // Joined from session
  carId: string;
  trackId: string;
  // How session telemetry was obtained, joined from sessions.source. null means
  // captured locally; 'ibt' is an original iRacing IBT import; 'motec' is
  // transcoded telemetry with estimated position; 'cloud-import' is an
  // attributed third-party processed lap capture. Anything reading a POSITION
  // off a lap must degrade for 'motec'; measured channels (speed, brake,
  // throttle, gear, steering) are exact and need no caveat.
  // See MOTEC_IMPORT_LIMITATIONS.
  source?: "motec" | "ibt" | "cloud-import" | null;
  sourceAuthorUserId?: string | null;
  sourceAuthorDisplayName?: string | null;
  recordedAt?: string | null;
  /** Whole-lap attribution; absent on legacy rows, never inferred from ownership. */
  driverAttribution?: LapDriverAttribution;
  /** Portable source/session/clock actor evidence retained for reprocessing; missing coverage stays Unknown. */
  driverAttributionStints?: DriverAttributionStint[];
  ownership?: SessionOwnership;
  // Car setup snapshot (JSON string of F1CarSetup)
  carSetup?: string;
  // Tune assignment
  tuneId?: number;
  tuneName?: string;
  // Ordered sector times from the session's source-defined layout (#134).
  /** Exact source duration in milliseconds, when supplied by the lap source. */
  totalTimeMs?: number | null;
  /** Exact source sector durations in milliseconds, when supplied. */
  sectorTimesMs?: number[] | null;
  sectorTimes?: number[];
  // Explicit experiment link (migration v25). Stamped at insert from the
  // active experiment; null for laps recorded outside an experiment.
  experimentId?: number | null;
  // Explicit tuning-test (setup version) link (migration v29). Null when the lap
  // predates head tracking or was driven with no head set.
  experimentVersionId?: number | null;
  /** Trip out of the pits inside the test that collected this lap, from 1. */
  experimentOuting?: number | null;
  // User flag (migration v30): true = manually excluded from the tuning
  // aggregate. Undefined/false = included.
  experimentExcluded?: boolean;
  // Source of the experimentExcluded decision (migration v34): 'auto' = the
  // fastest-5 curation pass (packages/experiments/auto-exclude.ts) owns this lap's
  // state and may revise it on a later lap save; 'manual' = user/AI decided,
  // pinned against the auto pass. Undefined/null = not yet reconciled.
  experimentExcludedSource?: "auto" | "manual" | null;
  // Persisted per-lap metrics (migration v32), derived once from telemetry and
  // cached on the lap row. Null/undefined = not yet computed or no usable
  // telemetry channel.
  fuelPerLap?: number | null;
  tyreWear?: number | null;
  // Game-reported tyre compound name (`laps.tyre_compound`); null when unknown.
  tyreCompound?: string | null;
  // Number of raw telemetry frames stored for this lap (`laps.raw_frame_count`).
  // One integer on the row, so a caller can budget decode cost WITHOUT decoding
  // anything — see FRAME_BUDGET_PER_ARM in packages/experiments/comparison/stream.ts. Only
  // populated by queries that ask for it; undefined means "not selected", not
  // "no frames".
  rawFrameCount?: number | null;
  /** Whether raw telemetry remains available for this lap. */
  telemetryAvailable?: boolean;
  /** Whether independently replayable raw lap capture has been published. */
  standaloneCaptureReady?: boolean;
  /** User flag protecting the parent capture from space cleanup. */
  isFavorite?: boolean;
  /** The AC EVO free-roam route this lap was driven as a run on; absent for circuit laps and unmatched free-roam laps. */
  freeRoamRun?: FreeRoamRunMeta;
}

/** A recorded AC EVO free-roam run: a solo Time Attack or a sprint race against AI along one route. */
export interface FreeRoamRunMeta {
  kind: "time-attack" | "sprint-race";
  /** Free-roam map key, e.g. `eifel`. */
  map: string;
  routeId: string;
  /** Run timer (replay clock) in ms at each checkpoint in driving order; null where the car never reached it. */
  checkpointsMs: (number | null)[];
  routeName: string;
}

export interface SessionMeta extends Partial<TelemetryVersionIdentity> {
  processing: ProcessingMetadata;
  id: number;
  carId: string;
  trackId: string;
  createdAt: string;
  lapCount?: number;
  bestLapTime?: number;
  sessionType?: string;
  resultClassification?: string | null;
  finishingPosition?: number | null;
  resultOutcomeStatus?: RaceResultOutcomeStatus | null;
  qualifyingPosition?: number | null;
  isPodium?: boolean | null;
  isFastestLap?: boolean | null;
  pitCount?: number | null;
  pitDurationSeconds?: number | null;
  notes?: string;
  /**
   * How the session's telemetry was obtained. `undefined` = recorded live from
   * the game; `"motec"` = imported MoTeC export (dead-reckoned line);
   * `"ibt"` = original iRacing IBT import. Position availability depends on the
   * channels actually recorded, not whether an import produced a BIN capture.
   */
  source?: string;
  /** Recorded elapsed span in seconds; null/undefined when capture timing is unavailable. */
  elapsedSeconds?: number | null;
  ownership?: SessionOwnership;
  /** Portable source/session/clock actor evidence retained for attribution and reprocessing. */
  driverAttributionStints?: DriverAttributionStint[];
  /** Whether raw telemetry remains available for this session. */
  telemetryAvailable?: boolean;
  /** User flag protecting this session's capture from space cleanup. */
  isFavorite?: boolean;
  /** Current lossless lap-split job snapshot; absent for sessions not queued. */
  captureSplit?: SessionCaptureSplitStatus;
  /** An AC EVO free-roam visit: its laps are independent route runs, not laps of one session. */
  freeRoam?: boolean;
  /** The game's own ID for the race weekend or server event; null when the game reports none. */
  sourceEventId?: string | null;
  eventBoundary?: SessionEventBoundary | null;
  gameId?: GameId;
}
export type SessionCaptureSplitPhase =
  | "queued"
  | "splitting"
  | "verifying"
  | "publishing"
  | "ready"
  | "failed";

export type SessionCaptureSplitErrorCode =
  | "source-io"
  | "malformed-capture"
  | "bootstrap-failed"
  | "verification-mismatch"
  | "worker-failed"
  | "stale-publication"
  | "publication-failed";

export interface SessionCaptureSplitStatus {
  sessionId: number;
  jobId: string;
  attemptId: number;
  sequence: number;
  phase: SessionCaptureSplitPhase;
  processedSourceFrames?: number;
  totalSourceFrames?: number;
  completedLapArtifacts: number;
  totalLapArtifacts: number;
  errorCode?: SessionCaptureSplitErrorCode;
}


export interface RacingIdentityFields {
  carId?: string | null;
  trackId?: string | null;
}

export function carIdentityKey(identity: RacingIdentityFields): string | null {
  return identity.carId ?? null;
}

export function trackIdentityKey(identity: RacingIdentityFields): string | null {
  return identity.trackId ?? null;
}

/** Recap fields derived from the session capture rather than its lap rows. */
export type SessionRecapEvidence = Required<Pick<SessionRecap, "weather" | "sectorStarts">>;

export interface SessionRecap {
  sessionId: number;
  gameId: GameId;
  carName: string;
  trackName: string;
  carId: string;
  trackId: string;
  createdAt: string;
  /** Session conditions: most common sky category and mean rain. */
  weather?: { kind: number | null; rainPercent: number | null } | null;
  /** Weather and sector starts are not stored yet; `/recap/evidence` can still read them from the capture. */
  evidencePending?: boolean;

  /** Laps with isValid && lapTime > 0. */
  lapsValid: number;
  /** Every lap row, including invalid ones. Display only ("valid/total"). */
  lapsTotal: number;
  /** Fastest valid lap, seconds. Null when no valid laps. */
  bestLapSec: number | null;
  /** Lap id of the fastest valid lap, for deep-linking. Null when no valid laps. */
  bestLapId: number | null;
  /** Sum of lapTime over VALID laps only — invalid laps are often detector artifacts. */
  timeOnTrackSec: number;
  /** trackLength * lapsValid, metres. Null when the track has no outline. */
  distanceM: number | null;

  /** Pace trend, in lap order. */
  sparkline: { lapId: number; lapNumber: number; lapTimeSec: number; isValid: boolean }[];

  /** Best sectors across valid laps, possibly from different laps. */
  theoretical: {
    bestSectorTimes: number[];
    sumSec: number;
    /** bestLapSec - sumSec, clamped >= 0. The time left on the table. */
    deltaToBestSec: number;
  } | null;

  /** Source-defined sector start fractions for this session's layout. */
  sectorStarts: number[] | null;

  /** First valid lap minus best lap, clamped >= 0. Null when fewer than 2 valid laps. */
  improvementSec: number | null;
  /** Population stddev of valid lap times, rated relative to best lap. Null when fewer than 3 valid laps. */
  consistency: {
    stdDevSec: number;
    rating: 1 | 2 | 3 | 4 | 5;
  } | null;
  /** Compared against other sessions with the same track + car + game. Null when bestLapSec is null. */
  personalBest: {
    isNew: boolean;
    /** Null when this is the first ever session on this track + car. */
    previousBestSec: number | null;
  } | null;

  /**
   * Per-sector breakdown of the session, for the sector-coloured track map.
   * Null when no valid lap has a complete set of sectors (same condition as `theoretical`).
   */
  sectors:
    | {
        /** One-based sector index in the source-defined layout. */
        index: number;
        /** This sector's time on the session's BEST lap. */
        bestLapSec: number;
        /** Fastest time in this sector across all valid laps this session (feeds `theoretical`). */
        sessionBestSec: number;
        /** Fastest ever in this sector for this track+car+game, EXCLUDING this session. Null if none. */
        allTimeBestSec: number | null;
        /**
         * record       = sessionBestSec beat allTimeBestSec (or there is no all-time yet) — a new record
         * session-best = the best lap's sector equals this session's best in that sector
         * lost         = the best lap lost time in this sector vs this session's own best
         */
        status: "record" | "session-best" | "lost";
      }[]
    | null;
}
