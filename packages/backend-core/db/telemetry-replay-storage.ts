import { restoreParserBootstrap } from "../session-capture/parser-bootstrap";
import { eq, and } from "drizzle-orm";
import { readDb as db } from "@raceiq/db";
import { sessions, laps } from "@raceiq/db/schema";
import { lapVersionSelection } from "@raceiq/db/lap-selections";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryVersionIdentity } from "@raceiq/shared/telemetry/version";
import type { LiveEngineerReplaySourceProfileV1 } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { isIRacingSessionFrame } from "@raceiq/capture-formats/iracing/source-frame";
import { normalizeTelemetryPacket } from "@raceiq/telemetry-core/telemetry/normalization";
import type { LapSetAlignmentIndex } from "@raceiq/analysis-core/racing/laps/alignment/build";
import type { ComparisonAlignmentIndex } from "../lap-analysis/comparison";
import { loadSessionSource, iterateSessionCaptureRecordsFromSource, indexCaptureFrames, clearSessionCaptureCache, type SessionCaptureSource } from "../session-capture/source-loader";
import { iterateSessionCaptureRecords, readFramePrefix, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { describeReplaySource, SessionReplayDecoder, type SessionReplay } from "./session-replay-decoder";
import { applyFrameTime } from "../session-capture/frame-time";
import { legacyMotecOffsetToPacketIndex } from "../motec/source-archive";
import { cloneSessionPacket, iterateImportedPackets } from "../session-capture/source-loader";
import { countFullPacketMaterialized, countParserStatePrime } from "../session-capture/test-instrumentation";
import { runningStartPacketIndex } from "@raceiq/telemetry-core/processor/ordinal-engine";
import { rebaseLegacyTimestamps } from "@raceiq/analysis-core/racing/laps/lap-clock";

import { PARSER_BOOTSTRAP_VERSION } from "@raceiq/capture-formats/session/framing";
// Rough per-packet byte estimate. TelemetryPacket has ~50–80 numeric fields
// plus optional game-specific extensions (f1/acc/setup). Sniffing the first
// packet to pick a tighter estimate is precise enough for an eviction budget
// that the user controls in settings.
const BYTES_PER_PACKET_BASE = 500;
const BYTES_PER_PACKET_F1 = 1100;
const BYTES_PER_PACKET_ACC = 800;

const DEFAULT_CACHE_MAX_BYTES = 256 * 1024 * 1024;

interface TelemetryCacheEntry {
  kind: "telemetry";
  packets: TelemetryPacket[];
  bytes: number;
  publicationIdentity?: string;
}

interface ComparisonCacheEntry {
  kind: "comparison";
  body?: string;
  alignmentIndex?: ComparisonAlignmentIndex;
  bytes: number;
  idA: number;
  idB: number;
}
interface AlignedTelemetryCacheEntry {
  kind: "aligned";
  body?: string;
  alignmentIndex?: LapSetAlignmentIndex;
  bytes: number;
  ids: number[];
}

interface SliceCacheEntry {
  kind: "slice";
  packets: TelemetryPacket[];
  bytes: number;
  publicationIdentity: string;
  lapId: number;
}

type CacheEntry = TelemetryCacheEntry | ComparisonCacheEntry | AlignedTelemetryCacheEntry | SliceCacheEntry;

const telemetryCache = new Map<string, CacheEntry>();
let cacheMaxBytes = DEFAULT_CACHE_MAX_BYTES;
let cacheBytesUsed = 0;

function lapKey(id: number): string {
  return `lap:${id}`;
}

function comparisonKey(idA: number, idB: number): string {
  return `comparison:${idA}:${idB}`;
}

function estimateBytes(packets: TelemetryPacket[]): number {
  if (packets.length === 0) return 0;
  const sample = packets[0] as TelemetryPacket & { f1?: unknown; acc?: unknown };
  const per = sample.f1 ? BYTES_PER_PACKET_F1 : sample.acc ? BYTES_PER_PACKET_ACC : BYTES_PER_PACKET_BASE;
  return packets.length * per;
}

function touch(key: string, entry: CacheEntry): void {
  telemetryCache.delete(key);
  telemetryCache.set(key, entry);
}

function replaceCacheEntry(key: string, entry: CacheEntry): void {
  const existing = telemetryCache.get(key);
  if (existing) {
    cacheBytesUsed -= existing.bytes;
    telemetryCache.delete(key);
  }
  telemetryCache.set(key, entry);
  cacheBytesUsed += entry.bytes;
  evictUntilWithinBudget();
}

export function cacheGet(id: number, publicationIdentity?: string): TelemetryPacket[] | undefined {
  const key = lapKey(id);
  const entry = telemetryCache.get(key);
  if (entry?.kind !== "telemetry") return undefined;
  if (publicationIdentity !== undefined && entry.publicationIdentity !== publicationIdentity) {
    cacheDelete(id);
    return undefined;
  }
  touch(key, entry);
  return entry.packets;
}

export function cacheSet(id: number, packets: TelemetryPacket[], publicationIdentity?: string): void {
  replaceCacheEntry(lapKey(id), { kind: "telemetry", packets, bytes: estimateBytes(packets), publicationIdentity });
}
const COMPANION_IDENTITY = "\0companion:";

/** Cache identity of an LMU lap whose opponents were joined from the companion file. */
export function companionPublicationIdentity(publicationIdentity: string, companionRevision: string | undefined): string {
  return `${publicationIdentity}${COMPANION_IDENTITY}${companionRevision}`;
}

/** The whole lap if it is cached for this recording, with or without opponents. Leaves other cached versions alone. */
export function publishedLapCacheGet(id: number, publicationIdentity: string): { packets: TelemetryPacket[]; hasCompanion: boolean } | undefined {
  const key = lapKey(id);
  const entry = telemetryCache.get(key);
  if (entry?.kind !== "telemetry" || entry.publicationIdentity === undefined) return undefined;
  const hasCompanion = entry.publicationIdentity.startsWith(`${publicationIdentity}${COMPANION_IDENTITY}`);
  if (!hasCompanion && entry.publicationIdentity !== publicationIdentity) return undefined;
  touch(key, entry);
  return { packets: entry.packets, hasCompanion };
}

function sliceKey(lapId: number, slice: number): string {
  return `slice:${lapId}:${slice}`;
}

export function sliceCacheGet(lapId: number, slice: number, publicationIdentity: string): TelemetryPacket[] | undefined {
  const key = sliceKey(lapId, slice);
  const entry = telemetryCache.get(key);
  if (entry?.kind !== "slice" || entry.publicationIdentity !== publicationIdentity) return undefined;
  touch(key, entry);
  return entry.packets;
}

export function sliceCacheSet(lapId: number, slice: number, packets: TelemetryPacket[], publicationIdentity: string): void {
  replaceCacheEntry(sliceKey(lapId, slice), { kind: "slice", packets, bytes: estimateBytes(packets), publicationIdentity, lapId });
}

function comparisonEntryBytes(body: string | undefined, alignmentIndex: ComparisonAlignmentIndex | undefined): number {
  return (body === undefined ? 0 : Buffer.byteLength(body, "utf8"))
    + (alignmentIndex === undefined ? 0 : 8 * (alignmentIndex.distancesA.length + alignmentIndex.distancesB.length));
}

function replaceComparisonEntry(
  idA: number,
  idB: number,
  fields: { body?: string; alignmentIndex?: ComparisonAlignmentIndex },
): void {
  const key = comparisonKey(idA, idB);
  const existing = telemetryCache.get(key);
  if (existing?.kind === "comparison") {
    cacheBytesUsed -= existing.bytes;
  }
  const body = fields.body ?? (existing?.kind === "comparison" ? existing.body : undefined);
  const alignmentIndex = fields.alignmentIndex ?? (existing?.kind === "comparison" ? existing.alignmentIndex : undefined);
  const bytes = comparisonEntryBytes(body, alignmentIndex);
  telemetryCache.delete(key);
  telemetryCache.set(key, { kind: "comparison", body, alignmentIndex, bytes, idA, idB });
  cacheBytesUsed += bytes;
  evictUntilWithinBudget();
}

export function comparisonCacheGet(idA: number, idB: number): string | undefined {
  const key = comparisonKey(idA, idB);
  const entry = telemetryCache.get(key);
  if (entry?.kind !== "comparison" || entry.body === undefined) return undefined;
  touch(key, entry);
  return entry.body;
}

export function comparisonCacheSet(idA: number, idB: number, body: string): void {
  replaceComparisonEntry(idA, idB, { body });
}

export function comparisonAlignmentIndexCacheGet(idA: number, idB: number): ComparisonAlignmentIndex | undefined {
  const key = comparisonKey(idA, idB);
  const entry = telemetryCache.get(key);
  if (entry?.kind !== "comparison" || entry.alignmentIndex === undefined) return undefined;
  touch(key, entry);
  return entry.alignmentIndex;
}

export function comparisonAlignmentIndexCacheSet(idA: number, idB: number, index: ComparisonAlignmentIndex): void {
  replaceComparisonEntry(idA, idB, { alignmentIndex: index });
}


function alignedKey(ids: readonly number[]): string { return `aligned:${ids.join(",")}`; }
function alignedBytes(body: string | undefined, index: LapSetAlignmentIndex | undefined): number {
  return (body ? Buffer.byteLength(body, "utf8") : 0) + (index ? [...index.distancesByLapId.values()].reduce((sum, values) => sum + values.length * 8, 0) : 0);
}
export function alignedTelemetryCacheGet(ids: readonly number[]): string | undefined {
  const entry = telemetryCache.get(alignedKey(ids));
  if (entry?.kind !== "aligned" || entry.body === undefined) return undefined;
  touch(alignedKey(ids), entry); return entry.body;
}
export function alignedTelemetryCacheSet(ids: readonly number[], body: string): void {
  const key = alignedKey(ids); const existing = telemetryCache.get(key);
  if (existing) cacheBytesUsed -= existing.bytes;
  const alignmentIndex = existing?.kind === "aligned" ? existing.alignmentIndex : undefined;
  const entry: AlignedTelemetryCacheEntry = { kind: "aligned", body, alignmentIndex, bytes: alignedBytes(body, alignmentIndex), ids: [...ids] };
  telemetryCache.set(key, entry); cacheBytesUsed += entry.bytes; evictUntilWithinBudget();
}
export function lapSetAlignmentIndexCacheGet(ids: readonly number[]): LapSetAlignmentIndex | undefined {
  const entry = telemetryCache.get(alignedKey(ids));
  if (entry?.kind !== "aligned" || !entry.alignmentIndex) return undefined;
  touch(alignedKey(ids), entry); return entry.alignmentIndex;
}
export function lapSetAlignmentIndexCacheSet(ids: readonly number[], alignmentIndex: LapSetAlignmentIndex): void {
  const key = alignedKey(ids); const existing = telemetryCache.get(key);
  if (existing) cacheBytesUsed -= existing.bytes;
  const body = existing?.kind === "aligned" ? existing.body : undefined;
  const entry: AlignedTelemetryCacheEntry = { kind: "aligned", body, alignmentIndex, bytes: alignedBytes(body, alignmentIndex), ids: [...ids] };
  telemetryCache.set(key, entry); cacheBytesUsed += entry.bytes; evictUntilWithinBudget();
}
const lapCacheInvalidationListeners = new Set<(id: number) => void>();

/** Called after every `cacheDelete`, so other threads holding their own cache copy can evict the same lap. */
export function onLapCacheInvalidated(listener: (id: number) => void): () => void {
  lapCacheInvalidationListeners.add(listener);
  return () => { lapCacheInvalidationListeners.delete(listener); };
}

export function cacheDelete(id: number): boolean {
  for (const listener of lapCacheInvalidationListeners) listener(id);
  let deleted = false;
  const key = lapKey(id);
  const lapEntry = telemetryCache.get(key);
  if (lapEntry) {
    cacheBytesUsed -= lapEntry.bytes;
    telemetryCache.delete(key);
    deleted = true;
  }
  for (const [entryKey, entry] of telemetryCache) {
    if ((entry.kind === "comparison" && (entry.idA === id || entry.idB === id)) || (entry.kind === "aligned" && entry.ids.includes(id)) ||
        (entry.kind === "slice" && entry.lapId === id)) {
      cacheBytesUsed -= entry.bytes;
      telemetryCache.delete(entryKey);
      deleted = true;
    }
  }
  return deleted;
}

function evictUntilWithinBudget(): void {
  while (cacheBytesUsed > cacheMaxBytes && telemetryCache.size > 0) {
    const oldest = telemetryCache.keys().next().value;
    if (oldest === undefined) break;
    const entry = telemetryCache.get(oldest);
    if (!entry) break;
    cacheBytesUsed -= entry.bytes;
    telemetryCache.delete(oldest);
  }
}

export function setCacheMaxBytes(bytes: number): void {
  cacheMaxBytes = Math.max(0, Math.floor(bytes));
  evictUntilWithinBudget();
}

export function getCacheStats(): { bytesUsed: number; maxBytes: number; entries: number } {
  return { bytesUsed: cacheBytesUsed, maxBytes: cacheMaxBytes, entries: telemetryCache.size };
}
export const _telemetryCacheForTest = {
  get: cacheGet,
  set: cacheSet,
  delete: cacheDelete,
  comparisonGet: comparisonCacheGet,
  comparisonSet: comparisonCacheSet,
  comparisonAlignmentIndexGet: comparisonAlignmentIndexCacheGet,
  comparisonAlignmentIndexSet: comparisonAlignmentIndexCacheSet,
  clear: () => {
    telemetryCache.clear();
    cacheBytesUsed = 0;
  },
  size: () => telemetryCache.size,
  bytesUsed: () => cacheBytesUsed,
  maxBytes: () => cacheMaxBytes,
  setMaxBytes: setCacheMaxBytes,
  resetMaxBytes: () => {
    cacheMaxBytes = DEFAULT_CACHE_MAX_BYTES;
  },
  keys: () => Array.from(telemetryCache.keys()).filter((key) => key.startsWith("lap:")).map((key) => Number(key.slice(4))),
  comparisonKeys: () => Array.from(telemetryCache.keys()).filter((key) => key.startsWith("comparison:")),
  estimateBytes,
};

/**
 * Re-parse raw UDP frames from a session .bin file for a specific lap.
 * Frame 0 is a meta frame (magic-prefixed); lap frames start at rawByteOffset.
 */

interface LapParseErrorDetails {
  rawFile: string;
  rawByteOffset: number;
  rawFrameCount: number;
  fileSize: number;
  framesParsed: number;
  reason: "offset-past-eof" | "truncated-frame" | "truncated-meta" | "no-packets-parsed";
}

export class LapParseError extends Error {
  readonly details: LapParseErrorDetails;

  constructor(message: string, details: LapParseErrorDetails) {
    super(message);
    this.name = "LapParseError";
    this.details = details;
  }
}

// Decompressed session-file buffer cache. Every lap fetch used to re-read AND
// re-gunzip the whole session raw file; a stint of N laps then paid N full

/** Compatibility hook for callers that clear replay source caches. */
export function clearRawFileCacheForTest(): void { clearSessionCaptureCache(); }

type ReplayGame = ReturnType<typeof getServerGame>;
function packetIndexForOffset(gameId: GameId, offset: number, encoding: "packet-index" | "legacy-bin-byte-offset"): number {
  return encoding === "legacy-bin-byte-offset" ? legacyMotecOffsetToPacketIndex(gameId, offset) : offset;
}

function freshReplayPacket(packet: TelemetryPacket): TelemetryPacket {
  return cloneSessionPacket(packet);
}


function normalizeReplayPacket(packet: TelemetryPacket, game: ReplayGame): void {
  normalizeTelemetryPacket(packet, game.suspensionTravelRangeMm);
}

type FinishTiming = Pick<TelemetryPacket, "LastLap" | "CurrentLap" | "LapNumber">;

/** Shared replay/export rule: following frames are context only when they expose a delayed finish. */
function isDelayedFinishContext(last: FinishTiming, trailing: FinishTiming): boolean {
  const finishTime = trailing.LastLap ?? 0;
  const boundaryAdvanced = (trailing.LapNumber ?? 0) > (last.LapNumber ?? 0);
  return !(finishTime <= (last.CurrentLap ?? 0) || (finishTime === last.LastLap && !boundaryAdvanced));
}

/** True for a packet after a lap that ends it, with or without telling its time. */
export function finishesLap(last: FinishTiming, trailing: FinishTiming): boolean {
  return (trailing.LapNumber ?? 0) > (last.LapNumber ?? 0) || isDelayedFinishContext(last, trailing);
}

interface TrailingRecord<P> {
  /** The lap's last frame, when a lost packet left it open until the next lap's first record closed it. */
  own: P | null;
  /** What tells the lap time. */
  finish: P | null;
}

/** Sorts what the first record after a lap gives: the frame it closed and the frame it opened, as far as received. */
export function splitTrailingRecord<P extends FinishTiming>(last: FinishTiming | null | undefined, closed: P | null, open: P | null): TrailingRecord<P> {
  if (!closed) return { own: null, finish: open };
  const closedEndsLap = last && open && !finishesLap(last, closed) && finishesLap(closed, open);
  return closedEndsLap ? { own: closed, finish: open } : { own: null, finish: closed };
}

export function appendDelayedFinishPacket(packets: TelemetryPacket[], trailing: TelemetryPacket | null, game: ReplayGame): void {
  const last = packets[packets.length - 1];
  if (!game.appendsDelayedFinishFrame || !trailing || !last) return;

  const finishTime = trailing.LastLap ?? 0;
  if (!isDelayedFinishContext(last, trailing)) return;
  const appended = cloneSessionPacket(trailing);
  appended.CurrentLap = finishTime;
  appended.LapNumber = last.LapNumber;
  appended.DistanceTraveled = Math.max(trailing.DistanceTraveled, last.DistanceTraveled);
  packets.push(appended);
}

export function trimRunningStartPackets(packets: TelemetryPacket[], game: ReplayGame): void {
  // Frames carried past the line before the clock reset belong to the lap; they are not a running start.
  if (rebaseLegacyTimestamps(packets)) return;
  const start = runningStartPacketIndex(packets, game.lapPolicy?.isRunningStart);
  if (start > 0) {
    packets.copyWithin(0, start);
    packets.length -= start;
  }
}


/** Lap-level rules, applied once to all packets of a lap. Returns how many running-start packets were removed. */
export function finishLapPackets(packets: TelemetryPacket[], trailing: TelemetryPacket | null, game: ReplayGame): { trimmedPackets: number } {
  const decodedPackets = packets.length;
  trimRunningStartPackets(packets, game);
  const trimmedPackets = decodedPackets - packets.length;
  appendDelayedFinishPacket(packets, trailing, game);
  return { trimmedPackets };
}

function replayCanonicalLap(
  sourcePackets: TelemetryPacket[],
  start: number,
  frameCount: number,
  game: ReplayGame,
): TelemetryPacket[] {
  const packets = sourcePackets
    .slice(start, start + frameCount)
    .map(freshReplayPacket);
  for (const packet of packets) normalizeReplayPacket(packet, game);

  const trailingSource = sourcePackets[start + frameCount];
  const trailing = trailingSource ? freshReplayPacket(trailingSource) : null;
  if (trailing) normalizeReplayPacket(trailing, game);
  trimRunningStartPackets(packets, game);
  appendDelayedFinishPacket(packets, trailing, game);
  return packets;
}

/** Return stored raw input path for race-result provenance hashing. */
export async function getSessionRawFile(sessionId: number, gameId: GameId): Promise<string | null> {
  const session = await db
    .select({ rawFile: sessions.rawFile })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.gameId, gameId)))
    .get();
  return session?.rawFile ?? null;
}

