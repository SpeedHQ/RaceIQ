import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import { getRunningGame } from "@raceiq/backend-core/games/running-game";
import { getAllServerGames, tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { PARSER_ANCHOR_INTERVAL } from "@raceiq/capture-formats/session/framing";

// Per-game parser state (e.g. F1StateAccumulator), keyed by game ID
const parserStates = new Map<string, unknown>();
let _statesInitialized = false;

function ensureStates() {
  if (_statesInitialized) return;
  _statesInitialized = true;
  for (const adapter of getAllServerGames()) {
    const state = adapter.createParserState();
    if (state != null) parserStates.set(adapter.id, state);
  }
}

const MAX_ANCHOR_DELTA_BYTES = 2 * 1024 * 1024;
const MAX_CHECKPOINT_BYTES = 1024 * 1024;

/** Explicit limits; starts older than retained interval return no checkpoint. */
export const PARSER_INITIALIZATION_REPLAY_LIMITS = {
  maxFramesFromAnchor: PARSER_ANCHOR_INTERVAL,
  maxRetainedSourceBytes: MAX_ANCHOR_DELTA_BYTES,
  maxCheckpointBytes: MAX_CHECKPOINT_BYTES,
  coversUnboundedRetroactiveStarts: false,
} as const;
export interface ParserReplayLocator {
  readonly gameId: string;
  readonly sequence: number;
  /** Anchor payload plus preceding raw delta bytes; target frame excluded. */
  readonly byteCost: number;
}
interface ParserInitializationReplayPlan {
  gameId: string;
  sequence: number;
  anchorSequence: number;
  anchorPayload: Uint8Array;
  precedingRecords: Array<{ sequence: number; frame: Buffer; timestampMs: number | undefined }>;
}
interface ParserAnchor { sequence: number; payload: Uint8Array; }
interface ParserDelta {
  sequence: number;
  frame: Buffer;
  timestampMs: number | undefined;
  previous: ParserDelta | null;
  byteCost: number;
}
interface ParserHistory {
  nextSequence: number;
  anchor: ParserAnchor | null;
  tail: ParserDelta | null;
  deltaBytes: number;
  usable: boolean;
}
interface ParserReplayLocatorData {
  anchor: ParserAnchor;
  precedingTail: ParserDelta | null;
}
const parserReplayLocatorData = new WeakMap<ParserReplayLocator, ParserReplayLocatorData>();
/** Memory that queued locators keep alive. Locators of one anchor share its payload and records, so those count once. */
export class RetainedParserHistory {
  private readonly groups = new Map<object, { holders: number; bytes: number }>();
  private total = 0;

  get bytes(): number { return this.total; }

  growth(locator: ParserReplayLocator | null): number {
    if (!locator) return 0;
    return Math.max(0, locator.byteCost - (this.groups.get(anchorOf(locator))?.bytes ?? 0));
  }

  retain(locator: ParserReplayLocator | null): void {
    if (!locator) return;
    const growth = this.growth(locator);
    const anchor = anchorOf(locator);
    const group = this.groups.get(anchor);
    if (group) {
      group.holders++;
      group.bytes += growth;
    } else {
      this.groups.set(anchor, { holders: 1, bytes: growth });
    }
    this.total += growth;
  }

  release(locator: ParserReplayLocator | null): void {
    if (!locator) return;
    const anchor = anchorOf(locator);
    const group = this.groups.get(anchor);
    if (!group || --group.holders > 0) return;
    this.groups.delete(anchor);
    this.total -= group.bytes;
  }
}

const anchorOf = (locator: ParserReplayLocator): object => parserReplayLocatorData.get(locator)?.anchor ?? locator;

const parserHistories = new Map<string, ParserHistory>();
let lastParsedFrame: { gameId: string; sequence: number } | null = null;

export interface ParserSourceInput {
  gameId: GameId;
  sequence: number;
  frame: Buffer;
  timestampMs?: number;
  locator: ParserReplayLocator | null;
  deferCapture?: boolean;
}
type ParserSourceListener = (input: ParserSourceInput) => void;
const parserSourceListeners = new Set<ParserSourceListener>();

/** Source frame is borrowed; listeners must not mutate or retain it. */
export function subscribeParserSource(listener: ParserSourceListener): () => void {
  parserSourceListeners.add(listener);
  return () => {
    parserSourceListeners.delete(listener);
  };
}

export interface ParserDriverEvidenceInvalidation {
  gameId: GameId;
  /** Explicit source capture clock when available; never synthesized at replay. */
  timestampMs?: number;
}
type ParserDriverEvidenceInvalidationListener = (input: ParserDriverEvidenceInvalidation) => void;
const parserDriverEvidenceInvalidationListeners = new Set<ParserDriverEvidenceInvalidationListener>();

/** Native gates notify attribution consumers even when the source frame is suppressed. */
export function subscribeParserDriverEvidenceInvalidation(listener: ParserDriverEvidenceInvalidationListener): () => void {
  parserDriverEvidenceInvalidationListeners.add(listener);
  return () => {
    parserDriverEvidenceInvalidationListeners.delete(listener);
  };
}

function checkpointFor(adapter: ServerGameAdapter): Uint8Array | null {
  const state = parserStates.get(adapter.id) ?? null;
  const payload = adapter.captureParserCheckpoint
    ? adapter.captureParserCheckpoint(state)
    : adapter.parserStateIsFrameLocal ? new Uint8Array() : null;
  return payload && payload.length <= MAX_CHECKPOINT_BYTES ? payload : null;
}

/** Reset mutable parser state and its replay anchor at an explicit source boundary. */
export function resetParserState(gameId: string): void {
  ensureStates();
  const adapter = getAllServerGames().find((candidate) => candidate.id === gameId);
  if (!adapter) return;
  const state = adapter.createParserState();
  if (state == null) parserStates.delete(gameId);
  else parserStates.set(gameId, state);
  const nextSequence = parserHistories.get(gameId)?.nextSequence ?? 0;
  const history: ParserHistory = {
    nextSequence, anchor: null, tail: null, deltaBytes: 0, usable: true,
  };
  parserHistories.set(gameId, history);
  const payload = checkpointFor(adapter);
  history.anchor = payload ? { sequence: nextSequence, payload } : null;
  history.usable = payload !== null;
}

/** Native status gates may hide frames without resetting telemetry calibration. */
export function invalidateParserDriverEvidence(gameId: GameId, timestampMs?: number): void {
  const adapter = getAllServerGames().find((candidate) => candidate.id === gameId);
  if (!adapter?.invalidateDriverEvidence) return;
  const state = parserStates.get(gameId);
  if (state != null) {
    adapter.invalidateDriverEvidence(state);
    const history = parserHistories.get(gameId);
    if (history) {
      // Do not replay pre-boundary frames to reconstruct fresh driver evidence.
      // Previously published immutable locators keep their original anchors.
      const payload = checkpointFor(adapter);
      history.anchor = payload ? { sequence: history.nextSequence, payload } : null;
      history.tail = null;
      history.deltaBytes = 0;
      history.usable = payload !== null;
    }
  }
  if (parserDriverEvidenceInvalidationListeners.size > 0) {
    const input: ParserDriverEvidenceInvalidation = { gameId, timestampMs };
    let remaining = parserDriverEvidenceInvalidationListeners.size;
    for (const listener of parserDriverEvidenceInvalidationListeners) {
      if (remaining-- === 0) break;
      listener(input);
    }
  }
}

function historyFor(gameId: string): ParserHistory {
  let history = parserHistories.get(gameId);
  if (!history) {
    history = { nextSequence: 0, anchor: null, tail: null, deltaBytes: 0, usable: true };
    parserHistories.set(gameId, history);
  }
  return history;
}

function trackParserInput(adapter: ServerGameAdapter, frame: Buffer, timestampMs?: number, deferCapture = false): number {
  const history = historyFor(adapter.id);
  const sequence = history.nextSequence++;
  if (sequence % PARSER_ANCHOR_INTERVAL === 0 || (adapter.id === "raceroom" && history.deltaBytes + frame.length > MAX_ANCHOR_DELTA_BYTES)) {
    const payload = checkpointFor(adapter);
    history.anchor = payload ? { sequence, payload } : null;
    history.tail = null;
    history.deltaBytes = 0;
    history.usable = payload !== null;
  }
  const precedingTail = history.tail;
  if (history.usable && history.anchor) {
    if (history.deltaBytes + frame.length > MAX_ANCHOR_DELTA_BYTES) {
      history.usable = false;
      history.anchor = null;
      history.tail = null;
      history.deltaBytes = 0;
    } else {
      history.tail = {
        sequence,
        frame: Buffer.from(frame),
        timestampMs,
        previous: precedingTail,
        byteCost: history.deltaBytes + frame.length,
      };
      history.deltaBytes += frame.length;
    }
  }
  lastParsedFrame = { gameId: adapter.id, sequence };
  if (parserSourceListeners.size > 0) {
    const anchor = history.anchor;
    const locator = history.usable && anchor
      ? Object.freeze({
          gameId: adapter.id,
          sequence,
          byteCost: anchor.payload.length + (precedingTail?.byteCost ?? 0),
        })
      : null;
    if (locator && anchor) parserReplayLocatorData.set(locator, { anchor, precedingTail });
    const input: ParserSourceInput = {
      gameId: adapter.id as GameId, sequence, frame, timestampMs, locator, deferCapture,
    };
    let remaining = parserSourceListeners.size;
    for (const listener of parserSourceListeners) {
      if (remaining-- === 0) break;
      listener(input);
    }
  }
  return sequence;
}


const liveNativeValues = new WeakMap<TelemetryPacket, Readonly<Record<string, unknown>>>();

/** Native channels snapshotted when `packet` was parsed; undefined for games without a hook. */
export function liveNativeValuesFor(packet: TelemetryPacket): Readonly<Record<string, unknown>> | undefined {
  return liveNativeValues.get(packet);
}

/** Every native channel of the newest frame parsed for `packet`'s game; falls back to the snapshot for games without a hook. */
export function readNativeValuesFor(packet: TelemetryPacket): Readonly<Record<string, unknown>> | undefined {
  return tryGetServerGame(packet.gameId)?.readNativeValues?.(parserStates.get(packet.gameId)) ?? liveNativeValuesFor(packet);
}

function parseRecognizedFrame(
  adapter: ServerGameAdapter,
  frame: Buffer,
  timestampMs?: number,
): TelemetryPacket | null {
  trackParserInput(adapter, frame, timestampMs);
  const state = parserStates.get(adapter.id);
  const packet = adapter.tryParse(frame, state, timestampMs);
  if (packet && adapter.liveNativeValues) {
    const values = adapter.liveNativeValues(state);
    if (values) liveNativeValues.set(packet, values);
  }
  return packet;
}

/**
 * Track ingress for frame-local parsers that preserve legacy direct decoding
 * instead of calling parsePacket. Stateful parsers must use parsePacket.
 */
export function trackFrameLocalParserInput(
  gameId: string,
  frame: Buffer,
  timestampMs?: number,
  deferCapture = false,
): number | null {
  ensureStates();
  const adapter = getAllServerGames().find((candidate) => candidate.id === gameId);
  if (!adapter?.parserStateIsFrameLocal || !adapter.canHandle(frame)) return null;
  return trackParserInput(adapter, frame, timestampMs, deferCapture);
}

/** Latest recognized input frame; caller may bind sequence to source coordinates. */
export function getLastParsedFrameSequence(): { gameId: string; sequence: number } | null {
  return lastParsedFrame;
}

/**
 * Materialize bounded replay data from immutable locator. Copies occur only
 * when a candidate is accepted, never per-frame beyond the existing ring copy.
 */
export function materializeParserInitializationPlan(
  locator: ParserReplayLocator,
): ParserInitializationReplayPlan | null {
  const data = parserReplayLocatorData.get(locator);
  if (!data || locator.sequence < data.anchor.sequence ||
      locator.sequence - data.anchor.sequence > PARSER_ANCHOR_INTERVAL ||
      locator.byteCost > MAX_ANCHOR_DELTA_BYTES + MAX_CHECKPOINT_BYTES) return null;
  const reverseRecords: ParserDelta[] = [];
  let delta = data.precedingTail;
  while (delta && delta.sequence >= data.anchor.sequence) {
    reverseRecords.push(delta);
    delta = delta.previous;
  }
  if (reverseRecords.length !== locator.sequence - data.anchor.sequence ||
      reverseRecords.reduce((bytes, record) => bytes + record.frame.length, data.anchor.payload.length) !== locator.byteCost) {
    return null;
  }
  reverseRecords.reverse();
  return {
    gameId: locator.gameId,
    sequence: locator.sequence,
    anchorSequence: data.anchor.sequence,
    anchorPayload: data.anchor.payload.slice(),
    precedingRecords: reverseRecords.map((record) => ({
      sequence: record.sequence,
      frame: Buffer.from(record.frame),
      timestampMs: record.timestampMs,
    })),
  };
}

/** Replay a captured plan on a worker/task boundary and return exact pre-frame state. */
export function replayParserInitializationPlan(plan: ParserInitializationReplayPlan): Uint8Array | null {
  const adapter = getAllServerGames().find((candidate) => candidate.id === plan.gameId);
  if (!adapter) return null;
  let state = adapter.createParserState();
  state = adapter.restoreParserCheckpoint
    ? adapter.restoreParserCheckpoint(state, plan.anchorPayload)
    : adapter.parserStateIsFrameLocal && plan.anchorPayload.length === 0 ? state : null;
  if (state === null && !adapter.parserStateIsFrameLocal) return null;
  for (const record of plan.precedingRecords) {
    adapter.tryParse(record.frame, state, record.timestampMs);
  }
  if (adapter.captureParserCheckpoint) {
    const payload = adapter.captureParserCheckpoint(state);
    return payload && payload.length <= MAX_CHECKPOINT_BYTES ? payload : null;
  }
  return adapter.parserStateIsFrameLocal ? new Uint8Array() : null;
}


let _seenUnknown = false;

// Cache the detected game to avoid getRunningGame() on every packet.
// Re-checked when canHandle fails (game might have changed).
let _cachedGame: ReturnType<typeof getRunningGame> = null;
let _cachedGameCheckedAt = 0;

/**
 * Parse a UDP packet using the running game's adapter.
 * Caches the detected game for speed — re-probes on miss or every 5 seconds.
 */
export function parsePacket(buf: Buffer, timestampMs?: number): TelemetryPacket | null {
  lastParsedFrame = null;
  ensureStates();
  if (_cachedGame?.canHandle(buf)) return parseRecognizedFrame(_cachedGame, buf, timestampMs);

  const now = Date.now();
  if (now - _cachedGameCheckedAt > 5000 || !_cachedGame) {
    _cachedGameCheckedAt = now;
    _cachedGame = getRunningGame();
    if (_cachedGame?.canHandle(buf)) return parseRecognizedFrame(_cachedGame, buf, timestampMs);
  }

  for (const adapter of getAllServerGames()) {
    if (adapter.canHandle(buf)) {
      _cachedGame = adapter;
      return parseRecognizedFrame(adapter, buf, timestampMs);
    }
  }

  if (!_seenUnknown) {
    _seenUnknown = true;
    const hex = buf.slice(0, 4).toString("hex").match(/../g)?.join(" ") ?? "";
    console.log(
      `[DEBUG UNKNOWN] Packet matches no registered game format: ` +
      `bufLen=${buf.length} first4bytes=[${hex}]`
    );
  }
  return null;
}

/**
 * Parse a recognized frame for live display only. The frame is not offered to
 * capture listeners or replay history; callers reset parser state before
 * returning the source to captured parsing.
 */
export function parseLiveOnlyPacket(buf: Buffer, timestampMs?: number): TelemetryPacket | null {
  lastParsedFrame = null;
  ensureStates();
  const adapter = _cachedGame?.canHandle(buf) ? _cachedGame : getAllServerGames().find((candidate) => candidate.canHandle(buf));
  return adapter ? adapter.tryParse(buf, parserStates.get(adapter.id), timestampMs) : null;
}

/**
 * Parse frames ahead of ordered processing on a copy of the parser state.
 * The copy is refreshed after `resyncAfterMs` without a call.
 */
export function createPreviewParser(gameId: GameId, resyncAfterMs = 250): (frame: Buffer, timestampMs: number) => TelemetryPacket | null {
  let state: unknown = null;
  let lastTimestampMs = -Infinity;
  return (frame, timestampMs) => {
    ensureStates();
    const adapter = getAllServerGames().find((candidate) => candidate.id === gameId);
    if (!adapter?.canHandle(frame)) return null;
    if (timestampMs - lastTimestampMs > resyncAfterMs) {
      const checkpoint = checkpointFor(adapter);
      const fresh = adapter.createParserState();
      state = checkpoint && adapter.restoreParserCheckpoint ? adapter.restoreParserCheckpoint(fresh, checkpoint) : fresh;
    }
    lastTimestampMs = timestampMs;
    return adapter.tryParse(frame, state, timestampMs);
  };
}

/** Get the game currently being detected from UDP packets. Returns null if no game detected yet. */
export function getCurrentDetectedGame(): ReturnType<typeof getRunningGame> {
  return _cachedGame;
}
