import type { CalloutFilter } from "./types";

export const slowCarFilter: CalloutFilter<null> = {
  family: "Timings",
  placement: "family",
  createState: () => null,
  step({ events, nowMs, shared }) {
    if (events.length > 0) shared.slowCarCalledAtMs = nowMs;
    return events.map((event) => ({ event }));
  },
};
