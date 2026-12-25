import type { LapStyleSummary } from "@raceiq/analysis-core/racing/analysis/laps/driving-style";
import { onLapCacheInvalidated } from "@raceiq/backend-core/db/telemetry-replay-storage";

const MAX_CACHED_LAPS = 512;

interface CachedLapStyle {
  identity: string;
  /** Null when the lap decodes but is too short to profile. */
  style: LapStyleSummary | null;
}

const cache = new Map<number, CachedLapStyle>();
const watches = new Set<Set<number>>();

onLapCacheInvalidated((lapId) => {
  cache.delete(lapId);
  for (const watch of watches) watch.delete(lapId);
});

export function getCachedLapStyle(lapId: number, identity: string): CachedLapStyle | undefined {
  const entry = cache.get(lapId);
  if (entry?.identity !== identity) return undefined;
  cache.delete(lapId);
  cache.set(lapId, entry);
  return entry;
}

interface LapStyleWatch {
  /** Ignored when the lap was invalidated after the watch began. */
  store(lapId: number, identity: string, style: LapStyleSummary | null): void;
  end(): void;
}

/** Begin before reading captures, so an invalidation during the work keeps its result out of the cache. */
export function watchLapStyles(lapIds: readonly number[]): LapStyleWatch {
  const valid = new Set(lapIds);
  watches.add(valid);
  return {
    store(lapId, identity, style) {
      if (!valid.has(lapId)) return;
      cache.delete(lapId);
      cache.set(lapId, { identity, style });
      if (cache.size > MAX_CACHED_LAPS) cache.delete(cache.keys().next().value!);
    },
    end() {
      watches.delete(valid);
    },
  };
}
