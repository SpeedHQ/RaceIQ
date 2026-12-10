import { useLayoutEffect } from "react";
import { useReplayHost } from "./host";
import type { VenueStyle } from "@raceiq/scene-3d/rendering/evo-venue-stream";
import {
  loadReplaySceneryVenue, replaySceneryFailure, replayScenerySetting, replayScenerySource, storedReplaySceneryStyle,
  type ReplaySceneryPreload, type ReplayScenerySource, type ReplaySceneryVenue,
} from "./replay-scenery-source";
import { createReplaySceneryWarmup, type ReplaySceneryWarmup } from "./replay-scenery-assets";
import type { SpectateSceneFetch } from "./spectate-scene-worker-protocol";

type Preload = { abort: AbortController; result: Promise<ReplaySceneryPreload>; takeAssets: ReplaySceneryWarmup["take"]; owners: number };
type ReplaySceneryId = string | null | undefined;

const preloads = new WeakMap<SpectateSceneFetch, Map<string, Preload>>();

export function isReplaySceneryEnabled(): boolean {
  try {
    return localStorage.getItem(replayScenerySetting) === "true";
  } catch {
    return false;
  }
}

async function loadBase(source: ReplayScenerySource, signal: AbortSignal, request: SpectateSceneFetch, warmup: ReplaySceneryWarmup): Promise<ReplaySceneryPreload> {
  let data: ReplaySceneryVenue;
  try {
    data = await loadReplaySceneryVenue(source, signal, request);
  } catch (error) {
    return { failure: replaySceneryFailure(error) };
  }
  try {
    signal.throwIfAborted();
    const response = await request(`${data.resourceBase}/cell/base`, { mode: "same-origin", signal });
    if (response.ok) {
      const base = await response.arrayBuffer();
      if (base.byteLength) {
        warmup.start(base, data.resourceBase, data.venue.meshCount);
        return { ...data, base };
      }
    }
  } catch {
    // Like a failed renderer cell request, a failed base cannot be displayed.
  }
  return { failure: "error" };
}

export function preloadReplayScenery(request: SpectateSceneFetch, gameId: ReplaySceneryId, trackId: ReplaySceneryId, enabled: boolean, style: VenueStyle) {
  if (!enabled) return;
  const source = replayScenerySource(gameId, trackId);
  if (!source) return;
  const { path } = source;
  let pending = preloads.get(request);
  if (!pending) preloads.set(request, pending = new Map());
  const jobs = pending;
  let job = jobs.get(path);
  if (!job) {
    const abort = new AbortController();
    const warmup = createReplaySceneryWarmup(request, abort.signal, style === "textured");
    job = { abort, result: loadBase(source, abort.signal, request, warmup), takeAssets: warmup.take, owners: 0 };
    jobs.set(path, job);
  }
  const { abort } = job;
  job.owners++;
  return () => {
    const preload = jobs.get(path);
    if (!preload || preload.abort !== abort || --preload.owners !== 0) return;
    // React may immediately reacquire the same effect in development Strict Mode.
    queueMicrotask(() => {
      if (preload.owners !== 0 || jobs.get(path) !== preload) return;
      jobs.delete(path);
      preload.abort.abort();
    });
  };
}

// Hand off ownership to the renderer; the base buffer is transferred only once.
export function takeReplaySceneryPreload(request: SpectateSceneFetch, gameId: ReplaySceneryId, trackId: ReplaySceneryId) {
  const source = replayScenerySource(gameId, trackId);
  if (!source) return;
  const jobs = preloads.get(request);
  if (!jobs) return;
  const preload = jobs.get(source.path);
  if (preload) jobs.delete(source.path);
  return preload;
}

export function cancelReplaySceneryPreload(request: SpectateSceneFetch, gameId: ReplaySceneryId, trackId: ReplaySceneryId) {
  takeReplaySceneryPreload(request, gameId, trackId)?.abort.abort();
}

export function useReplaySceneryPreload(gameId: ReplaySceneryId, trackId: ReplaySceneryId) {
  const { requestScenery } = useReplayHost().spectateWorker;
  useLayoutEffect(() => preloadReplayScenery(requestScenery, gameId, trackId, isReplaySceneryEnabled(), storedReplaySceneryStyle()), [requestScenery, gameId, trackId]);
}
