import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryAvailableId, TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { RaceEngineerEventFamily } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { RaceEngineerTriggerContextV1, RaceEngineerTriggerDraftV1, RaceEngineerTriggerValueV1 } from "../race-engineer-triggers/contracts";
import type { SOURCE_IDS } from "./sources";

export type CalloutSource = "frame" | "gap-trend" | "radar";

const gapVariants = {
  "gap-ahead-closing": { spoken: true }, "gap-ahead-growing": { spoken: true },
  "gap-behind-closing": { spoken: true }, "gap-behind-growing": { spoken: true },
  "gap-ahead-still-closing": { spoken: true }, "gap-ahead-still-growing": { spoken: true },
  "gap-behind-still-closing": { spoken: true }, "gap-behind-still-growing": { spoken: true },
  "gap-ahead-reversed-closing": { spoken: true }, "gap-ahead-reversed-growing": { spoken: true },
  "gap-behind-reversed-closing": { spoken: true }, "gap-behind-reversed-growing": { spoken: true },
} as const;

export const CALLOUTS = {
  "position-changed": { description: "Calls your new race position once an overtake or lost place sticks.", family: "Position", source: "frame", variants: { "position-changed": { spoken: true } } },
  "race-start": { description: "Calls the lead-up to the lights and the green flag at the start.", family: "LapCounter", source: "frame", variants: { "pre-lights": { spoken: true }, "green-flag": { spoken: true } } },
  "final-lap": { description: "Tells you when you start the last lap.", family: "LapCounter", source: "frame", variants: { "final-lap": { spoken: true } } },
  "lap-count": { description: "Calls the lap count each time a lap is completed.", family: "LapCounter", source: "frame", variants: { "lap-completed": { spoken: true } } },
  "lap-time": { description: "Reads your lap time as you cross the line.", family: "LapTimes", source: "frame", variants: { "lap-completed": { spoken: true } } },
  "pace-update": { description: "Mid-lap check of your pace against your best lap.", family: "LapTimes", source: "frame", variants: { "pace-update": { spoken: true } } },
  "race-time-remaining": { description: "Calls time left in a timed race at set checkpoints.", family: "RaceTime", source: "frame", variants: { "race-time-remaining": { spoken: true } } },
  "race-finished": { description: "Confirms you have taken the chequered flag.", family: "SessionEndMessages", source: "frame", variants: { "race-finished": { spoken: true } } },
  "session-ended": { description: "Tells you the session has ended.", family: "SessionEndMessages", source: "frame", variants: { "session-ended": { spoken: true } } },
  "fuel-warning": {
    description: "Warns when fuel runs low or critical, then tells you to pit this lap.",
    family: "Fuel", source: "frame",
    variants: { "fuel-low": { spoken: true }, "fuel-critical": { spoken: true }, "pit-this-lap": { spoken: true }, "pit-pit-pit": { spoken: true } },
  },
  "fuel-to-finish": { description: "Says whether you have enough fuel to finish or how much you must save.", family: "Strategy", source: "frame", variants: { "fuel-save-required": { spoken: true }, "fuel-to-finish": { spoken: true } } },
  "push-now": { description: "Tells you to push in the closing laps once fuel is safe to the finish.", family: "PushNow", source: "frame", variants: { "push-now": { spoken: true } } },
  "pit-lane": { description: "Silent marker when you enter or leave the pit lane; never voiced.", family: "PitStops", source: "frame", variants: { "pit-entry": { spoken: false }, "pit-exit": { spoken: false } } },
  "flag-change": { description: "Calls yellow, blue, green and other flag changes.", family: "FlagsMonitor", source: "frame", variants: { "flag-change": { spoken: true } } },
  "penalty-issued": { description: "Tells you when you receive a penalty.", family: "Penalties", source: "frame", variants: { "penalty-issued": { spoken: true } } },
  "rain-changed": { description: "Calls changes in rain.", family: "ConditionsMonitor", source: "frame", variants: { "rain-changed": { spoken: true } } },
  drs: { description: "Tells you when DRS opens or closes.", family: "OvertakingAidsMonitor", source: "frame", variants: { "drs-open": { spoken: true }, "drs-closed": { spoken: true } } },
  "tyre-temperature": {
    description: "Warns when tyres are cold, hot or cooking; the back-to-normal variant is silent.",
    family: "TyreMonitor", source: "frame",
    variants: { "tyres-cold": { spoken: true }, "tyres-hot": { spoken: true }, "tyres-cooking": { spoken: true }, "tyres-normal": { spoken: false } },
  },
  "water-temperature": {
    description: "Warns when engine water temperature is too high and when it recovers.",
    family: "EngineMonitor", source: "frame",
    variants: { "water-temperature-hot": { spoken: true }, "water-temperature-clear": { spoken: true } },
  },
  "damage-reported": { description: "Reports new car damage.", family: "DamageReporting", source: "frame", variants: { "damage-reported": { spoken: true } } },
  "gap-trend": { description: "Tells you if the car ahead or behind is closing or pulling away.", family: "Timings", source: "gap-trend", variants: gapVariants },
  "battle-ahead": { description: "Tells you when the cars ahead of you are fighting each other.", family: "Timings", source: "gap-trend", variants: { "battle-ahead": { spoken: true } } },
  incident: { description: "Calls crashes and pileups elsewhere on track.", family: "Timings", source: "gap-trend", variants: { "incident-crash": { spoken: true }, "incident-pileup": { spoken: true } } },
  hazard: { description: "Warns of slow or stopped cars on the road ahead.", family: "Timings", source: "gap-trend", variants: { "hazard-stopped-ahead": { spoken: true }, "hazard-slow-ahead": { spoken: true } } },
  "opponent-lap-completed": { description: "Silent marker when a rival crosses the line; never voiced.", family: "Opponents", source: "frame", variants: { "opponent-lap-completed": { spoken: false } } },
  "multiclass-traffic": { description: "Warns when a car from a different class closes within 25 m.", family: "MulticlassWarnings", source: "frame", variants: { "multiclass-traffic": { spoken: true } } },
  "driver-changed": { description: "Confirms a driver swap in endurance races.", family: "DriverSwaps", source: "frame", variants: { "driver-changed": { spoken: true } } },
  "proximity-spotter": {
    description: "Spotter: speaks \"car left\", \"car right\", \"three wide\", \"clear\" and \"still there\"; the silent spotter-position variant records each change in the count of cars beside you.",
    family: "Spotter", source: "radar",
    variants: {
      "car-left": { spoken: true }, "car-right": { spoken: true }, "three-wide-left": { spoken: true }, "three-wide-right": { spoken: true },
      "clear-left": { spoken: true }, "clear-right": { spoken: true }, "still-there": { spoken: true },
      "spotter-position": { spoken: false },
    },
  },
} as const satisfies Record<string, { description: string; family: RaceEngineerEventFamily; source: CalloutSource; variants: Record<string, { spoken: boolean }> }>;