/**
 * Stream every parsed packet from a completed session, including the session
 * tail where authoritative finish packets may arrive after the final lap.
 */
export async function getSessionTelemetry(sessionId: number, gameId: GameId): Promise<TelemetryPacket[]> {
  return (await getSessionTelemetryReplaySource(sessionId, gameId)).packets;
}
export interface SessionTelemetryReplaySource {
  packets: TelemetryPacket[];
  sourceProfile: LiveEngineerReplaySourceProfileV1;
}

/** Replay of packets that carry no Broadcast records, such as an imported log. */
function packetOnlyReplay(packets: TelemetryPacket[], segmentCount: number): SessionReplay {
  return {
    packets, segmentCount, validBroadcastRecords: 0, malformedBroadcastRecords: 0, missingBroadcastFrame: false,
    capturedClockFrames: 0, skippedMalformedFrames: 0,
  };
}

async function replaySession(source: SessionCaptureSource): Promise<SessionReplay> {
  const loaded = await loadSessionSource(source);
  const game = getServerGame(source.gameId);
  if (loaded.kind === "packets") {
    const packets: TelemetryPacket[] = [];
    for (const sourcePacket of loaded.packets) {
      const packet = freshReplayPacket(sourcePacket);
      normalizeReplayPacket(packet, game);
      packets.push(packet);
    }
    return packetOnlyReplay(packets, 1);
  }
  const decoder = new SessionReplayDecoder(game, source.gameId);
  for (const record of iterateSessionCaptureRecords(loaded.buffer)) decoder.accept(record);
  return decoder;
}

