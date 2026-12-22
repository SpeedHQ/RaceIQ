import type { RaceEventV1 } from "../../race-events/contracts";
import type { CalloutFilter } from "./types";

const PACK_BLOCKING_CARS = 2;

interface PendingGain { baseline: number; event: RaceEventV1; changedAtMs: number }
interface PositionGainState { pending: PendingGain | null }

const track = (state: PositionGainState, event: RaceEventV1, nowMs: number): void => {
  const { position, previous } = event.payload;
  if (typeof position !== "number") return;
  const pending = state.pending;
  if (!pending) {
    if (typeof previous === "number" && position < previous) state.pending = { baseline: previous, event, changedAtMs: nowMs };
    return;
  }
  state.pending = position < pending.baseline ? { baseline: pending.baseline, event, changedAtMs: nowMs } : null;
};

/** Only places won by driving past someone count as gained; the rest came from cars leaving, so just the position is called. */
const gainPayload = (event: RaceEventV1, baseline: number, carsPassed: number): RaceEventV1["payload"] => {
  const { previous: _previous, ...payload } = event.payload;
  const position = payload.position as number;
  const places = event.payload.scope === "lap-time" ? 0 : Math.min(baseline - position, carsPassed);
  return places > 0 ? { ...payload, previous: position + places } : payload;
};

export const positionGainFilter: CalloutFilter<PositionGainState> = {
  family: "Position",
  placement: "last",
  createState: () => ({ pending: null }),
  step({ rule, events, nowMs, shared, carsCloseAhead, takeCarsPassed }, state) {
    for (const event of events) track(state, event, nowMs);
    const pending = state.pending;
    if (!pending) return [];
    const heldMs = nowMs - pending.changedAtMs;
    if (heldMs > rule.staleMs!) {
      state.pending = null;
      return [];
    }
    if (heldMs < rule.settleMs! || nowMs < shared.spotterQuietUntilMs || carsCloseAhead(rule.packRadiusM!) >= PACK_BLOCKING_CARS) return [];
    state.pending = null;
    return [{ event: { ...pending.event, sessionTimeMs: nowMs, payload: gainPayload(pending.event, pending.baseline, takeCarsPassed()) } }];
  },
};