export type CalloutEventId = keyof typeof CALLOUTS;
export type Variant<E extends CalloutEventId> = keyof (typeof CALLOUTS)[E]["variants"] & string;

export const CALLOUT_AREAS = {
  session: ["position-changed", "race-start", "final-lap", "lap-count", "lap-time", "pace-update", "race-time-remaining", "race-finished", "session-ended"],
  strategy: ["fuel-warning", "fuel-to-finish", "push-now", "pit-lane"],
  "car-health": ["tyre-temperature", "water-temperature", "damage-reported"],
  "race-control": ["flag-change", "penalty-issued", "drs"],
  conditions: ["rain-changed"],
  opponents: [
    "gap-trend", "battle-ahead", "incident", "hazard", "opponent-lap-completed", "multiclass-traffic", "driver-changed",
    "proximity-spotter",
  ],
} as const satisfies Record<string, readonly CalloutEventId[]>;
export type CalloutArea = keyof typeof CALLOUT_AREAS;
export type FamilyEventOrder = Partial<Record<RaceEngineerEventFamily, readonly CalloutEventId[]>>;
export type AreaCallouts<G extends GameId, A extends CalloutArea> = Pick<GameCallouts<G>, (typeof CALLOUT_AREAS)[A][number]>;

type Scalar = RaceEngineerTriggerValueV1;
type Gap = { competitorIndex: number | null; gapSeconds: number; closingSPerLap: number | null; closingSPerS: number | null };
type Finish = { basis: Scalar; estimatedRaceLapsRemaining: number; fuelLapsRemaining: number; reserveLaps: number };
type FuelRemaining = { remainingLaps: number; remainingVolume?: number; fuelPerLap?: number };
type Tyre = { lap: number; temperature: number; sector?: number };
type Penalty = { previousCode: number; code: number } | { previous: Scalar; count: Scalar };

