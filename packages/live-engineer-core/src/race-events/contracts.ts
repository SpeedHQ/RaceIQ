import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { RACE_ENGINEER_EVENT_SOURCES, type RaceEngineerEventFamily, type RaceEngineerSourceRef } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { LiveRadarData } from "@raceiq/shared/telemetry/live/radar";
import type { TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import type { ScreenPenalty } from "@raceiq/shared/telemetry/live/screen-standings";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type { RaceEventFrame } from "./frame";

type RaceEventScalarV1 = string | number | boolean | null;
export type RaceEventValueV1 = RaceEventScalarV1 | readonly RaceEventScalarV1[];
export interface RaceEventDraftV1 { eventKey: string; subjectId?: string; payload: Readonly<Record<string, RaceEventValueV1>>; evidenceSemanticIds: readonly TelemetryVariableId[]; }
export interface RaceEventV1 extends RaceEventDraftV1 { eventId: string; family: RaceEngineerEventFamily; sessionId: string; timelineEpoch: number; sourceSequence: number; sessionTimeMs: number; source: RaceEngineerSourceRef; }
/** What the in-game standings board shows for the player or the car directly ahead or behind in the race. */
export interface ScreenPenaltyReading {
  role: "player" | "ahead" | "behind";
  position: number;
  /** Follows the car through position changes: its number or its driver's name. Null for the player and while unknown. */
  carKey: string | null;
  /** Null when the board shows none. */
  penalty: ScreenPenalty | null;
}
export type WheelTireThresholds = readonly [TireThresholds, TireThresholds, TireThresholds, TireThresholds];
export interface RaceEventContextV1 { tireThresholds?: WheelTireThresholds; /** Race length read from the game screen. Absent while unknown. */ screenTotalLaps?: number; screenPenalties?: readonly ScreenPenaltyReading[]; outsideTrackM?: number; /** Absent when the pit lane of the track is unknown or the car is on the track. */ pitLane?: "near" | "clear"; simulator: GameId; sessionActive: boolean; formation: boolean; caution: boolean; pit: boolean; spectating: boolean; distanceToPitEntryM?: number; gapTrend?: LiveGapTrendData | null; radar?: LiveRadarData | null; spotter?: SpotterObservationV1 | null; }
/** Readings that do not come from the semantic frame. */
export type LiveDetectInputs = Pick<RaceEventContextV1, "distanceToPitEntryM" | "gapTrend" | "radar" | "spotter" | "screenPenalties" | "screenTotalLaps">;
interface RaceEventLifecycleV1 { rearmed: readonly RaceEngineerEventFamily[]; stale: readonly RaceEngineerEventFamily[]; }
export interface RaceEventBatchV1 { streamId: string; sessionId: string; timelineEpoch: number; sourceSequence: number; sessionTimeMs: number; context: RaceEventContextV1; events: readonly RaceEventV1[]; semanticFrame: LiveResolvedSemanticFrame; lifecycle?: RaceEventLifecycleV1; }
export type RaceEventResultV1 = RaceEventDraftV1 | readonly RaceEventDraftV1[] | null;
export interface RaceEventInputV1 { frame: RaceEventFrame; context: RaceEventContextV1; sessionTimeMs: number; }
export type RaceEventDetectFunction<S> = (input: RaceEventInputV1, state: S) => RaceEventResultV1;
export const raceEventSource = (family: RaceEngineerEventFamily): RaceEngineerSourceRef => RACE_ENGINEER_EVENT_SOURCES[family]![0]!;


/** One frame of the cars beside the player as seen by the spotter geometry; the Race Engineer policy decides when that becomes a call. */
type SpotterObservationKind = "sides" | "suppressed" | "none";
export interface SpotterObservationV1 { kind: SpotterObservationKind; left: readonly string[]; right: readonly string[]; reset: boolean; }
