import type { RaceEventBatchV1, RaceEventV1 } from "../../race-events/contracts";
import type { CalloutFilter, FilterEmission } from "./types";

const MECHANICAL_FLAGS: ReadonlySet<string> = new Set(["orange", "orange_circle", "repair"]);

interface PendingFlag { current: string; since: number; event: RaceEventV1 }
interface FlagState { baseline?: string; observed?: string | null; pending?: PendingFlag; template?: RaceEventV1; reminderAfterLap?: number }

const lapOf = (batch: RaceEventBatchV1): number | undefined => {
  const value = batch.semanticFrame.values.find((candidate) => candidate.semanticId === "timing.lap-number");
  return value?.state === "ok" && typeof value.value === "number" && Number.isFinite(value.value) ? value.value : undefined;
};

const observe = (state: FlagState, events: readonly RaceEventV1[], nowMs: number): void => {
  for (const event of events) {
    state.template = event;
    state.baseline ??= String(event.payload.previous);
    const current = event.payload.current;
    state.observed = current === null || current === undefined ? null : String(current);
    if (state.observed === null || state.observed === state.baseline) {
      state.pending = undefined;
      continue;
    }
    if (state.pending?.current !== state.observed) state.pending = { current: state.observed, since: nowMs, event };
  }
};

const eventIdOf = (batch: RaceEventBatchV1): string =>
  `${batch.streamId}/${batch.timelineEpoch}/${batch.sourceSequence}/FlagsMonitor/flag-change/${batch.events.length}`;

const settle = (state: FlagState, pending: PendingFlag, batch: RaceEventBatchV1, nowMs: number): FilterEmission => {
  const previous = state.baseline!;
  const lap = lapOf(batch);
  state.baseline = pending.current;
  state.pending = undefined;
  state.reminderAfterLap = MECHANICAL_FLAGS.has(pending.current) && lap !== undefined ? lap : undefined;
  return {
    event: { ...pending.event, eventId: eventIdOf(batch), sourceSequence: batch.sourceSequence, sessionTimeMs: nowMs, payload: { previous, current: pending.current } },
  };
};

const reminderFlag = (state: FlagState, lap: number | undefined): string | undefined =>
  state.observed === state.baseline && state.baseline !== undefined && MECHANICAL_FLAGS.has(state.baseline) && lap !== undefined && lap > state.reminderAfterLap!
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