type DefinePayloads<T extends { [E in CalloutEventId]: { [V in Variant<E>]: RaceEngineerTriggerDraftV1["payload"] } }> = T;

export type EventPayloads = DefinePayloads<{
  "position-changed": { "position-changed": { position: number; previous?: number; scope?: "overall" } };
  "race-start": { "pre-lights": { sessionPhase: "formation" }; "green-flag": { sessionPhase: "green" } };
  "final-lap": { "final-lap": { lap?: number; totalLaps?: number } };
  "lap-count": { "lap-completed": { lap?: number; totalLaps?: number } };
  "lap-time": { "lap-completed": { lap: number; time: number; improvement?: Scalar } };
  "pace-update": { "pace-update": { lap: number; deltaMs: number } };
  "race-time-remaining": { "race-time-remaining": { remainingSeconds: number; milestoneSeconds: number; minutesRemaining: number } };
  "race-finished": { "race-finished": { position?: number } };
  "session-ended": { "session-ended": { sessionPhase: "finished" } };
  "fuel-warning": {
    "fuel-low": FuelRemaining;
    "fuel-critical": FuelRemaining;
    "pit-this-lap": { lap: number; remainingLaps: number };
    "pit-pit-pit": { distanceToPitEntryM: number; remainingLaps: number };
  };
  "fuel-to-finish": { "fuel-save-required": Finish; "fuel-to-finish": Finish };
  "push-now": { "push-now": Finish & { reason: "fuel-backed-finish" } };
  "pit-lane": { "pit-entry": { status: "in-pit" }; "pit-exit": { status: "out-of-pit" } };
  "flag-change": { "flag-change": { previous: string; current: string; reminder?: true } };
  "penalty-issued": { "penalty-issued": Penalty };
  "rain-changed": { "rain-changed": { intensity: Scalar; bucket: string } };
  drs: { "drs-open": { active: boolean }; "drs-closed": { active: boolean } };
  "tyre-temperature": { "tyres-cold": Tyre; "tyres-hot": Tyre; "tyres-cooking": Tyre; "tyres-normal": Tyre };
  "water-temperature": { "water-temperature-hot": { temperature: number }; "water-temperature-clear": { temperature: number } };
  "damage-reported": { "damage-reported": { component: string; level: Scalar; value: Scalar } };
  "gap-trend": { [V in Variant<"gap-trend">]: Gap };
  "battle-ahead": { "battle-ahead": { carCount: number; gapSeconds: number } };
  incident: { "incident-crash": IncidentPayload; "incident-pileup": IncidentPayload };
  hazard: { "hazard-stopped-ahead": HazardPayload; "hazard-slow-ahead": HazardPayload };
  "opponent-lap-completed": { "opponent-lap-completed": { competitorIndex: number; lap: number } };
  "multiclass-traffic": { "multiclass-traffic": { competitorIndex: number } };
  "driver-changed": { "driver-changed": { competitorIndex: number; previousDriverId: Scalar; driverId: Scalar } };
  "proximity-spotter": { [V in Exclude<Variant<"proximity-spotter">, "spotter-position">]: never } & { "spotter-position": { previous: Scalar; current: Scalar } };
}>;
type IncidentPayload = { carCount: number; corner: Scalar; afterCorner: Scalar; ahead: Scalar };
type HazardPayload = { carCount: number; distanceM: number };

export type Payload<E extends CalloutEventId, V extends Variant<E>> = EventPayloads[E][V & keyof EventPayloads[E]];

