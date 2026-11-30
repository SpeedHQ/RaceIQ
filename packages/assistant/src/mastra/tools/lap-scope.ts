import { RequestContext } from "@mastra/core/request-context";

const scopes = new WeakMap<object, readonly number[]>();

export function bindLapScope(context: RequestContext | undefined, lapIds: readonly number[], gameId?: string | null) {
  const bound = context ?? new RequestContext();
  scopes.set(bound, [...new Set(lapIds)]);
  bound.set("lapScopeGameId", gameId);
  return bound;
}

export function lapScopeGameId(context?: { get(key: string): unknown }) {
  return context?.get("lapScopeGameId");
}

export function resolveScopedLap(context: object | undefined, requested?: number) {
  const ids = context && scopes.get(context);
  if (!ids?.length) throw new Error("No laps available in this request.");
  if (requested === undefined && ids.length !== 1) throw new Error(`Specify lapId from this request: ${ids.join(", ")}.`);
  const id = requested ?? ids[0];
  if (!ids.includes(id)) throw new Error("Lap outside this request.");
  return id;
}

export function assertLapInBoundScope(context: object | undefined, lapId: number) {
  if (context && scopes.has(context)) resolveScopedLap(context, lapId);
}
