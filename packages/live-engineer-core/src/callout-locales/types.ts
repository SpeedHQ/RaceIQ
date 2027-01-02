import type { LapRejectReason } from "@raceiq/shared/racing/experiments/run";
import type { SpotterStateV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";
import type { EngineerAskError } from "@raceiq/shared/racing/live/engineer-questions";
import type { WheelPosition } from "../race-events/types";

type RiskyLevel = "medium" | "high";

export type Variants = readonly string[];
export type TrackSide = "left" | "centre" | "right";
type SideLines = Readonly<Record<TrackSide, string>>;
export type CalloutScope = "class" | "overall";
export type PreviewLineId = "tires-cold" | "tires-optimal" | "pit-this-lap" | "pit-pit-pit";

/** Whose penalty the in-game standings show. */
export type StandingsPenaltyRole = "player" | "ahead" | "behind";

export const FIXED_EVENT_KEYS = [
  "pre-lights", "green-flag", "lap-completed", "lap-invalidated", "track-cut", "opponent-lap-completed", "multiclass-traffic", "heavy-traffic-ahead", "penalty-issued",
  "strategy-pending", "flag-change", "pit-this-lap", "pit-pit-pit", "tyres-cold", "tyres-hot", "tyres-cooking", "water-temperature-hot",
  "water-temperature-clear", "rain-changed", "session-ended", "race-finished-p1", "race-finished-p2", "race-finished-p3", "driver-changed",
  "push-now", "drs-open", "drs-closed",
] as const;
export type FixedEventKey = (typeof FIXED_EVENT_KEYS)[number];

export const PLAN_EVENT_KEYS = ["replacement-plan-created", "plan-switched", "auto-plan-ready"] as const;
export type PlanEventKey = (typeof PLAN_EVENT_KEYS)[number];

export const GAP_EVENT_KEYS = [
  "gap-ahead-closing", "gap-ahead-growing", "gap-behind-closing", "gap-behind-growing",
  "gap-behind-still-closing", "gap-behind-still-closing-explicit", "gap-ahead-still-closing", "gap-ahead-still-closing-explicit",
  "gap-behind-still-growing", "gap-behind-still-growing-explicit", "gap-ahead-still-growing", "gap-ahead-still-growing-explicit",
  "gap-ahead-reversed-growing", "gap-ahead-reversed-growing-explicit", "gap-ahead-reversed-closing", "gap-ahead-reversed-closing-explicit",
  "gap-behind-reversed-growing", "gap-behind-reversed-growing-explicit", "gap-behind-reversed-closing", "gap-behind-reversed-closing-explicit",
] as const;
export type GapEventKey = (typeof GAP_EVENT_KEYS)[number];

export const FLAG_KEYS = ["black", "blue", "green", "yellow", "red", "white", "checkered", "penalty", "black_white", "red_yellow_stripes", "mechanical", "slow_down", "debris", "none"] as const;
export type FlagKey = (typeof FLAG_KEYS)[number];

export const DAMAGE_PARTS = [
  "left side of the front wing", "right side of the front wing", "rear wing", "floor", "diffuser", "sidepod", "engine", "gearbox",
  "front-left tyre", "front-left brake", "front-right tyre", "front-right brake", "rear-left tyre", "rear-left brake", "rear-right tyre", "rear-right brake",
  "front-left suspension", "front-right suspension", "rear-left suspension", "rear-right suspension", "aero",
] as const;
export type DamagePart = (typeof DAMAGE_PARTS)[number];

const BODYWORK_COMPONENTS = ["front-bodywork", "rear-bodywork", "left-bodywork", "right-bodywork", "bodywork"] as const;
export type BodyworkComponent = (typeof BODYWORK_COMPONENTS)[number];

export const DAMAGE_LINE_COMPONENTS = [
  "drs-fault", "ers-fault", "engine-blown", "engine-seized", "front-bodywork", "rear-bodywork", "left-bodywork", "right-bodywork", "bodywork",
  "coolant-warning", "fuel-pressure-warning", "oil-pressure-warning", "engine-stalled", "oil-temperature-warning", "required-repairs", "optional-repairs",
  "front-left-tyre-flat", "front-left-wheel-detached", "front-right-tyre-flat", "front-right-wheel-detached",
  "rear-left-tyre-flat", "rear-left-wheel-detached", "rear-right-tyre-flat", "rear-right-wheel-detached",
] as const;
export type DamageLineComponent = (typeof DAMAGE_LINE_COMPONENTS)[number];

type NamedGapLine = "closingAhead" | "growingAhead" | "closingBehind" | "growingBehind" | "gaining" | "losing" | "nowAhead" | "nowBehind";

export interface GapLine {
  withGap(gap: string): string;
  generic: readonly [string, string];
}
interface WornTireLines {
  one(wheel: string): Variants;
  many: Variants;
}
interface FuelLines {
  generic: readonly [string, string, string];
  withLaps(laps: string): readonly [string, string];
}

export interface ExperimentLines {
  version(label: string): string;
  cleanLaps(count: number): string;
  rejected: Readonly<Record<LapRejectReason, string>>;
  targetReached(count: number): string;
  setupFound: string;
  lapCounted(count: number, target: number): string;
}

export interface CalloutLocale {
  experiment: ExperimentLines;
  integerWords(value: number): string;
  digitWords: readonly string[];
  scopeTitle: Readonly<Record<CalloutScope, string>>;
  delta: {
    underTenth: string;
    oneTenth: string;
    half: string;
    tenths(count: number): string;
    oneSecond: string;
    seconds(whole: number, fraction: number): string;
    fallback(seconds: string): string;
  };
  laps: { lessThanOne: string; about(count: number): string };
  lapTime: { spoken(minutes: number, seconds: number, tenth: number): string; variants(spoken: string): Variants };
  gapTime(minutes: number, seconds: number): string;
  pace: {
    fastest: Readonly<Record<CalloutScope, Variants>>;
    setting: Variants;
    within(delta: string, scope: CalloutScope): Variants;
    off(delta: string, scope: CalloutScope): Variants;
    outlier(delta: string, scope: CalloutScope): Variants;
  };
  opponentLap: { same: Variants; opponentFaster(spoken: string): Variants; youFaster(spoken: string): Variants };
  previewLines: Readonly<Record<PreviewLineId, string>>;
  radioCheck: string;
  greeting: Variants;
  engineerQuestion: { checking: Variants; failures: Readonly<Record<EngineerAskError, string>> };
  spotter: Readonly<Record<SpotterStateV1, string>>;
  compose: { joiners: readonly string[]; lowercaseStart: RegExp | null };
  position(value: number): string;
  encouragement: { personalBest: Variants; fasterPrefix: Variants; fasterSuffix: Variants };
  fixed: Readonly<Record<FixedEventKey, Variants>>;
  positionChange: {
    unknown: Variants;
    current(position: string): Variants;
    gainedOne(position: string): Variants;
    gainedMany(position: string, count: string): Variants;
    lost(position: string, places: number, count: string): Variants;
  };
  finalLap(counted?: { lap: string; total: string }): Variants;
  raceTime(minutes: number): Variants;
  fuel: {
    low: FuelLines;
    critical: FuelLines;
    save: Variants;
    box(shortfall: string | undefined): Variants;
    toFinish(spare?: string): Variants;
  };
  tires: { wheels: Readonly<Record<WheelPosition, string>>; cliff: WornTireLines; dead: WornTireLines };
  plan: {
    leads: Readonly<Record<PlanEventKey, readonly [string, string, string]>>;
    summary(stops: number, nextStopLap?: number): string;
  };
  raceFinished: { generic: Variants; withPosition(position: string): Variants };
  gapRate: { gaining(rate: string, gap?: string): string; losing(rate: string, gap?: string): string };
  gapRepeat(gap: string): string;
  /** Templates with {name}, {gap}, {rate} or {number}, for a car whose driver or number the board shows. */
  gapNamed: Readonly<Record<NamedGapLine | "carNumbered", string>>;
  gaps: Readonly<Record<GapEventKey, GapLine>>;
  battleAhead(threeCars: boolean, gap?: string): Variants;
  nextCarGap(gap: string): string;
  lapPaceNeighbour(side: "ahead" | "behind", faster: boolean, delta: string, estimated: boolean): Variants;
  paceUpdate(faster: boolean, delta: string): Variants;
  multiclassBehind: Variants;
  multiclassFasterBehind: Variants;
  incidentLimit(remaining: string, one: boolean): Variants;
  /** `amount` is a duration that stands on its own, such as "five seconds". */
  standingsPenalty: Record<StandingsPenaltyRole, { time(amount: string): Variants; driveThrough: Variants; generic: Variants }>;
  paceLineup: { single(row: string): Variants; left(row: string): Variants; right(row: string): Variants };
  gapRisk: Readonly<Record<RiskyLevel, string>>;
  riskyDriver: { unnamed: Readonly<Record<RiskyLevel, Readonly<Record<"ahead" | "behind", string>>>>; named(name: string, ahead: boolean, level: RiskyLevel): Variants; numbered(number: string, ahead: boolean, level: RiskyLevel): Variants };
  hazards: {
    caution: SideLines & { ahead: string };
    metres: Readonly<Record<50 | 100 | 200 | 300 | 400 | 500, string>>;
    blocked: string;
    gap: SideLines;
    manyGap: SideLines;
  };
  incident: {
    crash: string;
    pileup: string;
    trackBlocked: string;
    offTrack: string;
    gap: SideLines;
  };
  flags: Readonly<Record<FlagKey, Variants>>;
  flagSectorLine(line: string, sectors: readonly string[]): string;
  flagSectorClearLine(cleared: readonly string[], remaining: readonly string[]): string;
  flagFollowUp(line: string): string;
  damage: {
    bodyworkParts: Readonly<Record<BodyworkComponent, string>>;
    grouped: Readonly<Record<1 | 2 | 3, (parts: readonly string[]) => string>>;
    /** Without advice to stop: only suspension damage and flat or lost wheels need the pits. */
    groupedCritical(parts: readonly string[]): string;
    critical(part: string): Variants;
    /** Heavy damage that needs a stop, so no line may call the part gone or destroyed. */
    heavyStop(part: string): Variants;
    allOver: Readonly<Record<1 | 2 | 3, string>>;
    parts: Readonly<Record<DamagePart, string>>;
    stage: Readonly<Record<1 | 2 | 3, (part: string) => Variants>>;
    lines: Readonly<Record<DamageLineComponent, Variants>>;
  };
}