export async function getSessionTelemetryReplaySource(sessionId: number, gameId: GameId): Promise<SessionTelemetryReplaySource> {
  const session = await db.select({
    rawFile: sessions.rawFile, source: sessions.source, gameId: sessions.gameId,
    carId: sessions.carId, trackId: sessions.trackId, captureFormatVersion: sessions.captureFormatVersion,
  }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.gameId, gameId))).get();
  const rawFile = session?.rawFile ?? "";
  const replay = session && rawFile
    ? await replaySession({
      rawFile, source: session.source, gameId,
      carId: session.carId, trackId: session.trackId, captureFormatVersion: session.captureFormatVersion,
    })
    : packetOnlyReplay([], 0);
  return { packets: replay.packets, sourceProfile: describeReplaySource(gameId, rawFile, replay) };
}

export async function* iterateSessionTelemetry(sessionId: number, gameId: GameId): AsyncGenerator<TelemetryPacket> {
  const session = await db.select({
    rawFile: sessions.rawFile, source: sessions.source, gameId: sessions.gameId,
    carId: sessions.carId, trackId: sessions.trackId, captureFormatVersion: sessions.captureFormatVersion,
  }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.gameId, gameId))).get();
  if (!session?.rawFile) return;
  const source = {
    rawFile: session.rawFile, source: session.source, gameId: session.gameId as GameId,
    carId: session.carId, trackId: session.trackId, captureFormatVersion: session.captureFormatVersion,
  };
  if (session.rawFile.toLowerCase().endsWith(".ibt")) {
    const game = getServerGame(gameId);
    for await (const packet of iterateImportedPackets(source)) {
      normalizeReplayPacket(packet, game);
      yield packet;
    }
    return;
  }
  if (session.rawFile.endsWith(".motec.zip")) {
    const loaded = await loadSessionSource(source);
    if (loaded.kind !== "packets") throw new Error("Expected canonical packet source");
    const serverGame = getServerGame(gameId);
    for (const original of loaded.packets) {
      const packet = freshReplayPacket(original);
      normalizeReplayPacket(packet, serverGame);
      yield packet;
    }
    return;
  }
  const serverGame = getServerGame(gameId);
  let state: unknown = serverGame.createParserState?.() ?? null;
  let inContext = false;
  for await (const record of iterateSessionCaptureRecordsFromSource(source)) {
    if (record.kind === "segment-boundary") {
      state = serverGame.createParserState?.() ?? null;
      inContext = false;
      continue;
    }
if (record.kind === "segment-context") { inContext = true; continue; }
    if (record.kind === "segment-context-end") { inContext = false; continue; }
    if (record.kind === "parser-bootstrap") {
      state = restoreParserBootstrap(serverGame, gameId, state, record, "replay");
      inContext = false;
      continue;
    }
    if (record.kind !== "frame") continue;
    let packet: TelemetryPacket | null;
    try {
      countFullPacketMaterialized();
      packet = serverGame.tryParse(record.frame, state);
      if (packet) {
        applyReplayTime(packet, record.frameTimeMs);
        normalizeReplayPacket(packet, serverGame);
      }
    } catch {
      continue;
    }
    if (packet && !inContext) yield packet;
  }
}
function applyReplayTime(packet: TelemetryPacket, frameTimeMs?: number) {
  applyFrameTime(packet, frameTimeMs);
  // Legacy Kunos frames have no recorder clock; wall time measures decoding, not driving.
  if (frameTimeMs === undefined && (packet.gameId === "acc" || packet.gameId === "ac-evo") && Number.isFinite(packet.CurrentLap) && packet.CurrentLap >= 0) {
    packet.TimestampMS = packet.CurrentLap * 1000;
  }
}
export function parseReplayFrame(frame: Buffer, serverGame: ReturnType<typeof getServerGame>, state: unknown, frameTimeMs?: number): TelemetryPacket | null {
  try {
    countFullPacketMaterialized();
    const packet = serverGame.tryParse(frame, state);
    if (packet) {
      applyReplayTime(packet, frameTimeMs);
      normalizeReplayPacket(packet, serverGame);
    }
    return packet;
  } catch { return null; }
}

