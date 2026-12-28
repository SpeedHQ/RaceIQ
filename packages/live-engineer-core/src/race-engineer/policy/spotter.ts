import type { SpotterEventV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";
import type { CalloutFilter, SpotterTiming } from "./types";

type Side = "left" | "right";
interface SideState { ids: readonly string[]; enteredMs: number; eligible: boolean; lastOverlapMs: number; lastStillThereMs: number; announced: boolean }
interface SpotterState { sides: Record<Side, SideState> }

const emptySide = (): SideState => ({ ids: [], enteredMs: -Infinity, eligible: false, lastOverlapMs: -Infinity, lastStillThereMs: -Infinity, announced: false });
const createSides = (): SpotterState["sides"] => ({ left: emptySide(), right: emptySide() });
const createState = (): SpotterState => ({ sides: createSides() });

const speech = (state: SpotterEventV1["state"], side: Side, ids: readonly string[], sourceSequence: number, sessionTimeMs: number): SpotterEventV1 =>
  ({ state, side, overlapCount: ids.length, sourceSequence, sessionTimeMs, opponentIds: ids });

const suppress = (sides: SpotterState["sides"], nowMs: number): void => {
  for (const side of ["left", "right"] as const) {
    const state = sides[side];
    if (state.ids.length) state.lastOverlapMs = nowMs;
    state.ids = [];
    state.announced = false;
  }
};

function transition(side: Side, state: SideState, current: readonly string[], timing: SpotterTiming, sourceSequence: number, nowMs: number): SpotterEventV1[] {
  const events: SpotterEventV1[] = [];
  const wasOverlapping = state.ids.length > 0;
  const threeWide = side === "left" ? "three-wide-left" : "three-wide-right";
  if (current.length > 0) {
    if (!wasOverlapping) {
      state.enteredMs = nowMs;
      state.eligible = nowMs >= state.lastOverlapMs + timing.overlapDelayMs;
      state.announced = false;
    }
    if (!state.announced) {
      if (state.eligible && nowMs - state.enteredMs >= timing.alongsideHoldMs) {
        state.announced = true;
        state.lastStillThereMs = nowMs;
        events.push(speech(current.length >= 2 ? threeWide : side === "left" ? "car-left" : "car-right", side, current, sourceSequence, nowMs));
      }
    } else if (wasOverlapping && state.ids.length < 2 && current.length >= 2) {
      state.lastStillThereMs = nowMs;
      events.push(speech(threeWide, side, current, sourceSequence, nowMs));
    } else if (nowMs - state.lastStillThereMs >= timing.stillThereMs) {
      state.lastStillThereMs = nowMs;
      events.push(speech(current.length >= 2 ? threeWide : "still-there", side, current, sourceSequence, nowMs));
    }
    state.lastOverlapMs = nowMs;
    state.ids = current;
  } else if (wasOverlapping) {
    if (!state.announced) state.ids = [];
    else if (nowMs - state.lastOverlapMs >= timing.clearDelayMs) {
      events.push(speech(side === "left" ? "clear-left" : "clear-right", side, [], sourceSequence, nowMs));
      state.announced = false;
      state.ids = [];
    }
  } else if (state.announced && nowMs - state.lastOverlapMs >= timing.staleStateMs) {
    state.announced = false;
  }
  return events;
}

export const spotterFilter: CalloutFilter<SpotterState> = {
  family: "Spotter",
  placement: "last",
  createState,
  step({ rule, batch, nowMs, shared }, state) {
    const observation = batch.context.spotter;
    if (!observation) return [];
    if (observation.reset) state.sides = createSides();
    if (observation.kind === "none") return [];
    if (observation.kind === "suppressed") {
      suppress(state.sides, nowMs);
      return [];
    }
    const timing = rule.spotter!;
    const spoken = [
      ...transition("left", state.sides.left, observation.left, timing, batch.sourceSequence, nowMs),
      ...transition("right", state.sides.right, observation.right, timing, batch.sourceSequence, nowMs),
    ];
    if (spoken.length) shared.spotterQuietUntilMs = nowMs + rule.quietMs!;
    return spoken.map((spotter) => ({ spotter }));
  },
};
