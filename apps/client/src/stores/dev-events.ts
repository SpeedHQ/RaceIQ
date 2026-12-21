import { createStore, useSelector, type StoreActionMap } from "@tanstack/react-store";
import type { DevPipelineEventWireV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LiveEngineerQueueSnapshotV1 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";

export const DEV_EVENTS_CAPACITY = 500;

export interface DevEventsState {
  subscriptionWanted: boolean;
  subscribed: boolean;
  events: readonly DevPipelineEventWireV1[];
  queue: LiveEngineerQueueSnapshotV1 | null;
  paused: boolean;
}
export interface DevEventsActions extends StoreActionMap {
  setSubscriptionWanted: (wanted: boolean) => void;
  setSubscription: (subscribed: boolean) => void;
  receive: (event: DevPipelineEventWireV1) => void;
  clearEvents: () => void;
  togglePause: () => void;
  reset: () => void;
}
const initialDevEventsState: DevEventsState = { subscriptionWanted: false, subscribed: false, events: [], queue: null, paused: false };

function asQueueSnapshot(payload: unknown): LiveEngineerQueueSnapshotV1 | null {
  if (typeof payload !== "object" || payload === null) return null;
  const candidate = payload as Partial<LiveEngineerQueueSnapshotV1>;
  return typeof candidate.sessionTimeMs === "number" && Array.isArray(candidate.pending) && Array.isArray(candidate.recentDecisions)
    ? (candidate as LiveEngineerQueueSnapshotV1)
    : null;
}

export const devEventsStore = createStore(initialDevEventsState, (store): DevEventsActions => ({
  setSubscriptionWanted: (subscriptionWanted) => store.setState((state) => ({ ...state, subscriptionWanted })),
  setSubscription: (subscribed) => store.setState((state) => ({ ...state, subscribed })),
  receive: (event) =>
    store.setState((state) => {
      const queue = event.source === "race-engineer" && event.type === "queue-snapshot" ? (asQueueSnapshot(event.payload) ?? state.queue) : state.queue;
      if (state.paused) return queue === state.queue ? state : { ...state, queue };
      const events = [event, ...state.events];
      if (events.length > DEV_EVENTS_CAPACITY) events.length = DEV_EVENTS_CAPACITY;
      return { ...state, events, queue };
    }),
  clearEvents: () => store.setState((state) => ({ ...state, events: [], queue: null })),
  togglePause: () => store.setState((state) => ({ ...state, paused: !state.paused })),
  reset: () => store.setState((state) => ({ ...state, subscribed: false })),
}));

export function useDevEventsStore<T>(selector: (state: DevEventsState) => T): T {
  return useSelector(devEventsStore, selector, { compare: Object.is });
}