function openReplayFrame(game: ReplayGame, state: unknown, frameTimeMs: number | undefined): TelemetryPacket | null {
  const packet = game.openFrameSnapshot?.(state) ?? null;
  if (packet) {
    applyReplayTime(packet, frameTimeMs);
    normalizeReplayPacket(packet, game);
  }
  return packet;
}

function restoreLapParser(game: ReplayGame, state: unknown, record: Extract<SessionCaptureRecord, { kind: "parser-bootstrap" }>): unknown {
  if (record.gameId !== game.id || record.formatVersion !== PARSER_BOOTSTRAP_VERSION || !game.restoreParserCheckpoint) {
    throw new Error(`Parser checkpoint restore unavailable for ${game.id}`);
  }
  return game.restoreParserCheckpoint(state, record.payload);
}

type LapFrameObserver = (offset: number, packet: TelemetryPacket | null) => void;

interface LapFrameDecoderOptions {
  game: ReplayGame;
  rawFile: string;
  fileSize: number;
  rawByteOffset: number;
  rawFrameCount: number;
  parserState: unknown;
  /** Called for every frame of the lap, but not for context around it. */
  onFrame?: LapFrameObserver;
}

/** Record rules of a lap load. Whole laps and single slices both go through it, so they cannot differ. */
export class LapFrameDecoder {
  readonly packets: TelemetryPacket[] = [];
  /** First frame after the lap, which can carry a delayed finish. */
  trailing: TelemetryPacket | null = null;
  framesRead = 0;
  /** The lap and the frame after it have been read. */
  complete = false;
  parserState: unknown;
  private readonly options: LapFrameDecoderOptions;
  private fileSize: number;
  private inContext = false;
  private found = false;

