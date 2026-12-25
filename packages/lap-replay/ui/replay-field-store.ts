import type { ReplayWindowAxis, ReplayWindowRequest, ReplayWindowResponse } from "@raceiq/lap-replay-contracts";
import { decodeFieldWindow, windowCovers, type FieldWindow } from "./replay-field";

const WINDOW_SIZE: Record<ReplayWindowAxis, number> = { time: 5, position: 0.05 };
/** Loaded before a position window's edge, so a distance reading held across that edge is complete. */
const POSITION_LEAD_IN = 0.01;
const PREFETCH_SECONDS = 3;
const SCRUB_SETTLE_MS = 80;
const TOLERANCE = 1e-9;

export type ReplayWindowLoader = (request: ReplayWindowRequest, signal: AbortSignal) => Promise<ReplayWindowResponse>;

export interface ReplayFieldStatus {
  /** Laps with telemetry in the newest window. Null until one has loaded. */
  added: number | null;
  unavailable: number;
  failed: boolean;
}

export interface ReplayFieldCursor {
  axis: ReplayWindowAxis;
  /** Seconds or lap fraction, matching `axis`. */
  value: number;
  /** Seconds of replay per second of viewing. */
  speed: number;
  /** Length of the replay in seconds. */
  duration: number;
  /** Ordinary playback since the previous cursor, not a seek or a pause. */
  continuous: boolean;
}

export interface ReplayFieldStore {
  readonly lapIds: readonly number[];
  /** At most the current window and the next one. A new array whenever the set changes. */
  getWindows(): readonly FieldWindow[];
  getStatus(): ReplayFieldStatus;
  subscribe(listener: () => void): () => void;
  update(cursor: ReplayFieldCursor): void;
  retry(): void;
  dispose(): void;
}

interface WindowTarget {
  key: string;
  axis: ReplayWindowAxis;
  start: number;
  end: number;
}

interface WindowJob extends WindowTarget {
  ahead: boolean;
  startedAt: number;
  abort: AbortController;
  cancelDelay?: () => void;
}

