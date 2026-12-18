import { useEffect, useState } from "react";
import { StrategyEventSchema, toStrategyEvent, type StrategyEvent } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import { useRaceStrategyHost } from "./host";

function parseStrategyPipelineEvent(value: unknown, sessionId: number): StrategyEvent | null {
  if (typeof value !== "object" || value === null) return null;
  const event = value as { id?: unknown; type?: unknown; source?: unknown; sessionId?: unknown; lap?: unknown; createdAt?: unknown; payload?: unknown };
  if (event.source !== "race-strategy" || event.sessionId !== sessionId) return null;
  if (typeof event.id !== "string" || typeof event.type !== "string" || typeof event.createdAt !== "string" || typeof event.payload !== "object" || event.payload === null) return null;
  const parsed = StrategyEventSchema.safeParse(toStrategyEvent({
    id: event.id, type: event.type, sessionId, lap: typeof event.lap === "number" ? event.lap : null, createdAt: event.createdAt, payload: event.payload,
  }));
  return parsed.success ? parsed.data : null;
}

function merge(current: readonly StrategyEvent[], incoming: readonly StrategyEvent[]): StrategyEvent[] {
  const byId = new Map(current.map((event) => [event.id, event]));
  for (const event of incoming) byId.set(event.id, event);
  return [...byId.values()].sort((left, right) => left.id - right.id);
}

export function useStrategyEvents(sessionId: number | null): readonly StrategyEvent[] {
  const host = useRaceStrategyHost();
  const [state, setState] = useState<{ sessionId: number | null; events: StrategyEvent[] }>({ sessionId: null, events: [] });
  useEffect(() => {
    if (sessionId == null) return;
    const controller = new AbortController();
    const append = (incoming: StrategyEvent[]) => setState((previous) => ({
      sessionId,
      events: merge(previous.sessionId === sessionId ? previous.events : [], incoming),
    }));
    const unsubscribe = host.subscribePipelineEvents((raw) => {
      const event = parseStrategyPipelineEvent(raw, sessionId);
      if (event) append([event]);
    });
    host.api.listPipelineEvents(sessionId, "race-strategy", controller.signal).then((rows) => {
      if (!Array.isArray(rows)) return;
      append(rows.flatMap((row) => parseStrategyPipelineEvent(row, sessionId) ?? []));
    }, () => {});
    return () => { controller.abort(); unsubscribe(); };
  }, [host, sessionId]);
  return sessionId != null && state.sessionId === sessionId ? state.events : [];
}
