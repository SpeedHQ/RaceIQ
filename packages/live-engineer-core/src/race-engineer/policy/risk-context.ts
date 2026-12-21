import type { RaceEventV1 } from "../../race-events/contracts";
import type { CalloutFilter, FilterEmission, PolicyShared } from "./types";

const RISK_CONTEXT_REPEAT_MS = 120_000;

const riskyCarId = (event: RaceEventV1): string | null => {
  const { payload } = event;
  if (event.eventKey.startsWith("risky-driver-")) return payload.carId === undefined || payload.carId === null ? null : String(payload.carId);
  return payload.riskReason && typeof payload.competitorIndex === "number" ? String(payload.competitorIndex) : null;
};

const recentlyWarned = (shared: PolicyShared, carId: string, nowMs: number): boolean => {
  const warnedAt = shared.riskWarnedAtMs.get(carId);
  return warnedAt !== undefined && nowMs >= warnedAt && nowMs - warnedAt < RISK_CONTEXT_REPEAT_MS;
};

const chain = (event: RaceEventV1, shared: PolicyShared, nowMs: number): FilterEmission | null => {
  const carId = riskyCarId(event);
  if (carId === null) return { event };
  const standalone = event.eventKey.startsWith("risky-driver-");
  if (recentlyWarned(shared, carId, nowMs)) return standalone ? null : { event: { ...event, payload: { ...event.payload, riskReason: null, riskLevel: null } } };
  shared.riskWarnedAtMs.set(carId, nowMs);
  return { event };
};

export const riskContextFilter: CalloutFilter<null> = {
  family: "Timings",
  placement: "family",
  createState: () => null,
  step({ events, nowMs, shared }) {
    return events.flatMap((event) => chain(event, shared, nowMs) ?? []);
  },
};
