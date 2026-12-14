import { eq, and } from "drizzle-orm";
import { readDb as db } from "@raceiq/db";
import { sessions, laps } from "@raceiq/db/schema";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryVersionIdentity } from "@raceiq/shared/telemetry/version";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { isIRacingSessionFrame } from "@raceiq/capture-formats/iracing/source-frame";
import { normalizeTelemetryPacket } from "@raceiq/telemetry-core/telemetry/normalization";
import type { LapSetAlignmentIndex } from "@raceiq/analysis-core/racing/laps/alignment/build";
import type { ComparisonAlignmentIndex } from "../lap-analysis/comparison";
import { loadSessionSource, iterateSessionCaptureRecordsFromSource, clearSessionCaptureCache, type SessionCaptureSource } from "../session-capture/source-loader";
import { iterateSessionFrameRecords } from "@raceiq/capture-formats/session/framing";
import { applyFrameTime } from "../session-capture/frame-time";
import { legacyMotecOffsetToPacketIndex } from "../motec/source-archive";
import { cloneSessionPacket, iterateImportedPackets } from "../session-capture/source-loader";
import { countFullPacketMaterialized, countParserStatePrime, countSourceFrameScanned } from "../session-capture/test-instrumentation";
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

type CacheEntry = TelemetryCacheEntry | ComparisonCacheEntry | AlignedTelemetryCacheEntry;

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
  const key = lapKey(id);
  const existing = telemetryCache.get(key);
  if (existing) {
    cacheBytesUsed -= existing.bytes;
    telemetryCache.delete(key);
  }
  const bytes = estimateBytes(packets);
  telemetryCache.set(key, { kind: "telemetry", packets, bytes, publicationIdentity });
  cacheBytesUsed += bytes;
  evictUntilWithinBudget();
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
    if ((entry.kind === "comparison" && (entry.idA === id || entry.idB === id)) || (entry.kind === "aligned" && entry.ids.includes(id))) {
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
export function isDelayedFinishContext(last: FinishTiming, trailing: FinishTiming): boolean {
  const finishTime = trailing.LastLap ?? 0;
  const boundaryAdvanced = (trailing.LapNumber ?? 0) > (last.LapNumber ?? 0);
  return !(finishTime <= (last.CurrentLap ?? 0) || (finishTime === last.LastLap && !boundaryAdvanced));
}

function appendDelayedFinishPacket(packets: TelemetryPacket[], trailing: TelemetryPacket | null, game: ReplayGame): void {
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

function trimRunningStartPackets(packets: TelemetryPacket[], game: ReplayGame): void {
  // Frames carried past the line before the clock reset belong to the lap; they are not a running start.
  if (rebaseLegacyTimestamps(packets)) return;
  const start = runningStartPacketIndex(packets, game.lapPolicy?.isRunningStart);
  if (start > 0) {
    packets.copyWithin(0, start);
    packets.length -= start;
  }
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
    if (record.kind === "segment-context") {
      inContext = true;
      continue;
    }
    if (record.kind === "segment-context-end") {
      inContext = false;
      continue;
    }
    if (record.kind === "parser-bootstrap") {
      if (record.gameId !== gameId || record.formatVersion !== PARSER_BOOTSTRAP_VERSION) {
        throw new Error("Parser bootstrap does not match replay game");
      }
      if (!serverGame.restoreParserCheckpoint) throw new Error(`Parser checkpoint restore unavailable for ${gameId}`);
      state = serverGame.restoreParserCheckpoint(state, record.payload);
      inContext = false;
      continue;
    }
    if (record.kind !== "frame") continue;
    let packet: TelemetryPacket | null;
    try {
      packet = serverGame.tryParse(record.frame, state);
      if (packet) {
        applyReplayTime(packet, record.frameTimeMs);
        normalizeReplayPacket(packet, serverGame);
      }
    } catch {
      // Match lap replay: one malformed native frame does not discard session.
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
function parseReplayFrame(frame: Buffer, serverGame: ReturnType<typeof getServerGame>, state: unknown, frameTimeMs?: number): TelemetryPacket | null {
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

async function parseRawLapFramesFromSource(
  source: SessionCaptureSource,
  rawByteOffset: number,
  rawFrameCount: number,
): Promise<TelemetryPacket[]> {
  const serverGame = getServerGame(source.gameId);
  let state: unknown = serverGame.createParserState?.() ?? null;
  let inContext = false;
  let fileSize = source.rawFile.endsWith(".gz") ? 0 : Bun.file(source.rawFile).size;
  const packets: TelemetryPacket[] = [];
  let found = false;
  let targetCount = 0;
  let trailingPacket: TelemetryPacket | null = null;
  let windowComplete = false;
  // Stateless parsers discard every frame before the window, so manifest chunks wholly before it need not be read.
  const fromOffset = state === null && !serverGame.restoreParserCheckpoint ? rawByteOffset : undefined;
  for await (const record of iterateSessionCaptureRecordsFromSource(source, { strict: source.artifact !== undefined, fromOffset })) {
    // Drain the selected member to EOF so CRC/size validation completes before returning.
    if (windowComplete) continue;
    if (record.kind === "segment-boundary") {
      state = serverGame.createParserState?.() ?? null;
      inContext = false;
      continue;
    }
    if (record.kind === "parser-bootstrap") {
      if (record.gameId !== source.gameId || record.formatVersion !== PARSER_BOOTSTRAP_VERSION ||
          !serverGame.restoreParserCheckpoint) {
        throw new Error(`Parser checkpoint restore unavailable for ${source.gameId}`);
      }
      state = serverGame.restoreParserCheckpoint(state, record.payload);
      inContext = false;
      continue;
    }
    if (record.kind === "segment-context") {
      inContext = true;
      continue;
    }
    if (record.kind === "segment-context-end") {
      inContext = false;
      continue;
    }
    const { offset, frame, frameTimeMs } = record;
    fileSize = Math.max(fileSize, offset + (frameTimeMs === undefined ? 4 : 12) + frame.length);
    if (!found) {
      if (offset < rawByteOffset) {
        if (inContext && state != null) {
          parseReplayFrame(frame, serverGame, state, frameTimeMs);
        } else if (state != null && serverGame.primeParserState) {
          try { countParserStatePrime(); serverGame.primeParserState(frame, state); } catch {}
        }
        continue;
      }
      if (offset !== rawByteOffset) {
        throw new LapParseError(`Lap raw byte offset ${rawByteOffset} is not aligned to a capture frame in ${source.rawFile}`, {
          rawFile: source.rawFile, rawByteOffset, rawFrameCount, fileSize, framesParsed: 0, reason: "truncated-frame",
        });
      }
      found = true;
    }
    const packet = parseReplayFrame(frame, serverGame, state, frameTimeMs);
    if (targetCount < rawFrameCount) {
      if (packet) packets.push(packet);
      targetCount++;
      continue;
    }
    trailingPacket = packet;
    if (!source.artifact) break;
    windowComplete = true;
  }
  if (!found || targetCount < rawFrameCount) {
    if (!found && rawByteOffset >= fileSize) {
      throw new LapParseError(`Lap raw byte offset ${rawByteOffset} is past EOF (file is ${fileSize} bytes) in ${source.rawFile}`, {
        rawFile: source.rawFile, rawByteOffset, rawFrameCount, fileSize, framesParsed: 0, reason: "offset-past-eof",
      });
    }
    throw new LapParseError(`Capture ended before ${rawFrameCount} lap frames were read`, {
      rawFile: source.rawFile, rawByteOffset, rawFrameCount, fileSize, framesParsed: packets.length, reason: "truncated-frame",
    });
  }
  if (packets.length === 0 && rawFrameCount > 0) {
    throw new LapParseError(`Parsed ${rawFrameCount} frames but produced 0 telemetry packets (gameId=${source.gameId})`, {
      rawFile: source.rawFile, rawByteOffset, rawFrameCount, fileSize, framesParsed: 0, reason: "no-packets-parsed",
    });
  }
  trimRunningStartPackets(packets, serverGame);
  appendDelayedFinishPacket(packets, trailingPacket, serverGame);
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

  const packets: TelemetryPacket[] = [];
  let found = false;
  let targetCount = 0;
  let trailingPacket: TelemetryPacket | null = null;
  for (const { offset, frame, frameTimeMs } of iterateSessionFrameRecords(buf, state == null ? rawByteOffset : undefined)) {
    if (!found) {
      if (offset < rawByteOffset) {
        if (state != null && serverGame.primeParserState) {
          try { countParserStatePrime(); serverGame.primeParserState(frame, state); } catch {}
        }
        continue;
      }
      if (offset !== rawByteOffset) {
        throw new LapParseError(`Lap raw byte offset ${rawByteOffset} is not aligned to a capture frame in ${rawFile}`, {
          rawFile, rawByteOffset, rawFrameCount, fileSize, framesParsed: 0, reason: "truncated-frame",
        });
      }
      found = true;
    }
    const packet = parseReplayFrame(frame, serverGame, state, frameTimeMs);
    if (targetCount < rawFrameCount) {
      if (packet) packets.push(packet);
      targetCount++;
      continue;
    }
    trailingPacket = packet;
    break;
  }
  if (!found || targetCount < rawFrameCount) {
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
  appendDelayedFinishPacket(packets, trailingPacket, serverGame);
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
      catalogVersion: laps.catalogVersion,
      catalogHash: laps.catalogHash,
      catalogSchemaVersion: laps.catalogSchemaVersion,
      parserVersion: laps.parserVersion,
      resolverVersion: laps.resolverVersion,
      derivationVersion: laps.derivationVersion,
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
export async function parseSessionLapsBatched(source: SessionCaptureSource, lapMetas: { id: number; rawByteOffset: number; rawFrameCount: number }[]): Promise<Map<number, TelemetryPacket[]>> {
  const out = new Map<number, TelemetryPacket[]>();
  if (lapMetas.length === 0) return out;
  const serverGame = getServerGame(source.gameId);

  if (source.rawFile.toLowerCase().endsWith(".ibt")) {
    for (const meta of lapMetas) {
      const packets = await parseRawLapFrames(source, meta.rawByteOffset, meta.rawFrameCount);
      if (packets.length) out.set(meta.id, packets);
    }
    return out;
  }
  if (source.rawFile.endsWith(".motec.zip")) {
    const loaded = await loadSessionSource(source);
    if (loaded.kind !== "packets") throw new Error("Expected canonical packet source");
    for (const meta of lapMetas) {
      const start = packetIndexForOffset(source.gameId, meta.rawByteOffset, loaded.offsetEncoding);
      const packets = replayCanonicalLap(loaded.packets, start, meta.rawFrameCount, serverGame);
      if (packets.length > 0) out.set(meta.id, packets);
    }
    return out;
  }
  let state: unknown = serverGame.createParserState?.() ?? null;
  let inContext = false;
  const metas = [...lapMetas].sort((a, b) => a.rawByteOffset - b.rawByteOffset);
  const active: Array<{ meta: (typeof lapMetas)[number]; packets: TelemetryPacket[]; end: number }> = [];
  let nextMeta = 0;
  let frameIndex = 0;
  for await (const record of iterateSessionCaptureRecordsFromSource(source, { strict: source.artifact !== undefined })) {
    if (record.kind === "segment-boundary") {
      state = serverGame.createParserState?.() ?? null;
      inContext = false;
      continue;
    }
    if (record.kind === "segment-context") {
      inContext = true;
      continue;
    }
    if (record.kind === "segment-context-end") {
      inContext = false;
      continue;
    }
    if (record.kind === "parser-bootstrap") {
      if (record.gameId !== source.gameId || record.formatVersion !== PARSER_BOOTSTRAP_VERSION ||
          !serverGame.restoreParserCheckpoint) {
        throw new Error(`Parser checkpoint restore unavailable for ${source.gameId}`);
      }
      state = serverGame.restoreParserCheckpoint(state, record.payload);
      inContext = false;
      continue;
    }
    if (record.kind !== "frame") continue;
    const { offset, frame, frameTimeMs } = record;
    countSourceFrameScanned();
    while (nextMeta < metas.length && metas[nextMeta]!.rawByteOffset < offset) nextMeta++;
    while (nextMeta < metas.length && metas[nextMeta]!.rawByteOffset === offset) {
      const meta = metas[nextMeta++]!;
      active.push({ meta, packets: [], end: frameIndex + meta.rawFrameCount });
    }
    if (nextMeta === metas.length && active.length === 0) {
      if (!source.artifact) break;
      continue;
    }
    const needsFull = active.some((lap) => frameIndex <= lap.end);
    if (!needsFull && state == null) {
      frameIndex++;
      continue;
    }
    let packet: TelemetryPacket | null = null;
    try {
      if (source.gameId === "iracing" && isIRacingSessionFrame(frame)) {
        state = serverGame.createParserState?.() ?? null;
      }
      if (needsFull) {
        packet = parseReplayFrame(frame, serverGame, state, frameTimeMs);
      } else {
        countParserStatePrime();
        serverGame.primeParserState(frame, state);
      }
    } catch { /* malformed frame */ }
    let packetClaimed = false;
    for (const lap of active) {
      if (frameIndex < lap.end) {
        if (packet && !inContext) {
          // Overlapping laps rebase carried timestamps in place, so each lap needs its own copy.
          lap.packets.push(packetClaimed ? cloneSessionPacket(packet) : packet);
          packetClaimed = true;
        }
      } else if (frameIndex === lap.end) {
        trimRunningStartPackets(lap.packets, serverGame);
        appendDelayedFinishPacket(lap.packets, packet, serverGame);
      }
    }
    for (let index = active.length - 1; index >= 0; index--) {
      const lap = active[index]!;
      if (frameIndex >= lap.end) {
        if (lap.packets.length > 0) out.set(lap.meta.id, lap.packets);
        active.splice(index, 1);
      }
    }
    frameIndex++;
  }
  for (const lap of active) {
    trimRunningStartPackets(lap.packets, serverGame);
    if (lap.packets.length > 0) out.set(lap.meta.id, lap.packets);
  }
  return out;
}
