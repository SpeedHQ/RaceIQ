type Listener = (event: unknown) => void;

const listeners = new Set<Listener>();

export function publishPipelineEvent(event: unknown): void {
  for (const listener of listeners) listener(event);
}

export function subscribePipelineEvents(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
