import { publish, recordEvents, updateEventPayload, type DurableEventInput, type EventExecutor, type PipelineEvent } from "@raceiq/event-pipeline";
import type { StrategyEventPayload } from "@raceiq/shared/racing/strategy/race-time-strategy";
import type { DamageState, OffPlanReason, PitLaneEntry, PitStopRecord, RacePlanExecution, StrategyEvent, WetnessBucket } from "@raceiq/shared/racing/strategy/race-time-strategy";

export interface StrategyChangeView {
  planId: string | null;
  active: RacePlanExecution["active"] | null;
  activeFeasible: boolean;
  stopLimitExceeded: boolean;
  wetness: WetnessBucket;
  damageStatus: DamageState["status"];
  damageAdvice: DamageState["advice"];
  boxLap: number | null;
  entryLaps: number[];
}

export interface PlanChange {
  kind: "created" | "updated" | "switched";
  reason: OffPlanReason | null;
  nextStopLap: number | null;
  remainingStops: number;
  projectedFinishSeconds: number | null;
}

export interface StrategyChangeInput {
  lap: number;
  at: string;
  before: StrategyChangeView | null;
  after: StrategyChangeView;
  entries: readonly PitLaneEntry[];
  stops: readonly PitStopRecord[];
  planChange: PlanChange | null;
  offPlanReason: OffPlanReason | null;
  damage: DamageState | null;
  offer: { gainSeconds: number; nextStopLap: number | null; stops: number } | null;
  box: { lap: number; gainSeconds: number } | null;
}

export function strategyChangeView(input: {
  execution: RacePlanExecution | null;
  damage: DamageState | null;
  wetness: WetnessBucket;
  entries: readonly PitLaneEntry[];
}): StrategyChangeView {
  const { execution } = input;
  return {
    planId: execution?.planId ?? null,
    active: execution?.active ?? null,
    activeFeasible: execution?.activeFeasible ?? true,
    stopLimitExceeded: execution?.stopLimitExceeded ?? false,
    wetness: input.wetness,
    damageStatus: input.damage?.status ?? "none",
    damageAdvice: input.damage?.advice ?? null,
    boxLap: execution?.boxSuggestion?.lap ?? null,
    entryLaps: input.entries.map((entry) => entry.lap),
  };
}

export function pitStopPayload(entry: PitLaneEntry, stop: PitStopRecord | undefined): StrategyEvent["payload"] {
  const changed = stop?.service.tyresChanged;
  return {
    lap: entry.lap,
    ordinal: entry.stopOrdinal,
    plannedLap: stop?.plannedLap ?? null,
    fuelAdded: stop?.service.fuelAdded ?? null,
    tyresChangedFL: changed?.[0] ?? null,
    tyresChangedFR: changed?.[1] ?? null,
    tyresChangedRL: changed?.[2] ?? null,
    tyresChangedRR: changed?.[3] ?? null,
    stationarySeconds: entry.stationarySeconds,
    lossSeconds: stop?.measured?.totalLossSeconds ?? null,
    inLapLossSeconds: stop?.measured?.inLapLossSeconds ?? null,
    outLapLossSeconds: stop?.measured?.outLapLossSeconds ?? null,
  };
}

export const pitStopDedupeKey = (lap: number): string => `pit-stop:${lap}`;

export interface StrategyEventDraft {
  lap: number;
  at: string;
  eventKey: StrategyEvent["eventKey"];
  severity: StrategyEvent["severity"];
  payload: StrategyEvent["payload"];
  dedupeKey: string;
}

export function strategyEventInput(sessionId: number, draft: StrategyEventDraft): DurableEventInput<StrategyEventPayload> {
  return {
    source: "race-strategy",
    type: draft.eventKey,
    sessionId,
    lap: draft.lap,
    dedupeKey: draft.dedupeKey,
    payload: { severity: draft.severity, payload: draft.payload },
    createdAt: draft.at,
  };
}

export function strategyEventPayload(payload: StrategyEvent["payload"]): StrategyEventPayload {
  return { severity: "info", payload };
}

export function recordStrategyEvents(sessionId: number, drafts: readonly StrategyEventDraft[], executor?: EventExecutor): Promise<PipelineEvent<StrategyEventPayload>[]> {
  return recordEvents(drafts.map((draft) => strategyEventInput(sessionId, draft)), executor);
}

export function publishStrategyEvents(events: readonly PipelineEvent<StrategyEventPayload>[]): void {
  for (const event of events) publish(event);
}

export function updateStrategyEventPayload(sessionId: number, dedupeKey: string, payload: StrategyEvent["payload"], executor?: EventExecutor): Promise<void> {
  return updateEventPayload(sessionId, "race-strategy", dedupeKey, strategyEventPayload(payload), executor);
}

