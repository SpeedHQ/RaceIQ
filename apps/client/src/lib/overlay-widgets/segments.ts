import type { LiveSegmentState, LiveSegmentTimingEntry } from "@raceiq/shared/racing/live/types";
import type { LiveTelemetryFrameMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { isFiniteNumber } from "./timing-common";

/** Cards rendered each side of the centred card. */
export const SEGMENT_WINDOW_SIZE = 5;

export type SegmentTone = "faster" | "slower" | "even" | "none";

export interface SegmentCard {
  index: number;
  state: LiveSegmentState;
  type: LiveSegmentTimingEntry["type"];
  name: string;
  number: number | undefined;
  /** Done: segment time; active: running time; upcoming: the reference time (muted). */
  timeS: number | undefined;
  deltaS: number | undefined;
  tone: SegmentTone;
  /** Same segment on the previous lap. */
  referenceS: number | undefined;
  lastTimeS: number | undefined;
  lastDeltaS: number | undefined;
  lastTone: SegmentTone;
  /** Same segment on the lap before the last pass. */
  lastReferenceS: number | undefined;
}

export type SegmentsProjection =
  | { state: "waiting" }
  | { state: "unsupported" }
  | { state: "live"; activeIndex: number | null; cards: SegmentCard[] };

export function segmentTone(deltaS: number | undefined): SegmentTone {
  if (deltaS === undefined) return "none";
  return Math.round(deltaS * 1000) === 0 ? "even" : deltaS < 0 ? "faster" : "slower";
}

function finiteOrUndefined(value: number | null): number | undefined {
  return isFiniteNumber(value) ? value : undefined;
}

export function projectSegments(frame: LiveTelemetryFrameMessageV1): SegmentsProjection {
  const segments = frame.context.segments;
  if (!segments) return { state: "waiting" };
  if (segments.status === "unsupported") return { state: "unsupported" };
  const cards = segments.segments.map<SegmentCard>((entry, index) => {
    const deltaS = finiteOrUndefined(entry.deltaS);
    const lastTimeS = finiteOrUndefined(entry.lastTimeS);
    const lastDeltaS = finiteOrUndefined(entry.lastDeltaS);
    return {
      index,
      state: entry.state,
      type: entry.type,
      name: entry.name,
      number: entry.number,
      timeS: finiteOrUndefined(entry.state === "upcoming" ? entry.referenceS : entry.timeS),
      deltaS,
      tone: segmentTone(deltaS),
      referenceS: finiteOrUndefined(entry.referenceS),
      lastTimeS,
      lastDeltaS,
      lastTone: segmentTone(lastDeltaS),
      lastReferenceS: lastTimeS !== undefined && lastDeltaS !== undefined ? lastTimeS - lastDeltaS : undefined,
    };
  });
  const active = segments.activeIndex;
  return { state: "live", activeIndex: active !== null && active >= 0 && active < cards.length ? active : null, cards };
}

export interface SegmentNav {
  count: number;
  index: number;
  /** Unbounded: grows by one each time the active index wraps last to first, so the strip never rewinds. */
  position: number;
}

export function initialSegmentNav(count: number, index: number): SegmentNav {
  return { count, index, position: index };
}

export function advanceSegmentNav(nav: SegmentNav, count: number, index: number): SegmentNav {
  if (nav.count !== count) return initialSegmentNav(count, index);
  if (nav.index === index) return nav;
  const forward = (index - nav.index + count) % count;
  const step = forward <= count / 2 ? forward : forward - count;
  return { count, index, position: nav.position + step };
}

export interface SegmentSlot {
  /** Virtual position; stable per card across navigation so CSS transitions can animate it. */
  slot: number;
  index: number;
  offset: number;
}

export function segmentWindowSize(width: number, minCardWidth: number): number {
  return Math.max(1, Math.min(SEGMENT_WINDOW_SIZE, Math.floor(width / minCardWidth)));
}

/** Active segment is the last slot; earlier slots hold the segments just driven. */
export function segmentWindow(count: number, position: number, size = SEGMENT_WINDOW_SIZE): SegmentSlot[] {
  if (count <= 0) return [];
  const visible = Math.min(size, count);
  const slots: SegmentSlot[] = [];
  for (let slot = position - visible + 1; slot <= position; slot += 1) {
    slots.push({ slot, index: ((slot % count) + count) % count, offset: slot - position });
  }
  return slots;
}