export type EmitSeverity = RaceEngineerTriggerDraftV1["severity"];

/** Type-only view of RaceEngineerTriggerFrame: same object at runtime. */
export interface HandlerFrame<Req extends TelemetryVariableId, Opt extends TelemetryVariableId> {
  ok<T = unknown>(id: Req | Opt): T | undefined;
  hasFresh(id: Req | Opt): boolean;
  resolved<T = unknown>(id: Req | Opt): ResolvedValue<T> | undefined;
}

/** No `simulator`. `gapTrend` exists only for events whose source is "gap-trend". */
export type HandlerContext<E extends CalloutEventId> =
  Omit<RaceEngineerTriggerContextV1, "simulator" | "gapTrend">
  & ((typeof CALLOUTS)[E]["source"] extends "gap-trend" ? Pick<RaceEngineerTriggerContextV1, "gapTrend"> : unknown);

/** Type-only view of RaceEngineerTriggerInputV1: same object at runtime. */
export interface HandlerInput<E extends CalloutEventId, Req extends TelemetryVariableId, Opt extends TelemetryVariableId> {
  frame: HandlerFrame<Req, Opt>;
  context: HandlerContext<E>;
  sessionTimeMs: number;
}

export type Emit<E extends CalloutEventId, V extends Variant<E>> = <K extends V>(
  variant: K,
  payload: Payload<E, K>,
  severity: EmitSeverity,
  evidenceSemanticIds: readonly TelemetryVariableId[],
  subjectId?: string,
) => void;

export interface Handler<
  E extends CalloutEventId,
  Req extends TelemetryVariableId,
  Ready extends TelemetryVariableId,
  Opt extends TelemetryVariableId,
  V extends Variant<E>,
  S,
> {
  kind: "frame";
  event: E;
  method: string;
  requires: readonly Req[];
  readiness: readonly Ready[];
  optional: readonly Opt[];
  gate?: "any";
  /** Non-frame source this handler reads from its context; the game must provide it. */
  source?: Exclude<CalloutSource, "frame">;
  emits: readonly V[];
  createState(): S;
  run(input: HandlerInput<E, Req, Opt>, state: S, emit: Emit<E, V>): void;
}

export type RadarMode = "native-side" | "positions";

type FrameCompanion<E extends CalloutEventId> = Handler<E, any, any, any, Variant<E>, any>;

export interface RadarHandler<E extends CalloutEventId, V extends Variant<E>, F extends FrameCompanion<E> | undefined = FrameCompanion<E> | undefined> {
  kind: "radar";
  event: E;
  mode: RadarMode;
  emits: readonly V[];
  /** Frame handler the trigger catalog runs for this event alongside the radar's spoken calls. */
  frame?: F;
}

export type AnyHandler = Handler<any, any, any, any, any, any> | RadarHandler<any, any>;
export type HandlerFor<E extends CalloutEventId> =
  | Handler<E, any, any, any, Variant<E>, any>
  | RadarHandler<E, Variant<E>>;

export const frameHandlerOf = (handler: AnyHandler): Handler<any, any, any, any, any, any> | undefined =>
  handler.kind === "frame" ? handler : handler.frame;

export function defineHandler<
  const E extends CalloutEventId,
  const Req extends TelemetryVariableId,
  const Ready extends TelemetryVariableId,
  const Opt extends TelemetryVariableId,
  const V extends Variant<E>,
  S,
>(handler: Omit<Handler<E, Req, Ready, Opt, V, S>, "kind">): Handler<E, Req, Ready, Opt, V, S> {
  return { kind: "frame", ...handler };
}

export function radarEvent<const E extends CalloutEventId, const V extends Variant<E>, const F extends FrameCompanion<E> | undefined = undefined>(
  spec: Omit<RadarHandler<E, V, F>, "kind">,
): RadarHandler<E, V, F> {
  return { kind: "radar", ...spec };
}

