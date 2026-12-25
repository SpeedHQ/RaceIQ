import type { RaceEventBatchV1, RaceEventV1 } from "../../race-events/contracts";
import { IRSDK_FLAGS } from "../../race-events/status";
import { settledEventId } from "./event-id";
import { SLOW_CAR_WARNING_WINDOW_MS, type CalloutFilter, type FilterEmission } from "./types";

const MECHANICAL_FLAGS: ReadonlySet<string> = new Set(["orange", "orange_circle", "repair"]);

interface PendingFlag { current: string; key: string; sector?: number; sectors?: readonly number[]; since: number; event: RaceEventV1 }
interface FlagState { baseline?: string; baselineKey?: string; announcedSectors?: readonly number[]; observed?: string | null; observedKey?: string | null; pending?: PendingFlag; template?: RaceEventV1; reminderAfterLap?: number; debrisCalled?: boolean }

const lapOf = (batch: RaceEventBatchV1): number | undefined => {
  const value = batch.semanticFrame.values.find((candidate) => candidate.semanticId === "timing.lap-number");
  return value?.state === "ok" && typeof value.value === "number" && Number.isFinite(value.value) ? value.value : undefined;
};

const debrisShowing = (batch: RaceEventBatchV1): boolean => {
  const flags = batch.semanticFrame.values.find((candidate) => candidate.semanticId === "session.session-flags");
  return flags?.state === "ok" && typeof flags.value === "number" && (flags.value & IRSDK_FLAGS.debris) !== 0;
};

interface FlagPayloadFields {
  current: unknown;
  sector?: number;
  sectors?: readonly number[];
  clearedSector?: number;
  clearedSectors?: readonly number[];
}

const parseFlagPayload = (payload: Readonly<Record<string, unknown>>): FlagPayloadFields => {
  const sector = typeof payload.sector === "number" && Number.isFinite(payload.sector) ? payload.sector : undefined;
  const sectors = Array.isArray(payload.sectors)
    ? payload.sectors.filter((value): value is number => typeof value === "number" && Number.isFinite(value))
    : undefined;
  const clearedSector = typeof payload.clearedSector === "number" && Number.isFinite(payload.clearedSector) ? payload.clearedSector : undefined;
  const clearedSectors = Array.isArray(payload.clearedSectors)
    ? payload.clearedSectors.filter((value): value is number => typeof value === "number" && Number.isFinite(value))
    : undefined;
  return { current: payload.current, sector, sectors, clearedSector, clearedSectors };
};

const activeSectorsOf = (sector: number | undefined, sectors: readonly number[] | undefined): readonly number[] =>
  sectors ?? (sector === undefined ? [] : [sector]);

const sectorsBeforeFirstEvent = (previous: string, fields: FlagPayloadFields): readonly number[] =>
  previous === "yellow" && fields.current === "yellow"
    ? activeSectorsOf(fields.clearedSector, fields.clearedSectors)
    : [];

/** Yellows outside the chosen sectors are only worth a word when they end one the driver was told about. */
const clearsAnnounced = (announced: readonly number[], fields: FlagPayloadFields): boolean =>
  fields.current === "yellow" && activeSectorsOf(fields.clearedSector, fields.clearedSectors).some((sector) => announced.includes(sector));

/** A sector the player drove out of is still yellow: forget it without calling it clear. */
const forgetOutOfScope = (state: FlagState, outOfScope: unknown): void => {
  if (!Array.isArray(outOfScope)) return;
  const kept = state.announcedSectors!.filter((sector) => !outOfScope.includes(sector));
  if (kept.length === state.announcedSectors!.length) return;
  state.announcedSectors = kept;
  if (state.baseline !== "yellow") return;
  state.baseline = kept.length > 0 ? "yellow" : "green";
  state.baselineKey = `${state.baseline}|${kept.join(",")}`;
};

const adoptSilently = (state: FlagState, flag: string, key: string): void => {
  state.baseline = flag;
  state.baselineKey = key;
  state.announcedSectors = [];
  state.pending = undefined;
};