  constructor(options: LapFrameDecoderOptions) {
    this.options = options;
    this.fileSize = options.fileSize;
    this.parserState = options.parserState;
  }

  accept(record: SessionCaptureRecord): void {
    const { game } = this.options;
    if (record.kind === "segment-boundary") {
      this.parserState = game.createParserState?.() ?? null;
      this.inContext = false;
    } else if (record.kind === "parser-bootstrap") {
      this.parserState = restoreLapParser(game, this.parserState, record);
      this.inContext = false;
    } else if (record.kind === "segment-context") {
      this.inContext = true;
    } else if (record.kind === "segment-context-end") {
      this.inContext = false;
    } else if (record.kind === "frame") {
      this.acceptFrame(record);
    }
  }

  private acceptFrame({ offset, prefixOffset, frame, frameTimeMs }: Extract<SessionCaptureRecord, { kind: "frame" }>): void {
    const { game, rawByteOffset, rawFrameCount, onFrame } = this.options;
    this.fileSize = Math.max(this.fileSize, offset + (frameTimeMs === undefined ? 4 : 12) + frame.length);
    if (!this.found) {
      if (offset < rawByteOffset) {
        this.primeFrame(frame, frameTimeMs);
        return;
      }
      if (offset !== rawByteOffset && prefixOffset !== rawByteOffset) {
        throw this.error(`Lap raw byte offset ${rawByteOffset} is not aligned to a capture frame in ${this.options.rawFile}`, "truncated-frame", 0);
      }
      this.found = true;
    }
    const packet = parseReplayFrame(frame, game, this.parserState, frameTimeMs);
    if (this.framesRead < rawFrameCount) {
      if (packet) this.packets.push(packet);
      this.framesRead++;
      onFrame?.(offset, packet);
    } else {
      const { own, finish } = splitTrailingRecord(this.packets.at(-1), packet, openReplayFrame(game, this.parserState, frameTimeMs));
      if (own) this.packets.push(own);
      this.trailing = finish;
      this.complete = true;
    }
  }

  private primeFrame(frame: Buffer, frameTimeMs: number | undefined): void {
    const { game } = this.options;
    if (this.parserState == null) return;
    if (this.inContext) {
      parseReplayFrame(frame, game, this.parserState, frameTimeMs);
    } else if (game.primeParserState) {
      try { countParserStatePrime(); game.primeParserState(frame, this.parserState); } catch {}
    }
  }

  assertWholeLap(): void {
    const { game, rawFile, rawByteOffset, rawFrameCount } = this.options;
    if (!this.found && rawByteOffset >= this.fileSize) {
      throw this.error(`Lap raw byte offset ${rawByteOffset} is past EOF (file is ${this.fileSize} bytes) in ${rawFile}`, "offset-past-eof", 0);
    }
    if (!this.found || this.framesRead < rawFrameCount) {
      throw this.error(`Capture ended before ${rawFrameCount} lap frames were read`, "truncated-frame", this.packets.length);
    }
    if (this.packets.length === 0 && rawFrameCount > 0) {
      throw this.error(`Parsed ${rawFrameCount} frames but produced 0 telemetry packets (gameId=${game.id})`, "no-packets-parsed", 0);
    }
  }

  private error(message: string, reason: LapParseErrorDetails["reason"], framesParsed: number): LapParseError {
    const { rawFile, rawByteOffset, rawFrameCount } = this.options;
    return new LapParseError(message, { rawFile, rawByteOffset, rawFrameCount, fileSize: this.fileSize, framesParsed, reason });
  }
}

