import type { CalloutFilter } from "./types";

/** A stopped car called now is the same crash the incident detector confirms moments later. */
const SAME_CRASH_WINDOW_MS = 10_000;

export const stoppedCarFilter: CalloutFilter<null> = {
  family: "Timings",
  placement: "family",
  createState: () => null,
  step({ events, nowMs, shared }) {
    if (events.length > 0) shared.stoppedCarsCalled = { atMs: nowMs, many: events.some((event) => Number(event.payload.carCount) >= 2) };
    return events.map((event) => ({ event }));
  },
};

export const incidentFilter: CalloutFilter<null> = {
  family: "Timings",
  placement: "family",
  createState: () => null,
  step({ events, nowMs, shared }) {
    const { atMs, many } = shared.stoppedCarsCalled;
    if (nowMs - atMs >= SAME_CRASH_WINDOW_MS) return events.map((event) => ({ event }));
    return many ? [] : events.filter((event) => event.eventKey === "incident-pileup").map((event) => ({ event }));
  },
};
