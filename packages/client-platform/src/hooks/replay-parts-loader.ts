import type { LoadedReplayPart, ReplayPartsResponse, ReplayPartsSource, ReplaySummaryResponse } from "@raceiq/lap-replay-contracts";

const MAX_TRANSFERS = 3;
/** The server no longer serves the listed parts; the list has to be read again. */
const OUTDATED_CODES = ["REPLAY_CHANGED", "RECORDING_PROCESSING", "RECORDING_PROCESSING_FAILED"];
const LAP_NOT_FOUND = "LAP_NOT_FOUND";

export interface ReplayPartsState {
  /** Part under the cursor. */
  focused: number;
  source: ReplayPartsSource;
  /** Indexes of parts that could not be loaded. */
  failedParts: readonly number[];
  summaryFailed: boolean;
  error: Error | null;
}

export interface ReplayPartFetchers {
  part(index: number, signal: AbortSignal): Promise<LoadedReplayPart>;
  summary(signal: AbortSignal): Promise<ReplaySummaryResponse>;
}

/** The part that holds a moment of the lap; moments between two parts belong to the earlier one. */
export function partIndexAt(list: ReplayPartsResponse, seconds: number): number {
  return Math.max(0, list.parts.findLastIndex((part) => part.startSeconds <= seconds));
}

const errorCode = (error: Error): string => "code" in error ? String(error.code) : "";
const isMissingLap = (error: Error | null): boolean => error !== null && errorCode(error) === LAP_NOT_FOUND;

/** After a change of the recording, the parts shown so far stay until the one under the cursor arrives. */
export function keepsShownParts(shown: ReplayPartsState, next: ReplayPartsState): boolean {
  return shown.source.list !== next.source.list && shown.source.parts.some(Boolean)
    && !isMissingLap(next.error) && !next.source.parts[next.focused] && !next.failedParts.includes(next.focused);
}

/** What the replay can show, and the error that keeps it from showing anything. */
export function shownReplay(state: ReplayPartsState | null, listError: Error | null): { source: ReplayPartsSource | null; error: Error | null } {
  if (isMissingLap(listError)) return { source: null, error: listError };
  if (!state) return { source: null, error: listError };
  const { source, failedParts, error } = state;
  if (isMissingLap(error)) return { source: null, error };
  if (source.parts.some(Boolean)) return { source, error: null };
  return { source: null, error: listError ?? (failedParts.length === source.parts.length ? error : null) };
}

/** Loads a replay from the cursor to its end, then what comes before the cursor, then the results over the whole lap. */
export class ReplayPartsLoader {
  private readonly fetchers: ReplayPartFetchers;
  private readonly onState: (state: ReplayPartsState) => void;
  private readonly onOutdated: () => void;
  private readonly transfers = new Map<number | "summary", AbortController>();
  private state: ReplayPartsState;
  private stopped = true;

  constructor(list: ReplayPartsResponse, focused: number, fetchers: ReplayPartFetchers, onState: (state: ReplayPartsState) => void, onOutdated: () => void) {
    this.fetchers = fetchers;
    this.onState = onState;
    this.onOutdated = onOutdated;
    this.state = { focused, source: { list, parts: list.parts.map(() => null), summary: null }, failedParts: [], summaryFailed: false, error: null };
  }

  start(): void {
    this.stopped = false;
    this.fill();
  }

  stop(): void {
    this.stopped = true;
    for (const transfer of this.transfers.values()) transfer.abort();
    this.transfers.clear();
  }

  focus(index: number): void {
    if (index === this.state.focused) return;
    this.update({ focused: index });
    if (this.stopped) return;
    const next = this.missing().slice(0, MAX_TRANSFERS);
    // Normal playback only moves on to parts that are already on their way; a jump makes the others wait.
    if (next[0] === index && !this.transfers.has(index)) {
      for (const [key, transfer] of this.transfers) {
        if (typeof key === "number" && next.includes(key)) continue;
        transfer.abort();
        this.transfers.delete(key);
      }
    }
    this.fill();
  }

  retry(): void {
    this.update({ failedParts: [], summaryFailed: false, error: null });
    this.start();
  }

  /** Gives up on everything that is still missing. */
  fail(error: Error): void {
    this.stop();
    this.update({ failedParts: this.state.source.parts.flatMap((part, index) => part ? [] : [index]), summaryFailed: !this.state.source.summary, error });
  }

  private missing(): number[] {
    const { focused, source: { parts } } = this.state;
    const wanted = parts.map((_, index) => index);
    return [...wanted.slice(focused), ...wanted.slice(0, focused).reverse()]
      .filter((index) => !parts[index] && !this.state.failedParts.includes(index));
  }

  private fill(): void {
    for (const index of this.missing()) {
      if (this.transfers.size >= MAX_TRANSFERS) return;
      if (this.transfers.has(index)) continue;
      this.transfer(index, (signal) => this.fetchers.part(index, signal), (part) => {
        this.update({ source: { ...this.state.source, parts: this.state.source.parts.with(index, part) } });
      }, (error) => this.update({ failedParts: [...this.state.failedParts, index].sort((a, b) => a - b), error }));
    }
    if (this.transfers.size >= MAX_TRANSFERS || this.transfers.has("summary") || this.state.source.summary || this.state.summaryFailed) return;
    this.transfer("summary", (signal) => this.fetchers.summary(signal), (summary) => {
      this.update({ source: { ...this.state.source, summary } });
    }, (error) => this.update({ summaryFailed: true, error }));
  }

  private transfer<T>(key: number | "summary", fetch: (signal: AbortSignal) => Promise<T>, loaded: (value: T) => void, failed: (error: Error) => void): void {
    const controller = new AbortController();
    this.transfers.set(key, controller);
    const finish = (apply: () => void) => {
      if (controller.signal.aborted) return;
      this.transfers.delete(key);
      apply();
      if (!this.stopped) this.fill();
    };
    const { signal } = controller;
    const fetchTwice = () => fetch(signal).catch((reason: unknown) => {
      if (signal.aborted || (reason instanceof Error && (isMissingLap(reason) || OUTDATED_CODES.includes(errorCode(reason))))) throw reason;
      return fetch(signal);
    });
    void fetchTwice().then((value) => finish(() => loaded(value)), (reason: unknown) => {
      const error = reason instanceof Error ? reason : new Error(String(reason));
      finish(() => {
        if (isMissingLap(error)) {
          this.stop();
          return this.update({ error });
        }
        if (!OUTDATED_CODES.includes(errorCode(error))) return failed(error);
        this.stop();
        this.onOutdated();
      });
    });
  }

  private update(change: Partial<ReplayPartsState>): void {
    this.state = { ...this.state, ...change };
    this.onState(this.state);
  }
}