/** Decodes a lap's frames without the lap-level rules of `finishLapPackets`. */
export async function decodeLapFrameWindow(
  source: SessionCaptureSource,
  rawByteOffset: number,
  rawFrameCount: number,
  onFrame?: LapFrameObserver,
): Promise<{ packets: TelemetryPacket[]; trailing: TelemetryPacket | null }> {
  const game = getServerGame(source.gameId);
  const parserState: unknown = game.createParserState?.() ?? null;
  const fileSize = source.rawFile.endsWith(".gz") ? 0 : Bun.file(source.rawFile).size;
  const decoder = new LapFrameDecoder({ game, rawFile: source.rawFile, fileSize, rawByteOffset, rawFrameCount, parserState, onFrame });
  // Stateless parsers discard every frame before the window, so manifest chunks wholly before it need not be read.
  const fromOffset = parserState === null && !game.restoreParserCheckpoint ? rawByteOffset : undefined;
  for await (const record of iterateSessionCaptureRecordsFromSource(source, { strict: source.artifact !== undefined, fromOffset })) {
    // Drain the selected member to EOF so CRC/size validation completes before returning.
    if (decoder.complete) continue;
    decoder.accept(record);
    if (decoder.complete && !source.artifact) break;
  }
  decoder.assertWholeLap();
  return { packets: decoder.packets, trailing: decoder.trailing };
}

async function parseRawLapFramesFromSource(source: SessionCaptureSource, rawByteOffset: number, rawFrameCount: number): Promise<TelemetryPacket[]> {
  const { packets, trailing } = await decodeLapFrameWindow(source, rawByteOffset, rawFrameCount);
  finishLapPackets(packets, trailing, getServerGame(source.gameId));
  return packets;
}

export async function parseRawLapFrames(source: SessionCaptureSource, rawByteOffset: number, rawFrameCount: number): Promise<TelemetryPacket[]> {
  if (source.rawFile.toLowerCase().endsWith(".ibt")) {
    const game = getServerGame(source.gameId);
    const packets: TelemetryPacket[] = [];
    let trailing: TelemetryPacket | null = null;
    for await (const packet of iterateImportedPackets(source, { offset: rawByteOffset, count: rawFrameCount + 1 })) {
      normalizeReplayPacket(packet, game);
      if (packets.length === rawFrameCount) trailing = packet;
      else packets.push(packet);
    }
    trimRunningStartPackets(packets, game);
    appendDelayedFinishPacket(packets, trailing, game);
    return packets;
  }
  if (!source.rawFile.endsWith(".motec.zip")) {
    return parseRawLapFramesFromSource(source, rawByteOffset, rawFrameCount);
  }
  const loaded = await loadSessionSource(source);
  if (loaded.kind !== "packets") throw new Error("Expected canonical packet source");
  const start = packetIndexForOffset(source.gameId, rawByteOffset, loaded.offsetEncoding);
  return replayCanonicalLap(
    loaded.packets,
    start,
    rawFrameCount,
    getServerGame(source.gameId),
  );
}
export function parseRawLapFramesFromBuffer(buf: Buffer, rawByteOffset: number, rawFrameCount: number, gameId: GameId, rawFile = "<preloaded capture>"): TelemetryPacket[] {
  const serverGame = getServerGame(gameId);
  const state = serverGame.createParserState?.() ?? null;
  const fileSize = buf.length;
  if (rawByteOffset >= fileSize) {
    throw new LapParseError(`Lap raw byte offset ${rawByteOffset} is past EOF (file is ${fileSize} bytes) in ${rawFile}`, {
      rawFile, rawByteOffset, rawFrameCount, fileSize, framesParsed: 0, reason: "offset-past-eof",
    });
  }

  const frameIndex = indexCaptureFrames(buf);
  const startRecord = frameIndex.byOffset.get(rawByteOffset);
  const warmupRecords = startRecord
    ? frameIndex.records.slice(0, startRecord.frameIndex)
    : frameIndex.records.filter((record) => record.offset < rawByteOffset);
  if (state != null) for (const record of warmupRecords) {
    const prefix = readFramePrefix(buf, record.offset);
    if (!prefix) continue;
    const wBuf = buf.subarray(record.offset + prefix.prefixBytes, record.offset + prefix.prefixBytes + prefix.length);
    try {
      countParserStatePrime();
      serverGame.primeParserState(wBuf, state);
    } catch { /* warmup best-effort */ }
  }
  if (!startRecord) {
    throw new LapParseError(`Lap raw byte offset ${rawByteOffset} is not aligned to a capture frame in ${rawFile}`, {
      rawFile, rawByteOffset, rawFrameCount, fileSize, framesParsed: 0, reason: "truncated-frame",
    });
  }
  const packets: TelemetryPacket[] = [];
  let framesRead = 0;
  for (let i = startRecord.frameIndex; i < frameIndex.records.length && framesRead <= rawFrameCount; i++) {
    const record = frameIndex.records[i]!;
    const prefix = readFramePrefix(buf, record.offset);
    const packet = parseReplayFrame(record.frame, serverGame, state, prefix?.frameTimeMs);
    if (framesRead === rawFrameCount) {
      const { own, finish } = splitTrailingRecord(packets.at(-1), packet, openReplayFrame(serverGame, state, prefix?.frameTimeMs));
      if (own) packets.push(own);
      appendDelayedFinishPacket(packets, finish, serverGame);
    } else if (packet) {
      packets.push(packet);
    }
    framesRead++;
  }
  if (framesRead < rawFrameCount) {
    throw new LapParseError(`Capture ended before ${rawFrameCount} lap frames were read`, {
      rawFile, rawByteOffset, rawFrameCount, fileSize, framesParsed: packets.length, reason: "truncated-frame",
    });
  }
  if (packets.length === 0 && rawFrameCount > 0) {
    throw new LapParseError(`Parsed ${rawFrameCount} frames but produced 0 telemetry packets (gameId=${gameId})`, {
      rawFile, rawByteOffset, rawFrameCount, fileSize, framesParsed: 0, reason: "no-packets-parsed",
    });
  }
  trimRunningStartPackets(packets, serverGame);
  return packets;
}

/** Test-only export so integration tests can drive parseRawLapFrames directly. */

