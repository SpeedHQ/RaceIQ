import type { ScreenPenalty } from "../../telemetry/live/screen-standings";

/** A distance is reported without its amount, because its meaning is not known. */
export type EngineerPenalty = Exclude<ScreenPenalty, { kind: "distance" }> | { kind: "distance" };

export const ENGINEER_QUESTION_MAX_CHARS = 300;
export const ENGINEER_ANSWER_MAX_SENTENCES = 3;
export const ENGINEER_ANSWER_MAX_CHARS = 400;
export const ENGINEER_ANSWER_TIMEOUT_MS = 15_000;
export const ENGINEER_RETRY_CUTOFF_MS = 5_000;
export const ENGINEER_QUERY_TIMEOUT_MS = 2_000;
export const ENGINEER_LAP_QUERY_TIMEOUT_MS = 3_000;
export const ENGINEER_SENTENCE_TTL_MS = 20_000;
export const ENGINEER_SLOW_ANSWER_MS = 6_000;
export const ENGINEER_SLOW_ANSWER_SAMPLES = 3;

export interface EngineerAskAccepted {
  questionId: string;
}

export type EngineerAskError =
  | "no-live-session"
  | "missing-provider"
  | "provider-failed"
  | "timeout"
  | "cancelled"
  | "session-changed";

export type EngineerConversationPhase = "idle" | "checking" | "answering" | "failed";

/** Broadcast to every client on change and on connect. The server owns all of it. */
export interface EngineerConversationV1 {
  type: "race-engineer-conversation";
  questionId: string | null;
  phase: EngineerConversationPhase;
  question: string | null;
  answer: string;
  error: EngineerAskError | null;
  modelSlow: boolean;
}

export type EngineerToolResult<T> =
  | { status: "ok"; asOfLap: number | null; limitations: string[]; data: T }
  | { status: "unavailable"; reason: string }
  | { status: "ambiguous"; options: string[] };

type EngineerLapReference = "session-best" | "all-time-best";

export interface EngineerRaceStatus {
  /** The player's own penalty, when the standings board shows one. */
  penalty?: EngineerPenalty | null;
  /** Stops the player has made, when the standings board counts them. */
  pitStops?: number | null;
  /** The fitted tyres, when they were read from the game screen. */
  tyreCompound?: string;
  sessionType: string | null;
  position: number | null;
  classPosition: number | null;
  lap: number | null;
  totalLaps: number | null;
  lapsRemaining: number | null;
  timeRemainingS: number | null;
  flags: string[];
  inPit: boolean | null;
}

export type EngineerCatchState =
  | "estimate"
  | "too-early"
  | "too-close-to-call"
  | "not-closing"
  | "in-pit"
  | "lapped";

export interface EngineerCatchEstimate {
  state: EngineerCatchState;
  /** Positive always means the gap is shrinking. */
  gainSPerLap: number | null;
  laps: number | null;
  atLap: number | null;
  /** Null when the race length is unknown. */
  beforeFinish: boolean | null;
  /** Null without an active plan. */
  stopDueFirst: boolean | null;
}

export interface EngineerGap {
  penalty?: EngineerPenalty | null;
  /** Stops this car has made, when the standings board counts them. */
  pitStops?: number | null;
  /** Only set when the standings board shows that this car is out of the race. */
  didNotFinish?: true;
  gapScope?: "race" | "on-track";
  penaltyEffect?: "player-inside-penalty" | "position-at-risk" | null;
  carId: string | null;
  name: string | null;
  /** Race number on the car. */
  number: string | null;
  position: number | null;
  classPosition: number | null;
  relation: "ahead" | "behind";
  /** Null in practice and qualifying, where bestLapDeltaS applies instead. */
  gapS: number | null;
  /** Time between the cars on track in any session, whole laps not counted; null when RaceIQ does not follow this car itself. */
  onTrackGapS: number | null;
  incidents: number | null;
  trackCuts: number | null;
  /** Target's best lap minus the player's; negative means the target is faster. */
  bestLapDeltaS: number | null;
  /** Which car has the faster best lap; null when one of them is not known. */
  fasterBestLap: "player" | "rival" | null;
  catch: EngineerCatchEstimate | null;
  lastLapS: number | null;
  bestLapS: number | null;
  inPit: boolean | null;
  tyreCompound: string | null;
  tyreAgeLaps: number | null;
  /** Virtual energy left in this car; null when the game does not send it. */
  virtualEnergyPct: number | null;
}