export function detectStrategyEvents(input: StrategyChangeInput): StrategyEventDraft[] {
  const { lap, at, after } = input;
  const before: StrategyChangeView = input.before ?? {
    ...after,
    active: after.active === null ? null : "planned",
    activeFeasible: true,
    stopLimitExceeded: false,
    damageStatus: "none",
    damageAdvice: null,
    boxLap: null,
    entryLaps: [],
  };
  const baseline = { ...before, planId: before.planId ?? after.planId, wetness: input.before ? before.wetness : after.wetness };
  const drafts: StrategyEventDraft[] = [];
  const add = (eventKey: StrategyEvent["eventKey"], severity: StrategyEvent["severity"], payload: StrategyEvent["payload"], dedupeKey: string) => {
    drafts.push({ lap, at, eventKey, severity, payload, dedupeKey: `${eventKey}:${dedupeKey}` });
  };

  const known = new Set(baseline.entryLaps);
  const newEntries = input.entries.filter((entry) => !known.has(entry.lap));
  for (const entry of newEntries) {
    if (entry.kind === "pit-stop") {
      const stop = input.stops.find((candidate) => candidate.lap === entry.lap);
      drafts.push({ lap: entry.lap, at, eventKey: "pit-stop", severity: "info", payload: pitStopPayload(entry, stop), dedupeKey: pitStopDedupeKey(entry.lap) });
    } else {
      drafts.push({ lap: entry.lap, at, eventKey: entry.kind, severity: "warning", payload: { lap: entry.lap, stationarySeconds: entry.stationarySeconds, penaltySeconds: entry.penaltySeconds ?? null }, dedupeKey: `${entry.kind}:${entry.lap}` });
    }
  }

  if (input.offPlanReason) add("off-plan", "warning", { reason: input.offPlanReason }, `${lap}:${input.offPlanReason}`);

  const change = input.planChange;
  if (change) {
    const payload = { planId: after.planId, reason: change.reason, nextStopLap: change.nextStopLap, remainingStops: change.remainingStops, projectedFinishSeconds: change.projectedFinishSeconds };
    if (change.kind === "created") add("replacement-plan-created", "warning", payload, String(after.planId));
    else if (change.kind === "updated") add("replacement-plan-updated", "info", payload, `${after.planId}:${lap}`);
    else add("plan-switched", "info", { planId: after.planId, nextStopLap: change.nextStopLap, remainingStops: change.remainingStops }, `${after.planId}:${lap}`);
  }

  if (baseline.activeFeasible && !after.activeFeasible) {
    add("no-feasible-plan", "critical", { reason: input.offPlanReason ?? "infeasible", remainingStops: change?.remainingStops ?? 0 }, String(lap));
  }

  if (!change && newEntries.length === 0) {
    if (after.active === "recalculated" && baseline.active !== "recalculated" && input.offer) {
      add("faster-plan-offered", "info", { gainSeconds: input.offer.gainSeconds, nextStopLap: input.offer.nextStopLap, stops: input.offer.stops }, String(lap));
    } else if (baseline.active === "recalculated" && after.active !== "recalculated") {
      add("faster-plan-withdrawn", "info", { planId: after.planId }, String(lap));
    }
  }

  if (after.boxLap != null && after.boxLap !== baseline.boxLap && input.box) {
    add("box-suggestion", "info", { boxLap: input.box.lap, gainSeconds: input.box.gainSeconds }, String(lap));
  }

  if (!baseline.stopLimitExceeded && after.stopLimitExceeded) {
    add("stop-limit-exceeded", "warning", { stopsMade: input.stops.length }, String(lap));
  }

  const damage = input.damage;
  if (damage && after.damageStatus !== baseline.damageStatus) {
    const channelsDamaged = Object.values(damage.channels).filter((value) => value > 0).length;
    if (after.damageStatus === "measuring") add("damage-detected", "warning", { sinceLap: damage.sinceLap, channelsDamaged }, `${lap}:${damage.sinceLap}`);
    else if (after.damageStatus === "measured") add("damage-measured", "info", { sinceLap: damage.sinceLap, costSecondsPerLap: damage.costSecondsPerLap, costStandardError: damage.costStandardError, lapsMeasured: damage.lapsMeasured }, String(damage.sinceLap));
    else add("damage-repaired", "info", { lap }, String(lap));
  }
  if (damage && after.damageAdvice != null && after.damageAdvice !== baseline.damageAdvice) {
    add("repair-advice", after.damageAdvice === "carry" ? "info" : "warning", { advice: after.damageAdvice, repairSeconds: damage.repairSeconds, costToFlagSeconds: damage.costToFlagSeconds }, `${lap}:${after.damageAdvice}`);
  }

  if (after.wetness !== baseline.wetness) {
    add("conditions-changed", "info", { from: baseline.wetness, to: after.wetness }, `${lap}:${after.wetness}`);
  }
  return drafts;
}
