import { Effect, Exit, Fiber, PubSub, Scope } from "effect";
import type { EventFilter, PipelineEvent, PipelineEventSource } from "./contracts";

const hub = Effect.runSync(PubSub.unbounded<PipelineEvent>());
const sequences = new Map<string, number>();

const matches = (filter: EventFilter, event: PipelineEvent): boolean =>
  (filter.source === undefined || filter.source === event.source)
  && (filter.type === undefined || filter.type === event.type)
  && (filter.durable === undefined || filter.durable === event.durable);

function deliver(filter: EventFilter, listener: (event: PipelineEvent) => void, event: PipelineEvent): void {
  if (!matches(filter, event)) return;
  try {
    listener(event);
  } catch (error) {
    console.error(`[EventPipeline] Subscriber failed for ${event.source}:${event.type}:`, error);
  }
}

/** The subscription is opened before returning so no event published after `subscribe` is missed; delivery runs on the subscriber's own fiber, in publish order. */
export function subscribe(filter: EventFilter, listener: (event: PipelineEvent) => void): () => void {
  const scope = Effect.runSync(Scope.make());
  const subscription = Effect.runSync(PubSub.subscribe(hub).pipe(Scope.provide(scope)));
  const fiber = Effect.runFork(Effect.forever(
    PubSub.take(subscription).pipe(Effect.flatMap((event) => Effect.sync(() => deliver(filter, listener, event)))),
  ));
  return () => {
    Effect.runFork(Fiber.interrupt(fiber).pipe(Effect.andThen(Scope.close(scope, Exit.succeed(undefined)))));
  };
}

export function publish<P>(event: PipelineEvent<P>): void {
  PubSub.publishUnsafe(hub, event as PipelineEvent);
}

export function publishTransient<P>(source: PipelineEventSource, type: string, payload: P, sessionId: number | null = null, lap: number | null = null): PipelineEvent<P> {
  const key = `${source}:${type}`;
  const seq = (sequences.get(key) ?? 0) + 1;
  sequences.set(key, seq);
  const event: PipelineEvent<P> = { id: `${key}:${seq}`, source, type, durable: false, sessionId, lap, createdAt: new Date().toISOString(), payload };
  publish(event);
  return event;
}