export interface LapReplaySource {
  id: number;
  sessionId: number;
  createdAt: string;
  gameId: GameId;
  source: string | null;
  rawFile: string | null;
  carId: string;
  trackId: string;
  rawByteOffset: number | null;
  rawFrameCount: number | null;
  captureManifestFile?: string | null;
  captureLayoutVersion?: number | null;
  captureArchiveFile?: string | null;
  captureChunkId?: string | null;
  captureFormatVersion: number | null;
  versionIdentity?: TelemetryVersionIdentity;
}

/** Storage provenance needed to wrap resolver-backed replay frames. */

export async function getLapReplaySource(id: number): Promise<LapReplaySource | null> {
  const row = await db
    .select({
      id: laps.id,
      sessionId: laps.sessionId,
      createdAt: laps.createdAt,
      gameId: sessions.gameId,
      rawFile: sessions.rawFile,
      source: sessions.source,
      carId: sessions.carId,
      trackId: sessions.trackId,
      rawByteOffset: laps.rawByteOffset,
      rawFrameCount: laps.rawFrameCount,
      captureManifestFile: sessions.captureManifestFile,
      captureArchiveFile: sessions.captureArchiveFile,
      captureLayoutVersion: sessions.captureLayoutVersion,
      captureChunkId: laps.captureChunkId,
      captureFormatVersion: sessions.captureFormatVersion,
      ...lapVersionSelection,
    })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(eq(laps.id, id))
    .get();
  if (!row) return null;
  const hasVersionIdentity =
    row.catalogVersion != null && row.catalogHash != null && row.catalogSchemaVersion != null && row.parserVersion != null && row.resolverVersion != null && row.derivationVersion != null;
  return {
    id: row.id,
    sessionId: row.sessionId,
    createdAt: row.createdAt,
    gameId: row.gameId as GameId,
    rawFile: row.rawFile,
    source: row.source,
    carId: row.carId,
    trackId: row.trackId,
    rawByteOffset: row.rawByteOffset,
    rawFrameCount: row.rawFrameCount,
    captureManifestFile: row.captureManifestFile,
    captureArchiveFile: row.captureArchiveFile,
    captureLayoutVersion: row.captureLayoutVersion,
    captureChunkId: row.captureChunkId,
    captureFormatVersion: row.captureFormatVersion,
    versionIdentity: hasVersionIdentity
      ? {
          catalogVersion: row.catalogVersion!,
          catalogHash: row.catalogHash!,
          catalogSchemaVersion: row.catalogSchemaVersion!,
          parserVersion: row.parserVersion!,
          resolverVersion: row.resolverVersion!,
          derivationVersion: row.derivationVersion!,
        }
      : undefined,
  };
}

/**
 * Current rows replay from the raw session capture first. Historical rows and
 * failed raw reads replay from their retained gzip CSV blob when available.
 */

export const parseRawLapFramesForTest = parseRawLapFrames;

/** Test-only export so integration tests can drive the batch decoder directly. */

export const parseSessionLapsBatchedForTest = parseSessionLapsBatched;

type LapFrameRange = { id: number; rawByteOffset: number; rawFrameCount: number };
interface ActiveLap {
  id: number;
  packets: TelemetryPacket[];
  /** Index of the first frame after the lap. */
  end: number;
}

/** Slices one forward pass over a session's records into the packets of several laps, which may overlap. */
class SessionLapBatchDecoder {
  readonly decoded = new Map<number, TelemetryPacket[]>();
  /** A frame was read after every lap was finished or passed. */
  exhausted = false;
  private readonly game: ReplayGame;
  private readonly pending: LapFrameRange[];
  private readonly active: ActiveLap[] = [];
  private nextPending = 0;
  private frameIndex = 0;
  private parserState: unknown;
  private inContext = false;

  constructor(game: ReplayGame, laps: LapFrameRange[]) {
    this.game = game;
    this.pending = [...laps].sort((a, b) => a.rawByteOffset - b.rawByteOffset);
    this.parserState = game.createParserState?.() ?? null;
  }

  accept(record: SessionCaptureRecord): void {
    switch (record.kind) {
      case "segment-boundary":
        this.parserState = this.game.createParserState?.() ?? null;
        this.inContext = false;
        return;
      case "segment-context":
        this.inContext = true;
        return;
      case "segment-context-end":
        this.inContext = false;
        return;
      case "parser-bootstrap":
        this.parserState = restoreLapParser(this.game, this.parserState, record);
        this.inContext = false;
        return;
      case "frame": return this.acceptFrame(record);
    }
  }

  private acceptFrame({ offset, prefixOffset, frame, frameTimeMs }: Extract<SessionCaptureRecord, { kind: "frame" }>): void {
    this.skipLapsBefore(offset, prefixOffset);
    this.startLapsAt(offset, prefixOffset);
    this.exhausted = this.nextPending === this.pending.length && this.active.length === 0;
    if (this.exhausted) return;
    const needsPacket = this.needsPacket();
    if (needsPacket || this.parserState != null) {
      this.distribute(this.decodeFrame(frame, frameTimeMs, needsPacket), frameTimeMs);
      this.collectFinishedLaps();
    }
    this.frameIndex++;
  }

  private skipLapsBefore(offset: number, prefixOffset: number | undefined): void {
    while (this.nextPending < this.pending.length) {
      const start = this.pending[this.nextPending]!.rawByteOffset;
      if (start >= offset || start === prefixOffset) return;
      this.nextPending++;
    }
  }

  private startLapsAt(offset: number, prefixOffset: number | undefined): void {
    while (this.nextPending < this.pending.length) {
      const { id, rawByteOffset, rawFrameCount } = this.pending[this.nextPending]!;
      if (rawByteOffset !== prefixOffset && rawByteOffset !== offset) return;
      this.nextPending++;
      this.active.push({ id, packets: [], end: this.frameIndex + rawFrameCount });
    }
  }

  private needsPacket(): boolean {
    for (const lap of this.active) if (this.frameIndex <= lap.end) return true;
    return false;
  }

  private decodeFrame(frame: Buffer, frameTimeMs: number | undefined, needsPacket: boolean): TelemetryPacket | null {
    try {
      if (this.game.id === "iracing" && isIRacingSessionFrame(frame)) this.parserState = this.game.createParserState?.() ?? null;
      if (needsPacket) return parseReplayFrame(frame, this.game, this.parserState, frameTimeMs);
      countParserStatePrime();
      this.game.primeParserState(frame, this.parserState);
    } catch { /* malformed frame */ }
    return null;
  }

