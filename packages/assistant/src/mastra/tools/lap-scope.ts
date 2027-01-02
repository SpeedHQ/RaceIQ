import { RequestContext } from "@mastra/core/request-context";

const scopes = new WeakMap<object, readonly number[]>();
const referenceLaps = new WeakMap<object, Set<number>>();
const lapNumbers = new WeakMap<object, ReadonlyMap<number, number>>();

export function bindLapScope(context: RequestContext | undefined, lapIds: readonly number[], gameId?: string | null, trackId?: string | null) {
  const bound = context ?? new RequestContext();
  scopes.set(bound, [...new Set(lapIds)]);
  referenceLaps.delete(bound);
  bound.set("lapScopeGameId", gameId);
  bound.set("lapScopeTrackId", trackId);
  return bound;
}

export function allowReferenceLap(context: object, lapId: number) {
  const allowed = referenceLaps.get(context);
  if (allowed) allowed.add(lapId);
  else referenceLaps.set(context, new Set([lapId]));
}

/** The live engineer names laps as the game counts them, which a restart sets back while saved laps count on. */
export function bindLapNumbers(context: object, laps: readonly { id: number; lapNumber: number }[]) {
  lapNumbers.set(context, new Map(laps.map(({ id, lapNumber }) => [id, lapNumber])));
}

export function scopedLapNumber(context: object | undefined, { id, lapNumber }: { id: number; lapNumber: number }): number {
  return (context && lapNumbers.get(context)?.get(id)) ?? lapNumber;
}

/** Only the laps with a bound number, or all of them when no numbers are bound. */
export function scopedSessionLaps<Lap extends { id: number; lapNumber: number }>(context: object | undefined, laps: readonly Lap[]): readonly Lap[] {
  const numbers = context && lapNumbers.get(context);
  return numbers ? laps.filter(({ id }) => numbers.has(id)).map((lap) => ({ ...lap, lapNumber: scopedLapNumber(context, lap) })) : laps;
}

export function lapScopeGameId(context?: { get(key: string): unknown }) {
  return context?.get("lapScopeGameId");
}

export function lapScopeTrackId(context?: { get(key: string): unknown }) {
  return context?.get("lapScopeTrackId");
}

export function resolveScopedLap(context: object | undefined, requested?: number) {
  const ids = context && scopes.get(context);
  if (requested !== undefined && referenceLaps.get(context!)?.has(requested)) return requested;
  if (!ids?.length) throw new Error("No laps available in this request.");
  if (requested === undefined && ids.length !== 1) throw new Error(`Specify lapId from this request: ${ids.join(", ")}.`);
  const id = requested ?? ids[0];
  if (!ids.includes(id)) throw new Error("Lap outside this request.");
  return id;
}

export function assertLapInBoundScope(context: object | undefined, lapId: number) {
  resolveScopedLap(context, lapId);
}
