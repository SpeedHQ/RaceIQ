import type { SemanticReplayFrame } from "@raceiq/lap-replay-contracts";

export type FrameValues = Readonly<Record<string, unknown>>;

/** Marks a record whose values are read from a part's columns on access. Its channels are inherited, not own, properties. */
export const FRAME_IN_PART = Symbol("frame in part");

export const finiteNumber = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function numericShape(value: unknown): unknown {
  if (finiteNumber(value) !== null) return value;
  if (Array.isArray(value)) return value.every(item => item === null || Number.isFinite(item)) ? value : value.map(numericShape);
  if (value && typeof value === "object") {
    const values = value as Record<string, unknown>;
    for (const key in values) {
      if (Object.hasOwn(values, key) && values[key] !== null && !Number.isFinite(values[key])) {
        return Object.fromEntries(Object.entries(values).map(([key, item]) => [key, numericShape(item)]));
      }
    }
    return value;
  }
  return null;
}

export const validEntry = ({ state, freshness }: { state?: string | null; freshness?: string | null }) =>
  (state == null || state === "ok") && (freshness == null || freshness === "fresh");

/** A recorded value as panels may show it: null when its quality is bad or it is no number, on/off value or drive mode. */
export function readableValue(semanticId: string, value: unknown, quality: Parameters<typeof validEntry>[0]): unknown {
  if (!validEntry(quality)) return null;
  return typeof value === "boolean" || semanticId === "fuel.ers-deploy-mode" ? value : numericShape(value);
}

export function frameValues(frame: SemanticReplayFrame, entries: [string, unknown][] = []): Record<string, unknown> {
  entries.length = frame.values.length;
  for (let i = 0; i < frame.values.length; i++) {
    const entry = frame.values[i]!;
    const pair = entries[i] ??= ["", null];
    pair[0] = entry.semanticId;
    pair[1] = readableValue(entry.semanticId, entry.value, entry);
  }
  return Object.fromEntries(entries);
}

/** Own copy of a sample's values, safe to spread, list and send to a worker. */
export function plainValues(values: FrameValues): FrameValues {
  if (!(FRAME_IN_PART in values)) return values;
  const plain: Record<string, unknown> = {};
  for (const id in values) plain[id] = values[id];
  return plain;
}
