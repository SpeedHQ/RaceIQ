/**
 * Module-level process resources (maintenance intervals, extra database
 * handles) register their release here, so a host can free them before exit
 * without importing every module that might own one. Keep this module free of
 * imports: the test preload depends on it, and anything it imports becomes an
 * input of every test task.
 */
const disposers = new Set<() => void>();

export function registerProcessDisposer(dispose: () => void): void {
  disposers.add(dispose);
}

/** Release every resource registered by modules loaded in this process. */
export function disposeProcessResources(): void {
  for (const dispose of disposers) dispose();
}
