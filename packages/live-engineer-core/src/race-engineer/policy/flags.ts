import type { RaceEventBatchV1, RaceEventV1 } from "../../race-events/contracts";
import { settledEventId } from "./event-id";
import type { CalloutFilter, FilterEmission } from "./types";

const MECHANICAL_FLAGS: ReadonlySet<string> = new Set(["orange", "orange_circle", "repair"]);

interface PendingFlag { current: string; key: string; sector?: number; sectors?: readonly number[]; clearedSector?: number; clearedSectors?: readonly number[]; since: number; event: RaceEventV1 }
interface FlagState { baseline?: string; baselineKey?: string; observed?: string | null; observedKey?: string | null; pending?: PendingFlag; template?: RaceEventV1; reminderAfterLap?: number }

const lapOf = (batch: RaceEventBatchV1): number | undefined => {
  const value = batch.semanticFrame.values.find((candidate) => candidate.semanticId === "timing.lap-number");
  return value?.state === "ok" && typeof value.value === "number" && Number.isFinite(value.value) ? value.value : undefined;
};

const observe = (state: FlagState, events: readonly RaceEventV1[], nowMs: number): void => {
  for (const event of events) {
    state.template = event;
    state.baseline ??= String(event.payload.previous);
    state.baselineKey ??= `${state.baseline}||`;
    const current = event.payload.current;
    const sector = typeof event.payload.sector === "number" && Number.isFinite(event.payload.sector) ? event.payload.sector : undefined;
    const sectors = Array.isArray(event.payload.sectors)
      ? event.payload.sectors.filter((value): value is number => typeof value === "number" && Number.isFinite(value))
      : undefined;
    const clearedSector = typeof event.payload.clearedSector === "number" && Number.isFinite(event.payload.clearedSector) ? event.payload.clearedSector : undefined;
    const clearedSectors = Array.isArray(event.payload.clearedSectors)
      ? event.payload.clearedSectors.filter((value): value is number => typeof value === "number" && Number.isFinite(value))
      : undefined;
    const observed = current === null || current === undefined ? null : String(current);
    state.observed = observed;
    if (observed === null) {
      state.observedKey = null;
      state.pending = undefined;
      continue;
    }
    const clearedKey = clearedSector !== undefined ? `c:${clearedSector}` : clearedSectors !== undefined ? `cs:${clearedSectors.join(",")}` : "";
    const observedKey = `${observed}|${sectors?.join(",") ?? sector ?? ""}|${clearedKey}`;
    state.observedKey = observedKey;
    if (observedKey === state.baselineKey) {
      state.pending = undefined;
      continue;
    }
    if (state.pending?.key !== observedKey) state.pending = { current: observed, key: observedKey, sector, sectors, clearedSector, clearedSectors, since: nowMs, event };
  }
};

const eventIdOf = (batch: RaceEventBatchV1): string => settledEventId(batch, "FlagsMonitor", "flag-change");

const settle = (state: FlagState, pending: PendingFlag, batch: RaceEventBatchV1, nowMs: number): FilterEmission => {
  const previous = state.baseline!;
  const lap = lapOf(batch);
  state.baseline = pending.current;
  state.baselineKey = pending.key;
  state.pending = undefined;
  state.reminderAfterLap = MECHANICAL_FLAGS.has(pending.current) && lap !== undefined ? lap : undefined;
  return {
    event: {
      ...pending.event, eventId: eventIdOf(batch), sourceSequence: batch.sourceSequence, sessionTimeMs: nowMs,
      payload: {
        previous, current: pending.current,
        ...(pending.sector === undefined ? {} : { sector: pending.sector }),
        ...(pending.sectors === undefined ? {} : { sectors: pending.sectors }),
        ...(pending.clearedSector === undefined ? {} : { clearedSector: pending.clearedSector }),
        ...(pending.clearedSectors === undefined ? {} : { clearedSectors: pending.clearedSectors }),
      },
    },
  };
};

const reminderFlag = (state: FlagState, lap: number | undefined): string | undefined =>
  state.observedKey === state.baselineKey && state.baseline !== undefined && MECHANICAL_FLAGS.has(state.baseline) && lap !== undefined && lap > state.reminderAfterLap!
    ? state.baseline
    : undefined;

const remind = (state: FlagState, batch: RaceEventBatchV1, nowMs: number): FilterEmission[] => {
  if (state.reminderAfterLap === undefined || !state.template) return [];
  const flag = reminderFlag(state, lapOf(batch));
  if (flag === undefined) return [];
  state.reminderAfterLap = undefined;
  return [{
    event: {
      ...state.template, eventId: eventIdOf(batch), sourceSequence: batch.sourceSequence, sessionTimeMs: nowMs,
      payload: { previous: flag, current: flag, reminder: true },
      evidenceSemanticIds: [...state.template.evidenceSemanticIds, "timing.lap-number"],
    },
  }];
};

const settledFlag = (pending: PendingFlag, rule: { settleMs?: number; urgentFlags?: readonly string[] }, nowMs: number): boolean =>
  nowMs - pending.since >= rule.settleMs! || rule.urgentFlags!.includes(pending.current);

export const flagFilter: CalloutFilter<FlagState> = {
  family: "FlagsMonitor",
  placement: "family",
  createState: () => ({}),
  step({ rule, events, batch, nowMs }, state) {
    observe(state, events, nowMs);
    const blocked = batch.context.pit || batch.context.formation;
    const pending = state.pending;
    if (pending && !blocked && settledFlag(pending, rule, nowMs)) return [settle(state, pending, batch, nowMs)];
    return pending || blocked ? [] : remind(state, batch, nowMs);
  },
};