const trackObservedFlag = (state: FlagState, event: RaceEventV1, fields: FlagPayloadFields, observed: string, nowMs: number): void => {
  const { sector, sectors } = fields;
  const scopedOut = event.payload.scopedOut === true;
  const observedKey = `${observed}|${activeSectorsOf(sector, sectors).join(",")}${scopedOut ? "*" : ""}`;
  state.observedKey = observedKey;
  if (scopedOut && !clearsAnnounced(state.announcedSectors!, fields)) {
    adoptSilently(state, "green", "green|");
    return;
  }
  if (observedKey === state.baselineKey) {
    state.pending = undefined;
    return;
  }
  // A higher flag covered the debris flag and is gone; the driver already knows about the debris.
  if (observed === "debris" && state.debrisCalled) {
    adoptSilently(state, observed, observedKey);
    state.reminderAfterLap = undefined;
    return;
  }
  if (state.pending?.key !== observedKey) state.pending = { current: observed, key: observedKey, sector, sectors, since: nowMs, event };
};

const observeEvent = (state: FlagState, event: RaceEventV1, nowMs: number): void => {
  state.template = event;
  state.baseline ??= String(event.payload.previous);
  state.baselineKey ??= `${state.baseline}|`;
  const fields = parseFlagPayload(event.payload);
  const { current } = fields;
  state.announcedSectors ??= sectorsBeforeFirstEvent(state.baseline, fields);
  forgetOutOfScope(state, event.payload.outOfScopeSectors);
  const observed = current === null || current === undefined ? null : String(current);
  state.observed = observed;
  if (observed === null) {
    state.observedKey = null;
    state.pending = undefined;
    return;
  }
  trackObservedFlag(state, event, fields, observed, nowMs);
};

const observe = (state: FlagState, events: readonly RaceEventV1[], nowMs: number): void => {
  for (const event of events) observeEvent(state, event, nowMs);
};

const eventIdOf = (batch: RaceEventBatchV1): string => settledEventId(batch, "FlagsMonitor", "flag-change");

const clearedSince = (state: FlagState, previous: string, current: string, active: readonly number[]): readonly number[] =>
  previous === "yellow" && current === "yellow" ? state.announcedSectors!.filter((sector) => !active.includes(sector)) : [];

const settle = (state: FlagState, pending: PendingFlag, batch: RaceEventBatchV1, nowMs: number): FilterEmission => {
  const previous = state.baseline!;
  const activeSectors = activeSectorsOf(pending.sector, pending.sectors);
  const cleared = clearedSince(state, previous, pending.current, activeSectors);
  state.announcedSectors = activeSectors;
  const lap = lapOf(batch);
  state.baseline = pending.current;
  state.baselineKey = pending.key;
  state.pending = undefined;
  if (pending.current === "debris") state.debrisCalled = true;
  state.reminderAfterLap = MECHANICAL_FLAGS.has(pending.current) && lap !== undefined ? lap : undefined;
  return {
    event: {
      ...pending.event, eventId: eventIdOf(batch), sourceSequence: batch.sourceSequence, sessionTimeMs: nowMs,
      payload: {
        previous, current: pending.current,
        ...(pending.sector === undefined ? {} : { sector: pending.sector }),
        ...(pending.sectors === undefined ? {} : { sectors: pending.sectors }),
        ...(cleared.length === 1 ? { clearedSector: cleared[0]! } : cleared.length > 1 ? { clearedSectors: cleared } : {}),
        ...(pending.event.payload.scopedOut === true ? { scopedOut: true } : {}),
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

const forgetClearedDebris = (state: FlagState, batch: RaceEventBatchV1): void => {
  if (state.debrisCalled && !debrisShowing(batch)) state.debrisCalled = false;
};

const repeatsSlowCarCall = (pending: PendingFlag, slowCarCalledAtMs: number, nowMs: number): boolean =>
  pending.current === "white" && nowMs - slowCarCalledAtMs < SLOW_CAR_WARNING_WINDOW_MS;

export const flagFilter: CalloutFilter<FlagState> = {
  family: "FlagsMonitor",
  placement: "family",
  createState: () => ({}),
  step({ rule, events, batch, nowMs, shared }, state) {
    forgetClearedDebris(state, batch);
    observe(state, events, nowMs);
    const blocked = batch.context.pit || batch.context.formation;
    const pending = state.pending;
    if (pending && !blocked && settledFlag(pending, rule, nowMs)) {
      const emission = settle(state, pending, batch, nowMs);
      return repeatsSlowCarCall(pending, shared.slowCarCalledAtMs, nowMs) ? [] : [emission];
    }
    return pending || blocked ? [] : remind(state, batch, nowMs);
  },
};
