import { RequestContext } from "@mastra/core/request-context";

const scopes = new WeakMap<object, readonly number[]>();
const referenceLaps = new WeakMap<object, Set<number>>();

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

export function lapScopeGameId(context?: { get(key: string): unknown }) {
  return context?.get("lapScopeGameId");
}

export function lapScopeTrackId(context?: { get(key: string): unknown }) {
  return context?.get("lapScopeTrackId");
}

export function resolveScopedLap(context: object | undefined, requested?: number, { allowReference = true } = {}) {
  const ids = context && scopes.get(context);
  if (!ids?.length) throw new Error("No laps available in this request.");
  if (requested === undefined && ids.length !== 1) throw new Error(`Specify lapId from this request: ${ids.join(", ")}.`);
  const id = requested ?? ids[0];
  if (!ids.includes(id) && !(allowReference && referenceLaps.get(context!)?.has(id))) throw new Error("Lap outside this request.");
  return id;
}

export function assertLapInBoundScope(context: object | undefined, lapId: number) {
  resolveScopedLap(context, lapId);
}

/** Reference laps are read-only evidence; tools that write or spend a model run accept only the request's own laps. */
export function assertPrimaryLapInScope(context: object | undefined, lapId: number) {
  resolveScopedLap(context, lapId, { allowReference: false });
}
