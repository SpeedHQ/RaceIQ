import { SLOW_CAR_WARNING_WINDOW_MS, type CalloutFilter } from "./types";

export const slowCarFilter: CalloutFilter<null> = {
  family: "Timings",
  placement: "family",
  createState: () => null,
  step({ events, nowMs, shared }) {
    if (events.length === 0 || nowMs - shared.whiteFlagCalledAtMs < SLOW_CAR_WARNING_WINDOW_MS) return [];
    shared.slowCarCalledAtMs = nowMs;
    return events.map((event) => ({ event }));
  },
};