export function createReplayFieldStore({ lapIds, heldPoses, load }: {
  lapIds: readonly number[];
  heldPoses: boolean;
  load: ReplayWindowLoader;
}): ReplayFieldStore {
  const listeners = new Set<() => void>();
  let windows: readonly FieldWindow[] = [];
  let status: ReplayFieldStatus = { added: null, unavailable: 0, failed: false };
  let cursor: ReplayFieldCursor | null = null;
  let job: WindowJob | null = null;
  let failure: Pick<WindowJob, "key" | "ahead"> | null = null;
  let latencySeconds = 0;
  let disposed = false;

  const publish = () => { for (const listener of listeners) listener(); };
  const cancel = () => {
    if (!job) return;
    job.cancelDelay?.();
    job.abort.abort();
    job = null;
  };
  const setFailure = (next: Pick<WindowJob, "key" | "ahead"> | null) => {
    const changed = (failure === null) !== (next === null);
    failure = next;
    if (!changed) return;
    status = { ...status, failed: next !== null };
    publish();
  };
  const accept = (window: FieldWindow) => {
    const at = cursor!;
    const others = windows.filter((other) => other.axis === window.axis && other.start !== window.start);
    const partner = windowCovers(window, at.axis, at.value)
      ? others.find((other) => other.end > window.end && other.start <= window.end + TOLERANCE)
      : others.find((other) => windowCovers(other, at.axis, at.value));
    windows = partner ? [partner, window] : [window];
    let added = 0;
    for (const available of window.available) added += available;
    status = { added, unavailable: lapIds.length - added, failed: false };
    failure = null;
  };
  const run = async (active: WindowJob) => {
    active.startedAt = performance.now();
    const { axis, start, end, abort } = active;
    try {
      const response = await load({ ids: [...lapIds], axis, start: axis === "position" ? Math.max(0, start - POSITION_LEAD_IN) : start, end }, abort.signal);
      if (job !== active) return;
      accept(decodeFieldWindow(response, lapIds, start, end, heldPoses));
    } catch (error) {
      if (job !== active) return;
      job = null;
      console.warn("Replay window could not be loaded", error);
      setFailure({ key: active.key, ahead: active.ahead });
      return;
    }
    job = null;
    latencySeconds = (performance.now() - active.startedAt) / 1000;
    publish();
    refresh();
  };
  const windowAt = (at: ReplayFieldCursor, value: number): WindowTarget => {
    const size = WINDOW_SIZE[at.axis] * (at.speed > 2 ? 4 : at.speed > 1 ? 2 : 1);
    let index = Math.max(0, Math.floor(value / size + TOLERANCE));
    if (at.axis === "position") index = Math.min(index, Math.round(1 / size) - 1);
    return { key: `${at.axis}:${size}:${index}`, axis: at.axis, start: index * size, end: (index + 1) * size };
  };
  const loadedAt = (axis: ReplayWindowAxis, value: number) =>
    windows.some((window) => window.axis === axis && window.start <= value + TOLERANCE && window.end > value + TOLERANCE);

  const nextTarget = (at: ReplayFieldCursor, current: FieldWindow | undefined, rate: number): WindowTarget | null => {
    if (!current) {
      // Playback outran loading: aim where the cursor will be when the response arrives, or it never catches up.
      const value = at.continuous ? at.value + rate * latencySeconds : at.value;
      return loadedAt(at.axis, value) ? null : windowAt(at, value);
    }
    const limit = at.axis === "time" ? at.duration : 1;
    const remaining = current.end - at.value;
    const due = remaining <= Math.max((current.end - current.start) / 2, rate * PREFETCH_SECONDS);
    return due && current.end < limit - TOLERANCE && !loadedAt(at.axis, current.end) ? windowAt(at, current.end) : null;
  };
  const alreadyFailed = (target: WindowTarget, ahead: boolean) => failure?.key === target.key && (ahead || !failure.ahead);
  const jobStillUseful = (at: ReplayFieldCursor, target: WindowTarget, rate: number) =>
    job !== null && at.continuous && job.axis === at.axis && job.end > at.value
      && job.start <= at.value + rate * Math.max(latencySeconds, PREFETCH_SECONDS) + target.end - target.start;
  const replaceJob = (target: WindowTarget, ahead: boolean, continuous: boolean) => {
    const scrubbing = job !== null && !continuous;
    if (job && continuous && job.startedAt) latencySeconds = Math.max(latencySeconds, (performance.now() - job.startedAt) / 1000);
    cancel();
    const next: WindowJob = { ...target, ahead, startedAt: 0, abort: new AbortController() };
    job = next;
    if (scrubbing) {
      const timer = setTimeout(() => void run(next), SCRUB_SETTLE_MS);
      next.cancelDelay = () => clearTimeout(timer);
    } else void run(next);
  };

  function refresh() {
    if (disposed || !cursor || !lapIds.length) return;
    const at = cursor;
    const rate = at.axis === "time" ? at.speed : at.speed / Math.max(1, at.duration);
    const current = windows.find((window) => windowCovers(window, at.axis, at.value));
    const target = nextTarget(at, current, rate);
    if (!target) {
      if (current) {
        cancel();
        setFailure(null);
      }
      return;
    }
    const ahead = current !== undefined;
    if (job?.key === target.key) {
      job.ahead = ahead;
      return;
    }
    if (alreadyFailed(target, ahead) || (!ahead && jobStillUseful(at, target, rate))) return;
    replaceJob(target, ahead, at.continuous);
  }

  return {
    lapIds,
    getWindows: () => windows,
    getStatus: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    update(next) {
      cursor = next;
      refresh();
    },
    retry() {
      setFailure(null);
      refresh();
    },
    dispose() {
      disposed = true;
      cancel();
      listeners.clear();
      windows = [];
    },
  };
}