  private distribute(packet: TelemetryPacket | null, frameTimeMs: number | undefined): void {
    let packetClaimed = false;
    for (const lap of this.active) {
      if (this.frameIndex === lap.end) {
        const { own, finish } = splitTrailingRecord(lap.packets.at(-1), packet, openReplayFrame(this.game, this.parserState, frameTimeMs));
        if (own) {
          lap.packets.push(packetClaimed ? cloneSessionPacket(own) : own);
          packetClaimed = true;
        }
        finishLapPackets(lap.packets, finish, this.game);
      }
      if (this.frameIndex >= lap.end || !packet || this.inContext) continue;
      // Overlapping laps rebase carried timestamps in place, so each lap needs its own copy.
      lap.packets.push(packetClaimed ? cloneSessionPacket(packet) : packet);
      packetClaimed = true;
    }
  }

  private collectFinishedLaps(): void {
    for (let index = this.active.length - 1; index >= 0; index--) {
      const lap = this.active[index]!;
      if (this.frameIndex < lap.end) continue;
      this.store(lap);
      this.active.splice(index, 1);
    }
  }

  /** Keeps laps the recording cut short. */
  finish(): void {
    for (const lap of this.active) {
      trimRunningStartPackets(lap.packets, this.game);
      this.store(lap);
    }
  }

  private store(lap: ActiveLap): void {
    if (lap.packets.length > 0) this.decoded.set(lap.id, lap.packets);
  }
}

/** Cuts packets another reader decoded into laps, and applies the same rules as a lap load. */
export class LapPacketCollector {
  private readonly game: ReplayGame;
  private readonly deliver: (lapId: number, packets: TelemetryPacket[]) => Promise<void> | void;
  private lapId: number | null = null;
  private packets: TelemetryPacket[] = [];
  private completion: { closed: TelemetryPacket | null; open: TelemetryPacket | null } | null = null;

  constructor(game: ReplayGame, deliver: (lapId: number, packets: TelemetryPacket[]) => Promise<void> | void) {
    this.game = game;
    this.deliver = deliver;
  }

  start(lapId: number): void {
    this.lapId = lapId;
    this.packets = [];
  }

  /** The other reader keeps using its packet, so the lap gets a copy. */
  add(packet: TelemetryPacket): void {
    this.packets.push(this.copy(packet));
  }

  /** The first frame a recording kept after its last lap. */
  setCompletion(closed: TelemetryPacket | null, open: TelemetryPacket | null): void {
    this.completion = { closed: closed && this.copy(closed), open: open && this.copy(open) };
  }

  /** `closed` and `open` are what the frame after the lap gave, or null when the recording has none. */
  async finish(closed: TelemetryPacket | null, open: TelemetryPacket | null): Promise<void> {
    const { lapId, packets } = this;
    if (lapId === null) return;
    this.lapId = null;
    this.packets = [];
    const after = this.completion ?? { closed: closed && this.copy(closed), open: open && this.copy(open) };
    this.completion = null;
    const { own, finish } = splitTrailingRecord(packets.at(-1), after.closed, after.open);
    if (own) packets.push(own);
    finishLapPackets(packets, finish, this.game);
    await this.deliver(lapId, packets);
  }

  private copy(packet: TelemetryPacket): TelemetryPacket {
    const copy = cloneSessionPacket(packet);
    normalizeReplayPacket(copy, this.game);
    return copy;
  }
}

async function parseImportedLaps(source: SessionCaptureSource, laps: LapFrameRange[]): Promise<Map<number, TelemetryPacket[]>> {
  const out = new Map<number, TelemetryPacket[]>();
  for (const lap of laps) {
    const packets = await parseRawLapFrames(source, lap.rawByteOffset, lap.rawFrameCount);
    if (packets.length) out.set(lap.id, packets);
  }
  return out;
}

async function parseCanonicalLaps(source: SessionCaptureSource, laps: LapFrameRange[], game: ReplayGame): Promise<Map<number, TelemetryPacket[]>> {
  const out = new Map<number, TelemetryPacket[]>();
  const loaded = await loadSessionSource(source);
  if (loaded.kind !== "packets") throw new Error("Expected canonical packet source");
  for (const lap of laps) {
    const start = packetIndexForOffset(source.gameId, lap.rawByteOffset, loaded.offsetEncoding);
    const packets = replayCanonicalLap(loaded.packets, start, lap.rawFrameCount, game);
    if (packets.length > 0) out.set(lap.id, packets);
  }
  return out;
}

/**
 * Decode several laps of the SAME session in a single forward pass over the raw
 * file. `parseRawLapFrames` re-warms the parser state from the start of the file
 * on every call, so cold-loading N laps of a stint costs O(N²) frame parses
 * (the last lap replays every earlier lap). This walks the file once: one
 * warm-up, one parser state, each frame parsed exactly once, sliced back into
 * per-lap packet arrays. Output is byte-identical to N separate
 * parseRawLapFrames calls because the parser is deterministic given the frame
 * prefix from file start.
 *
 * Returns a Map keyed by lap id for laps it resolved. Laps whose stored offset
 * can't be located in the frame stream are omitted — caller falls back per-lap.
 */
export async function parseSessionLapsBatched(source: SessionCaptureSource, lapMetas: LapFrameRange[]): Promise<Map<number, TelemetryPacket[]>> {
  if (lapMetas.length === 0) return new Map();
  const game = getServerGame(source.gameId);
  if (source.rawFile.toLowerCase().endsWith(".ibt")) return parseImportedLaps(source, lapMetas);
  if (source.rawFile.endsWith(".motec.zip")) return parseCanonicalLaps(source, lapMetas, game);
  const decoder = new SessionLapBatchDecoder(game, lapMetas);
  for await (const record of iterateSessionCaptureRecordsFromSource(source, { strict: source.artifact !== undefined })) {
    decoder.accept(record);
    // An archive member is drained to EOF so its CRC and size are checked before returning.
    if (decoder.exhausted && !source.artifact) break;
  }
  decoder.finish();
  return decoder.decoded;
}