export interface EngineerPace {
  recentLaps: { lap: number; timeS: number; valid: boolean }[];
  /** Valid laps only. */
  bestLapS: number | null;
  /** Also counts laps that were invalid for track limits. */
  fastestLapS: number | null;
  averageLapS: number | null;
  sectors: { sector: number; lastS: number | null; bestS: number | null }[];
}

export interface EngineerSectionTime {
  section: string;
  lapsMeasured: number;
  lastS: number | null;
  averageS: number;
  referenceS: number;
  lossS: number;
  spreadS: number;
  /** Positive means the driver brakes or applies throttle later than the reference. Null without markers for both laps. */
  brakeLaterM: number | null;
  throttleLaterM: number | null;
}

export interface EngineerSectionComparison {
  carId: string;
  name: string | null;
  position: number | null;
  compared: "last" | "best";
  playerLap: number;
  /** Null when the game does not report that car's laps. */
  rivalLap: number | null;
  playerLapS: number;
  rivalLapS: number;
  sections: {
    section: string;
    playerS: number;
    rivalS: number;
    /** Positive when the player is slower. */
    lossS: number;
    playerMinSpeedKmh: number | null;
    rivalMinSpeedKmh: number | null;
  }[];
}

export interface EngineerFuelStrategy {
  fuel: number | null;
  fuelUnit: string | null;
  fuelPerLap: number | null;
  lapsOfFuelLeft: number | null;
  nextStopLap: number | null;
  timeLeftS: number | null;
  /** Laps until the finish, with the current lap; estimated from the time left in a timed race. */
  lapsToFinish: number | null;
  fuelToFinish: number | null;
  /** Fuel left over at the finish; negative when it does not last. */
  spareFuel: number | null;
  enoughFuelToFinish: boolean | null;
}

export interface EngineerLapRecord {
  lapId: number;
  timeS: number;
  valid: boolean;
  classification: string | null;
  date: string;
  thisSession: boolean;
}

/** The driver's full laps with the live car on the live track, over every session. */
export interface EngineerLapRecords {
  bestValid: EngineerLapRecord | null;
  /** Also counts laps that were invalid for track limits. */
  fastest: EngineerLapRecord | null;
  fullLaps: number;
  sessionCount: number;
  /** Newest first. */
  sessions: { date: string; thisSession: boolean; bestValidS: number | null; laps: { lapId: number; timeS: number; valid: boolean }[] }[];
  /** The driver's best laps on this track with other cars, fastest first. */
  otherCars: { car: string; bestValidS: number | null; fastestS: number; date: string }[];
}

export interface EngineerRival {
  number: string | null;
  name: string | null;
  position: number | null;
  /** Null when it is not known which car is in front. */
  relation: "ahead" | "behind" | null;
  /** Time to the player on track, whole laps not counted; in games that report race gaps, the gap in the race. */
  gapS: number | null;
  lastLapS: number | null;
  bestLapS: number | null;
  inPit: boolean | null;
  virtualEnergyPct: number | null;
  incidents: number | null;
  trackCuts: number | null;
}

export interface EngineerRivals {
  /** Other cars, nearest to the player first. */
  cars: EngineerRival[];
}

export type EngineerDynamicsMetric =
  | "gripUse"
  | "slipRatio"
  | "slipAngle"
  | "lateralSlip"
  | "lateralG"
  | "longitudinalG"
  | "suspensionBias";

export interface EngineerDynamicsValue {
  min: number;
  mean: number;
  max: number;
  unit: string;
  source: "direct" | "exact" | "high";
}

export type EngineerCornerPhase = "entry" | "middle" | "exit";