type EventOf<H> = H extends { event: infer E extends CalloutEventId } ? E : never;
type CompanionEmits<F> = F extends { emits: readonly (infer V)[] } ? V : never;
type Emits<H> = H extends { emits: readonly (infer V)[] } ? V | (H extends { frame?: infer F } ? CompanionEmits<F> : never) : never;
type Gate<H> = H extends { kind: "frame"; requires: readonly (infer Req)[]; readiness: readonly (infer Ready)[] } ? Req | Ready : never;
type SourceMissing<G extends GameId, E extends CalloutEventId> =
  (typeof CALLOUTS)[E]["source"] extends infer S extends keyof typeof SOURCE_IDS
    ? (typeof SOURCE_IDS)[S][G] extends null ? `${S} source` : never
    : never;
type HandlerSourceMissing<G extends GameId, H> = H extends { kind: "frame"; source: infer S extends keyof typeof SOURCE_IDS }
  ? (typeof SOURCE_IDS)[S][G] extends null ? `${S} source` : never
  : never;
export type Missing<G extends GameId, H> =
  Exclude<Gate<H>, TelemetryAvailableId<G>> | SourceMissing<G, EventOf<H>> | HandlerSourceMissing<G, H>;

export type NotBuiltReason = "detector-not-implemented" | "no-game-branch" | "renderer-unavailable" | "not-applicable";

export interface NotBuiltCell {
  status: "not-built";
  reasonCode: NotBuiltReason;
  why: string;
}

export interface NoDataCell<G extends GameId, E extends CalloutEventId, V extends string = Variant<E>> {
  status: "no-data";
  handler: HandlerFor<E>;
  readonly game?: G;
  readonly canAnswer?: (variant: V) => void;
}

type Remaining<E extends CalloutEventId, H> = Exclude<Variant<E>, Emits<H>>;
export type RestCells<G extends GameId, E extends CalloutEventId, H> = {
  [K in Remaining<E, H>]: NotBuiltCell | NoDataCell<G, E, K>;
};

export interface SupportedCell<G extends GameId, E extends CalloutEventId> {
  status: "supported";
  handler: HandlerFor<E>;
  rest: Readonly<Record<string, NotBuiltCell | NoDataCell<G, E>>>;
  readonly game?: G;
}

export type Cell<G extends GameId, E extends CalloutEventId> = SupportedCell<G, E> | NoDataCell<G, E, never> | NotBuiltCell;
export type GameCallouts<G extends GameId> = { [E in CalloutEventId]: Cell<G, E> };

type Mismatch<Label extends string, Ids> = { error: Label; ids: Ids };
type SupportedCheck<G extends GameId, H> = [Missing<G, H>] extends [never] ? unknown : Mismatch<`${G} lacks`, Missing<G, H>>;
type NoDataCheck<G extends GameId, H> = [Missing<G, H>] extends [never] ? Mismatch<`${G} has every id`, Gate<H>> : unknown;
type RestArgs<G extends GameId, H> = [Remaining<EventOf<H>, H>] extends [never]
  ? [rest?: Readonly<Record<string, never>>]
  : [rest: RestCells<G, EventOf<H>, H>];

export function supported<G extends GameId, const H extends AnyHandler>(
  handler: H & SupportedCheck<G, H>,
  ...[rest]: RestArgs<G, H>
): SupportedCell<G, EventOf<H>> {
  return { status: "supported", handler: handler as unknown as HandlerFor<EventOf<H>>, rest: (rest ?? {}) as SupportedCell<G, EventOf<H>>["rest"] };
}

export function noData<G extends GameId, const H extends AnyHandler>(
  handler: H & NoDataCheck<G, H>,
): NoDataCell<G, EventOf<H>, Emits<H> & string> {
  return { status: "no-data", handler: handler as unknown as HandlerFor<EventOf<H>> };
}

export function notBuilt(reasonCode: NotBuiltReason, why: string): NotBuiltCell {
  return { status: "not-built", reasonCode, why };
}

export function allNotBuilt(reasonCode: NotBuiltReason, why: string): { [E in CalloutEventId]: NotBuiltCell } {
  const cell = notBuilt(reasonCode, why);
  const cells = {} as { [E in CalloutEventId]: NotBuiltCell };
  for (const event of Object.keys(CALLOUTS) as CalloutEventId[]) cells[event] = cell;
  return cells;
}