export interface EngineerCornerDynamics {
  section: string;
  phase: EngineerCornerPhase;
  lapsMeasured: number;
  /** Laps in which this imbalance appeared; a pattern needs at least two. */
  lapsWithImbalance: number;
  understeerShare: number | null;
  oversteerShare: number | null;
  severity: number | null;
  /** Mean slip angle of each axle while cornering. A tire that slides more is scrubbed more. */
  frontSlipDeg: number | null;
  rearSlipDeg: number | null;
  lockups: number | null;
  wheelspins: number | null;
  metrics: Record<EngineerDynamicsMetric, EngineerDynamicsValue | null>;
}

export interface EngineerDynamics {
  corners: EngineerCornerDynamics[];
  events: { lap: number; section: string; kind: "spin" | "kerb" | "off-track" }[];
}

export interface EngineerTraceChannel {
  channel: string;
  unit: string | null;
  min: number;
  max: number;
  mean: number;
  /** Evenly spaced; at most ENGINEER_TRACE_MAX_SAMPLES. */
  samples: { distanceM: number | null; timeS: number; value: number }[];
}

export const ENGINEER_TRACE_MAX_SAMPLES = 40;
export const ENGINEER_TRACE_MAX_CHANNELS = 4;

export interface EngineerLapTrace {
  lap: number;
  lapId: number | null;
  complete: boolean;
  /** Fraction of the lap, 0..1, covered by the recording. */
  coverage: number | null;
  channels: EngineerTraceChannel[];
}

export const ENGINEER_DATA_MAX_VALUES = 20;
export const ENGINEER_DATA_MAX_OTHER_NAMES = 40;

export interface EngineerSessionData {
  values: { name: string; unit: string | null; state: string; value: unknown }[];
  otherNames: string[];
}

export const ENGINEER_HISTORY_MAX_ROWS = 30;

export interface EngineerSessionHistory {
  kind: EngineerHistoryKind;
  rows: Record<string, string | number | boolean | null>[];
}

type EngineerHistoryKind = "laps" | "stints" | "positions" | "events";

export interface EngineerToolArgs {
  get_race_status: Record<string, never>;
  /** `next`, `behind`, `leader`, `last-discussed`, a driver name or a position. */
  get_gaps: { target: string };
  get_pace: Record<string, never>;
  get_section_time: { section?: string; reference: EngineerLapReference };
  compare_section: { target: string; section?: string; lap: "last" | "best" };
  get_fuel_strategy: Record<string, never>;
  get_rivals: Record<string, never>;
  get_lap_records: Record<string, never>;
  get_car_dynamics: { section?: string; laps: "current" | "last" | "recent" };
  get_lap_trace: { lap: "current" | number; section?: string; channels: string[] };
  get_session_data: { topics?: string[]; channels?: string[]; search?: string; target?: string };
  get_session_history: { kind: EngineerHistoryKind; target?: string; fromLap?: number; toLap?: number };
}

export interface EngineerToolData {
  get_race_status: EngineerRaceStatus;
  get_gaps: EngineerGap;
  get_pace: EngineerPace;
  get_section_time: EngineerSectionTime[];
  compare_section: EngineerSectionComparison;
  get_fuel_strategy: EngineerFuelStrategy;
  get_rivals: EngineerRivals;
  get_lap_records: EngineerLapRecords;
  get_car_dynamics: EngineerDynamics;
  get_lap_trace: EngineerLapTrace;
  get_session_data: EngineerSessionData;
  get_session_history: EngineerSessionHistory;
}

export type EngineerToolName = keyof EngineerToolArgs;

/** Always in the prompt, so common questions need one model call. */
export interface EngineerBrief {
  sessionKey: string;
  /** Saved lap number minus the lap number the driver sees. */
  lapNumberOffset: number;
  status: EngineerRaceStatus;
  /** The player's own laps. */
  pace: { lastLapS: number; lastLapValid: boolean; bestValidLapS: number | null; fastestLapS: number | null } | null;
  ahead: EngineerGap | null;
  behind: EngineerGap | null;
  sections: string[];
}

export interface EngineerQueryPort {
  brief(): Promise<EngineerBrief | null>;
  query<Name extends EngineerToolName>(
    tool: Name,
    args: EngineerToolArgs[Name],
    context: { lastDiscussedCarId: string | null },
  ): Promise<EngineerToolResult<EngineerToolData[Name]>>;
}
