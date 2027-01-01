/**
 * Lap / session ZIP export + import.
 *
 * Native telemetry remains in source files or capture bundles, with exact lap
 * windows stored separately. IBT source sessions export their complete original
 * file. A proven full original BIN exports every source record; selected or
 * transformed lap copies retain identity without claiming full coverage.
 * Identity-bearing archives register saved windows, timing, and attribution
 * transactionally. Other members reuse the production MoTeC and IBT pipelines or
 * the normal BIN detector import, and remain unproven until their original
 * identity can actually be resolved.
 *
 * Zip layout:
 *   manifest.json                              — describes every entry
 *   <gameId>-<track>-session<id>.bin.gz        — complete source or selected lap slices
 *   <gameId>-<track>-session<id>.motec.zip     — one complete MoTeC source archive per session
 *   iracing-<track>-session<id>.ibt             — one original iRacing IBT per session
 */
import { readFile, stat } from "node:fs/promises";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@raceiq/db";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { laps as storedLaps, sessions as storedSessions } from "@raceiq/db/schema";
import { createZip, LAPS_ZIP_LIMITS, preflightZip, unzipBounded } from "@raceiq/backend-core/archive/bounded-unzip";
import type { SessionOwnership } from "@raceiq/shared/racing/sessions/types";
import { getLapsRaw } from "@raceiq/backend-core/db/lap-read-queries";
import { resolveLapCaptureArtifact } from "@raceiq/backend-core/session-capture/source-loader";
import { loadSessionCapture } from "@raceiq/backend-core/session-capture/source-loader";
import { getLiveLapCaptureSnapshot } from "@raceiq/backend-core/db/live-capture-queries";
import { resolveLiveLapCaptureArtifact } from "@raceiq/backend-core/session-capture/source-loader";
import { isLMUPartitionCompanion, isLMUPartitionPrimary, LMU_COMPANION_SHA256_VERSION } from "@raceiq/capture-formats/lmu/partition-format";
import { getLMUPartitionKey, partitionLMUSourceFrame, restoreLMUSourceFrame } from "@raceiq/capture-formats/lmu/partition";
import { decodeLmuSparseFrame, encodeLmuSparseFrame, isLmuSparseFrame, lmuSparseSourceIdentity } from "@raceiq/capture-formats/session/lmu-sparse";
import { canHandleLMUSourceFrame, LMU_SOURCE_FRAME_V2_SIZE } from "@raceiq/capture-formats/lmu/frame-header";
import { ACC_PACKED_MAGIC, ACEVO_PACKED_MAGIC } from "@raceiq/capture-formats/kunos/pack-triplet";
import { encodeKunosSparseFrame } from "@raceiq/capture-formats/session/kunos-sparse";
import { ACC_BROADCAST_CAPTURE_MAGIC } from "@raceiq/capture-formats/acc/broadcast-capture";
import { decodeGenericSparseFrame, encodeGenericSparseFrame, genericFrameIdentity, isGenericSparseFrame } from "@raceiq/capture-formats/session/generic-sparse";
import { KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import { isCatalogCarId, isCatalogTrackId } from "../games/session-identity";
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { extractMotecArchive } from "@raceiq/backend-core/motec/import-staging";
import { enqueueSessionCaptureSplit } from "@raceiq/backend-core/db/session-queries";
import { notifyOnlineSync } from "@raceiq/online/server/sync-events";
import { importMotec } from "@raceiq/backend-core/motec/import";
import { readLmuOpponentRetention } from "@raceiq/backend-core/session-capture/lmu-companion";
import {
  detectGameIdFromBuffer,
  detectGameIdFromFilename,
  importSessionBin,
} from "@raceiq/backend-core/session-capture/import-capture";
import type { ImportedLap } from "@raceiq/backend-core/session-capture/import-pipeline";
import { buildPortableCaptureIdentity, importPortableCapture, loadFullOriginalPortableCapture } from "@raceiq/backend-core/session-capture/portable-identity";
import type { PortableCaptureIdentity } from "@raceiq/capture-formats/session/framing";
import { recordedCaptureClockAnchor } from "@raceiq/backend-core/session-capture/frame-time";
import {
  META_FRAME_MAGIC,
  PARSER_BOOTSTRAP_MAGIC,
  SEGMENT_BOUNDARY_MAGIC,
  SEGMENT_CONTEXT_END_MAGIC,
  SEGMENT_CONTEXT_MAGIC,
  SEGMENT_BOUNDARY_VERSION,
  SPARSE_CAPTURE_FORMAT_VERSION,
  SPARSE_CAPTURE_FORMAT_MAGIC,
  readFramePrefix,
  encodeFrameLength,
  encodeMetaFrame,
  encodeParserBootstrapFrame,
  encodeSessionClockAnchor,
  encodeSparseCaptureFormatFrame,
  encodeSegmentBoundaryFrame,
  encodeSegmentContextEndFrame,
  encodeSegmentContextFrame,
  gzipBufferSync,
  iterateSessionCaptureRecords,
  type SessionCaptureRecord,
} from "@raceiq/capture-formats/session/framing";
import {
  createIRacingSourceDecoderState,
  decodeIRacingSourceFrame,
  IRacingSourceFrameEncoder,
  type IRacingSourceDecoderState,
  type IRacingSourceFrame,
} from "@raceiq/capture-formats/iracing/source-frame";
import { decodeStoredBytes } from "@raceiq/capture-formats/session/stored-file";
import { parseF1Header } from "@raceiq/capture-formats/f1-2025/f1-wire";
import type { GameId } from "@raceiq/shared/games/ids";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { commitStagedIbt, stageIbtUpload } from "../imports/iracing-ibt";
import {
  addOpponentContextSegments,
  encodeCompanionRecords,
  lmuAcquisitionKey,
  loadSelectedOpponent,
  loadSourceCompanions,
  opponentLapMetadata,
  type LmuCompanions,
  type SelectedOpponent,
} from "./lmu-opponent-export";
export const LAPS_ZIP_VERSION = 5;

interface ManifestLap {
  timingSource?: "native" | "derived-boundary" | null;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  /** Saved sector times; absent from archives written before they were preserved. */
  sectorTimes?: number[] | null;
  /** Empty when the source had none; absent from older archives. */
  tyreCompound?: string | null;
}

interface ManifestEntry {
  /** Session source bytes: gzip'd frame slice, MoTeC archive, or original IBT. */
  file: string;
  gameId: GameId;
  /** Source database row ID is informational, never original activity or lap identity. */
  sessionId: number;
  carId: string;
  trackId: string;
  carName: string;
  trackName: string;
  createdAt: string;
  /** Absent for other people's sessions, when no name is set, and in older archives. */
  driverName?: string;
  /** Explicit retention state; absent means legacy/unknown. */
  opponentRetention?: "retained" | "removed" | "not-recorded";
  opponentCompanionFile?: string;
  opponentLap?: {
    opponentLapId: string;
    sourceRevision: string;
    coverage: "complete" | "partial";
    frames: Array<{ captureSequence: string; frameTime: number; parserBootstrap: string | null }>;
  };
  laps: ManifestLap[];
  identity?: PortableCaptureIdentity;
}

export interface LapsZipManifest {
  version: number;
  exportedAt: string;
  entries: ManifestEntry[];
}

type RawLapRow = Awaited<ReturnType<typeof getLapsRaw>>[number];

const MANIFEST_FILE_NAME = "manifest.json";
const manifestTextEncoder = new TextEncoder();
const manifestTextDecoder = new TextDecoder();

function isValidExportedLapTiming(metadata: ManifestLap): boolean {
  return Number.isFinite(metadata.lapTime) && metadata.lapTime >= 0 && typeof metadata.isValid === "boolean"
    && (metadata.sectorTimes == null || Array.isArray(metadata.sectorTimes));
}

const SECTOR_SUM_TOLERANCE_SECONDS = 0.05;
const SECTOR_SUM_TOLERANCE_RATIO = 0.001;

function restorableSectorTimes(metadata: ManifestLap): number[] | null {
  const sectors = metadata.sectorTimes;
  if (!Array.isArray(sectors) || sectors.length === 0) return null;
  if (!sectors.every((s) => Number.isFinite(s) && s > 0)) return null;
  if (!(metadata.lapTime > 0)) return null;
  const sum = sectors.reduce((total, s) => total + s, 0);
  const tolerance = Math.max(SECTOR_SUM_TOLERANCE_SECONDS, metadata.lapTime * SECTOR_SUM_TOLERANCE_RATIO);
  return Math.abs(sum - metadata.lapTime) <= tolerance ? sectors : null;
}

async function restoreExportedSectorTimes(
  imported: readonly { lapId: number; lapNumber: number }[],
  entry: ManifestEntry | undefined,
): Promise<void> {
  if (!entry || !Array.isArray(entry.laps)) return;
  const updates: { lapId: number; sectorTimes: number[] }[] = [];
  for (const lap of imported) {
    const matches = entry.laps.filter((metadata) => metadata.lapNumber === lap.lapNumber);
    if (matches.length !== 1) continue;
    const sectorTimes = restorableSectorTimes(matches[0]!);
    if (sectorTimes) updates.push({ lapId: lap.lapId, sectorTimes });
  }
  if (updates.length === 0) return;
  await withDatabaseWrite(() => db.transaction(async (tx) => {
    for (const update of updates) {
      await tx.update(storedLaps).set({ sectorTimes: update.sectorTimes }).where(eq(storedLaps.id, update.lapId)).run();
    }
  }));
}

function parseManifestFile(files: Record<string, Uint8Array>): LapsZipManifest | null {
  const manifestBytes = files[MANIFEST_FILE_NAME];
  if (!manifestBytes) return null;
  try {
    return JSON.parse(manifestTextDecoder.decode(manifestBytes)) as LapsZipManifest;
  } catch {
    return null;
  }
}

function encodeManifestFile(manifest: LapsZipManifest): Uint8Array {
  return manifestTextEncoder.encode(JSON.stringify(manifest, null, 2));
}

/**
 * Read capture bytes from disk and decompress gzip raw files.
 * Returns null when the file is missing or unreadable.
 */
async function readCapture(row: RawLapRow): Promise<Buffer | null> {
  try {
    if (!row.rawFile) return null;
    return await loadSessionCapture({
      rawFile: row.rawFile, source: row.source ?? null, gameId: row.gameId as GameId,
      carId: row.carId, trackId: row.trackId, captureFormatVersion: row.captureFormatVersion,
    });
  } catch {
    return null;
  }
}

function captureFileName(memberName: string): string {
  const idx = memberName.lastIndexOf("/");
  return idx >= 0 ? memberName.slice(idx + 1) : memberName;
}

function fileNamesForZip(files: Record<string, Uint8Array>): string[] {
  return Object.keys(files)
    .filter((name) => !name.endsWith(".opponents.bin.gz") &&
      (name.endsWith(".bin") || name.endsWith(".bin.gz") || name.endsWith(".motec.zip") || name.toLowerCase().endsWith(".ibt")))
    .sort();
}
function hasPartitionPrimary(bytes: Buffer): boolean {
  let previousPrimary: Buffer | null = null;
  for (const record of iterateSessionCaptureRecords(bytes, undefined, { strict: true })) {
    if (record.kind === "segment-boundary") previousPrimary = null;
    if (record.kind !== "frame") continue;
    let frame = record.frame;
    if (isLmuSparseFrame(frame)) {
      if (!previousPrimary) throw new Error("Retained archive lost its LMU primary checkpoint");
      frame = decodeLmuSparseFrame(frame, previousPrimary);
    }
    if (isLMUPartitionPrimary(frame)) return true;
    previousPrimary = isLMUPartitionPrimary(frame) ? frame : null;
  }
  return false;
}
function isLegacyPlayerOnlyLmuCapture(bytes: Buffer): boolean {
  let sawFrame = false;
  let previous: Buffer | null = null;
  for (const record of iterateSessionCaptureRecords(bytes, undefined, { strict: true })) {
    if (record.kind === "segment-boundary") previous = null;
    if (record.kind !== "frame") continue;
    let frame = record.frame;
    if (isLmuSparseFrame(frame)) {
      if (!previous) return false;
      frame = decodeLmuSparseFrame(frame, previous);
    } else if (isGenericSparseFrame(frame)) {
      if (!previous) return false;
      frame = decodeGenericSparseFrame(frame, previous);
    }
    previous = frame;
    if (!canHandleLMUSourceFrame(frame)) continue;
    sawFrame = true;
    const version = frame.readUInt16LE(8);
    if (version !== 1 && version !== 4) return false;
  }
  return sawFrame;
}
function joinArchiveOpponentCompanion(primaryCapture: Buffer, companionCapture: Buffer): Buffer {
  const companions = new Map<string, { frame: Buffer; timestamp: number | undefined }>();
  for (const record of iterateSessionCaptureRecords(companionCapture, undefined, { strict: true })) {
    if (record.kind !== "frame") continue;
    if (!isLMUPartitionCompanion(record.frame)) throw new Error("Opponent companion contains a non-companion frame");
    const key = getLMUPartitionKey(record.frame);
    if (!key || companions.has(key)) throw new Error("Opponent companion contains duplicate or unidentified LMU frames");
    companions.set(key, { frame: record.frame, timestamp: record.frameTimeMs });
  }
  const parts = [encodeMetaFrame(), encodeSparseCaptureFormatFrame()];
  const associated = new Set<string>();
  let previousPrimary: Buffer | null = null;
  for (const record of iterateSessionCaptureRecords(primaryCapture, undefined, { strict: true })) {
    if (record.kind !== "frame") {
      if (record.kind === "segment-boundary") previousPrimary = null;
      parts.push(primaryCapture.subarray(record.offset, record.endOffset));
      continue;
    }
    let primary = record.frame;
    if (isLmuSparseFrame(primary)) {
      if (!previousPrimary) throw new Error("Retained archive lost its LMU primary checkpoint");
      primary = decodeLmuSparseFrame(primary, previousPrimary);
    }
    let frame = primary;
    if (isLMUPartitionPrimary(primary)) {
      let key = getLMUPartitionKey(primary);
      // Archives exported before companion v2 key their pairs by SHA-256.
      if (key && !companions.has(key)) key = getLMUPartitionKey(primary, LMU_COMPANION_SHA256_VERSION);
      const companion = key ? companions.get(key) : undefined;
      if (!companion) {
        throw new Error(`Retained archive is missing LMU opponent companion frame for partition ${key ?? "<unidentified>"}`);
      }
      if (companion.timestamp !== record.frameTimeMs) {
        throw new Error(
          `Retained archive has LMU opponent companion timestamp mismatch for partition ${key}: primary ${record.frameTimeMs}, companion ${companion.timestamp}`,
        );
      }
      if (associated.has(key!)) {
        throw new Error(`Retained archive has duplicate associated LMU primary identity for partition ${key}`);
      }
      associated.add(key!);
      frame = restoreLMUSourceFrame(primary, companion.frame, key!);
      previousPrimary = primary;
    } else {
      previousPrimary = null;
    }
    parts.push(encodeFrameLength(frame.length, record.frameTimeMs), frame);
  }
  if (associated.size !== companions.size) throw new Error("Opponent companion contains unassociated LMU frames");
  return Buffer.concat(parts);
}

function parseCaptureGameId(
  memberName: string,
  bytes: Buffer,
  manifestGame: ReadonlyMap<string, GameId>,
): GameId | null {
  const gameId = (
    detectGameIdFromBuffer(bytes) ??
    manifestGame.get(memberName) ??
    detectGameIdFromFilename(captureFileName(memberName))
  );
  return gameId && KNOWN_GAME_IDS.includes(gameId) ? gameId : null;
}
interface MissingMotecIdentity {
  file: string;
  gameId: GameId | null;
  carId: string | null;
  trackId: string | null;
  unsupported: boolean;
}

interface LapsZipDetection {
  isRaceIqArchive: boolean;
  captureCount: number;
  gameIds: GameId[];
  missingMotecIdentities: MissingMotecIdentity[];
}

/** Inspect archive contents without importing any captures. */
export async function detectLapsZip(zipData: Uint8Array): Promise<LapsZipDetection> {
  const files = await unzipBounded(zipData, LAPS_ZIP_LIMITS);
  const names = fileNamesForZip(files);
  const manifest = parseManifestFile(files);
  const manifestEntries = new Map((manifest?.entries ?? []).map((entry) => [entry.file, entry]));
  const manifestGame = new Map<string, GameId>();
  for (const entry of manifest?.entries ?? []) manifestGame.set(entry.file, entry.gameId);
  const gameIds = [...new Set(names.map((name) => parseCaptureGameId(name, Buffer.from(files[name]), manifestGame)).filter((gameId): gameId is GameId => gameId != null))];
  const missingMotecIdentities = names.flatMap<MissingMotecIdentity>((file) => {
    if (!file.endsWith(".motec.zip")) return [];
    const entry = manifestEntries.get(file);
    if (!entry || !KNOWN_GAME_IDS.includes(entry.gameId)) return [{ file, gameId: null, carId: null, trackId: null, unsupported: true }];
    const carId = typeof entry.carId === "string" && isCatalogCarId(entry.gameId, entry.carId) ? entry.carId : null;
    const trackId = typeof entry.trackId === "string" && isCatalogTrackId(entry.gameId, entry.trackId) ? entry.trackId : null;
    return carId && trackId ? [] : [{ file, gameId: entry.gameId, carId, trackId, unsupported: false }];
  });
  return { isRaceIqArchive: names.length > 0, captureCount: names.length, gameIds, missingMotecIdentities };
}

function selectedLapsBySession(
  rows: ReadonlyArray<RawLapRow>,
  wantedIds: ReadonlySet<number>,
): Map<number, RawLapRow[]> {
  const map = new Map<number, RawLapRow[]>();
  for (const row of rows) {
    if (!wantedIds.has(row.id)) continue;
    const sessionRows = map.get(row.sessionId);
    if (sessionRows) sessionRows.push(row);
    else map.set(row.sessionId, [row]);
  }
  return map;
}

function usableRawLaps(rows: RawLapRow[]): RawLapRow[] {
  return rows.filter(
    (row) => row.captureLayoutVersion != null ||
      (row.rawFile && row.rawByteOffset != null && (row.rawFrameCount ?? 0) > 0),
  );
}

/**
 * Re-encode decoder state immediately before a selected iRacing lap as a full
 * session frame. Delta frames then parse identically without earlier laps.
 */
function restoreIRacingSourceState(payload: Buffer): IRacingSourceDecoderState {
  const game = getServerGame("iracing");
  if (!game.restoreParserCheckpoint) throw new Error("iRacing parser checkpoint restore unavailable");
  const restored = game.restoreParserCheckpoint(game.createParserState(), payload);
  if (typeof restored !== "object" || restored === null || !("source" in restored)) {
    throw new Error("iRacing parser checkpoint did not restore source decoder state");
  }
  const source = restored.source;
  if (typeof source !== "object" || source === null || !("session" in source) ||
      !("variables" in source) || !("values" in source)) {
    throw new Error("iRacing parser checkpoint did not restore source decoder state");
  }
  return source as IRacingSourceDecoderState;
}

function buildIRacingContextRecord(
  buf: Buffer,
  beforeOffset: number,
): Buffer | null {
  let state = createIRacingSourceDecoderState();
  const game = getServerGame("iracing");
  if (!game.restoreParserCheckpoint) throw new Error("iRacing parser checkpoint restore unavailable");
  let latest: IRacingSourceFrame | null = null;
  let latestFrameTimeMs: number | undefined;
  for (const record of iterateSessionCaptureRecords(buf)) {
    if (record.offset >= beforeOffset) break;
    if (record.kind === "parser-bootstrap") {
      if (record.gameId !== "iracing") throw new Error("Incompatible iRacing parser bootstrap");
      state = restoreIRacingSourceState(record.payload);
      latest = null;
      continue;
    }
    if (record.kind !== "frame") continue;
    const decoded = decodeIRacingSourceFrame(record.frame, state);
    if (decoded) {
      latest = decoded;
      latestFrameTimeMs = record.frameTimeMs;
    }
  }
  if (!latest) return null;
  const context = new IRacingSourceFrameEncoder().encode(latest);
  return Buffer.concat([encodeFrameLength(context.length, latestFrameTimeMs), context]);
}
function buildF1ContextRecords(
  buf: Buffer,
  beforeOffset: number,
): { bootstrap: Buffer | null; records: Buffer[] } {
  const priorRecords = [...iterateSessionCaptureRecords(buf)].filter((record) => record.offset < beforeOffset);
  const selected = priorRecords.findLast((record): record is Extract<SessionCaptureRecord, { kind: "frame" }> =>
    record.kind === "frame",
  ) ?? [...iterateSessionCaptureRecords(buf, beforeOffset)].find((record): record is Extract<SessionCaptureRecord, { kind: "frame" }> =>
    record.kind === "frame",
  );
  const sessionUID = selected ? parseF1Header(selected.frame).sessionUID : null;
  if (!sessionUID) return { bootstrap: null, records: [] };
  let bootstrap: Buffer | null = null;
  let records: Buffer[] = [];
  for (const record of priorRecords) {
    if (record.kind === "segment-boundary") {
      bootstrap = null;
      records = [];
      continue;
    }
    if (record.kind === "parser-bootstrap") {
      if (record.gameId !== "f1-2025") throw new Error("Incompatible F1 parser bootstrap");
      bootstrap = encodeParserBootstrapFrame(record.gameId, record.payload);
      records = [];
      continue;
    }
    if (record.kind !== "frame") continue;
    if (parseF1Header(record.frame).sessionUID !== sessionUID) continue;
    records.push(Buffer.concat([
      encodeFrameLength(record.frame.length, record.frameTimeMs),
      record.frame,
    ]));
  }
  return { bootstrap, records };
}
interface IRacingSegmentEnd {
  end: number;
  rolled: boolean;
  /** LapLastLapTime shown while the lap was driven. */
  staleLastLap: number | undefined;
  /** Frames after the owned lap that the segment already includes. */
  trailingFrames: Buffer[];
}
function iracingSegmentEnd(buf: Buffer, start: number, frameCount: number): IRacingSegmentEnd {
  const state = iracingDecoderStateAt(buf, start);
  let end = start;
  let seen = 0;
  let staleLastLap: number | undefined;
  const trailingFrames: Buffer[] = [];
  for (const record of iterateSessionCaptureRecords(buf, start)) {
    if (record.kind === "segment-boundary") return { end, rolled: false, staleLastLap, trailingFrames };
    if (record.kind !== "frame") continue;
    const decoded = decodeIRacingSourceFrame(record.frame, state);
    seen++;
    end = record.endOffset;
    const lastLap = decoded?.values.LapLastLapTime;
    if (seen <= frameCount && typeof lastLap === "number") staleLastLap = lastLap;
    if (seen <= frameCount) continue;
    trailingFrames.push(record.frame);
    if (publishesNewLastLap(lastLap, staleLastLap)) {
      return { end, rolled: true, staleLastLap, trailingFrames };
    }
  }
  return { end, rolled: false, staleLastLap, trailingFrames };
}

const IRACING_FINISH_SEARCH_FRAMES = 1_200;

/**
 * Live iRacing captures split at the line, but LapLastLapTime updates frames later,
 * inside the next lap's capture. Returns those next-lap frames up to the update.
 */
async function iracingNextLapFinishRecords(row: RawLapRow, own: IRacingSegmentEnd): Promise<Buffer[]> {
  if (own.rolled || own.staleLastLap === undefined || own.trailingFrames.length === 0) return [];
  const capture = await loadNextLapCapture(row);
  if (!capture?.buf) return [];
  const range = findIRacingFinishRange(capture.buf, capture.start, own.trailingFrames, own.staleLastLap);
  return range ? sparseLapRecords(capture.buf, range.start, range.end, "iracing", false) : [];
}

async function loadNextLapCapture(row: RawLapRow) {
  if (row.captureLayoutVersion == null) return null;
  const next = await db.select({ id: storedLaps.id }).from(storedLaps)
    .where(and(eq(storedLaps.sessionId, row.sessionId), eq(storedLaps.lapNumber, row.lapNumber + 1))).get();
  if (!next) return null;
  const [nextRow] = await getLapsRaw([next.id]);
  return nextRow?.captureLayoutVersion == null ? null : loadLapCapture(nextRow);
}

/** Skips the frames the lap already carries, then ends at the frame publishing a new LastLap. */
function findIRacingFinishRange(buf: Buffer, start: number, carried: Buffer[], staleLastLap: number): { start: number; end: number } | null {
  const state = iracingDecoderStateAt(buf, start);
  let index = 0;
  let extensionStart: number | null = null;
  for (const record of iterateSessionCaptureRecords(buf, start)) {
    if (record.kind === "segment-boundary") return null;
    if (record.kind !== "frame") continue;
    const decoded = decodeIRacingSourceFrame(record.frame, state);
    const carriedFrame = carried[index++];
    if (carriedFrame) {
      if (!record.frame.equals(carriedFrame)) return null;
      continue;
    }
    if (index - carried.length > IRACING_FINISH_SEARCH_FRAMES) return null;
    extensionStart ??= record.offset;
    if (publishesNewLastLap(decoded?.values.LapLastLapTime, staleLastLap)) return { start: extensionStart, end: record.endOffset };
  }
  return null;
}

/** iRacing republishes float times; treat sub-0.1ms differences as the same LastLap. */
function publishesNewLastLap(lastLap: unknown, staleLastLap: number | undefined): boolean {
  return typeof lastLap === "number" && lastLap > 0 && staleLastLap !== undefined && Math.abs(lastLap - staleLastLap) > 0.000_1;
}

function iracingDecoderStateAt(buf: Buffer, offset: number): IRacingSourceDecoderState {
  let state = createIRacingSourceDecoderState();
  for (const record of iterateSessionCaptureRecords(buf)) {
    if (record.offset >= offset) break;
    if (record.kind === "segment-boundary") state = createIRacingSourceDecoderState();
    else if (record.kind === "parser-bootstrap") state = restoreIRacingSourceState(record.payload);
    else if (record.kind === "frame") decodeIRacingSourceFrame(record.frame, state);
  }
  return state;
}

/** Finish-timing context to append after a published iRacing lap capture exported on its own. */
export async function iracingLapFinishContext(row: RawLapRow, buf: Buffer, start: number, frameCount: number): Promise<Buffer[]> {
  const records = await iracingNextLapFinishRecords(row, iracingSegmentEnd(buf, start, frameCount));
  return contextBlock(records);
}

function contextBlock(records: Buffer[]): Buffer[] {
  return records.length > 0 ? [encodeSegmentContextFrame(), ...records, encodeSegmentContextEndFrame()] : [];
}

function parserBootstrapBefore(buf: Buffer, start: number, gameId: string): Buffer | null {
  let parserBootstrap: Buffer | null = null;
  for (const record of iterateSessionCaptureRecords(buf)) {
    if (record.offset >= start) break;
    if (record.kind === "segment-boundary") parserBootstrap = null;
    if (record.kind === "parser-bootstrap") {
      if (record.gameId !== gameId) throw new Error("Parser bootstrap does not match archive game");
      parserBootstrap = encodeParserBootstrapFrame(record.gameId, record.payload);
    }
  }
  return parserBootstrap;
}

async function loadLapCapture(row: RawLapRow): Promise<{ buf: Buffer | null; start: number; frameCount: number; trailingContextFrameCount: number }> {
  const identity = { source: null, gameId: row.gameId as GameId, carId: row.carId, trackId: row.trackId };
  if (row.captureLayoutVersion === 3) {
    const live = await getLiveLapCaptureSnapshot(row.sessionId, row.id);
    if (!live) throw new Error(`Live lap capture member for lap ${row.id} is not committed`);
    const artifact = resolveLiveLapCaptureArtifact(live.archivePath, live.snapshot);
    return {
      buf: await loadSessionCapture({ ...identity, rawFile: artifact.path, artifact: artifact.artifact }),
      start: artifact.chunk.ownedFrameByteOffset!, frameCount: artifact.chunk.ownedFrameCount!,
      trailingContextFrameCount: artifact.chunk.trailingContextFrameCount ?? 0,
    };
  }
  if (row.captureLayoutVersion === 1 || row.captureLayoutVersion === 2) {
    const artifact = await resolveLapCaptureArtifact(row.captureManifestFile!, row.captureChunkId!, row.id, row);
    return {
      buf: await loadSessionCapture({ ...identity, rawFile: artifact.path, artifact: artifact.artifact }),
      start: artifact.chunk.ownedFrameByteOffset!, frameCount: artifact.chunk.ownedFrameCount!,
      trailingContextFrameCount: artifact.chunk.trailingContextFrameCount ?? 0,
    };
  }
  return { buf: await readCapture(row), start: row.rawByteOffset!, frameCount: row.rawFrameCount!, trailingContextFrameCount: 0 };
}
function buildParserContextRecords(buf: Buffer, beforeOffset: number): Buffer[] {
  const context: Buffer[] = [];
  for (const record of iterateSessionCaptureRecords(buf)) {
    if (record.offset >= beforeOffset) break;
    if (record.kind === "segment-boundary" || record.kind === "parser-bootstrap") {
      context.length = 0;
    } else if (record.kind === "frame") {
      context.push(Buffer.concat([encodeFrameLength(record.frame.length, record.frameTimeMs), record.frame]));
    } else if ("bytes" in record) {
      context.push(record.bytes);
    }
  }
  return context;
}



function firstFrameOffsetAcrossContext(buf: Buffer, offset: number): number | null {
  let at = offset;
  while (at + 4 <= buf.length) {
    if (buf.readUInt32LE(at) === META_FRAME_MAGIC) {
      if (at + 8 > buf.length) return null;
      const size = buf.readUInt32LE(at + 4);
      const payloadEnd = at + 8 + size;
      if (size > 16 * 1024 * 1024 || payloadEnd > buf.length) return null;
      if (size === 8) {
        const magic = buf.readUInt32LE(at + 8);
        const version = buf.readUInt32LE(at + 12);
        if (magic === SEGMENT_BOUNDARY_MAGIC && version === SEGMENT_BOUNDARY_VERSION) return null;
        if (magic !== SEGMENT_CONTEXT_MAGIC && magic !== SEGMENT_CONTEXT_END_MAGIC &&
            !(magic === SPARSE_CAPTURE_FORMAT_MAGIC && version === SPARSE_CAPTURE_FORMAT_VERSION)) return null;
      } else if (size === 4 && at === 0) {
        at = payloadEnd;
        continue;
      } else if (size >= 4 && buf.readUInt32LE(at + 8) === PARSER_BOOTSTRAP_MAGIC) return null;
      else if (size < 4 || buf.readUInt32LE(at + 8) !== ACC_BROADCAST_CAPTURE_MAGIC) return null;
      at = payloadEnd;
      continue;
    }
    const prefix = readFramePrefix(buf, at);
    if (!prefix || prefix.length === 0 || at + prefix.prefixBytes + prefix.length > buf.length) return null;
    return at;
  }
  return null;
}
/** Games whose exported frames are delta-encoded; other games keep their source records. */
const SPARSE_FRAME_ENCODERS: Partial<Record<GameId, (frame: Buffer, previous: Buffer, backDistance: number) => Buffer>> = {
  lmu: encodeLmuSparseFrame,
  acc: encodeKunosSparseFrame,
  "ac-evo": encodeKunosSparseFrame,
  "fm-2023": encodeGenericSparseFrame,
  "f1-2025": encodeGenericSparseFrame,
  iracing: encodeGenericSparseFrame,
  ams2: encodeGenericSparseFrame,
  raceroom: encodeGenericSparseFrame,
};

function packedKunosIdentity(frame: Buffer, magic: number): number | null {
  return frame.length >= 4 && frame.readUInt32LE(0) === magic ? frame.length : null;
}

/** A frame can be a delta of the previous one only when both have the same identity; null is always stored whole. */
function sparseFrameIdentity(gameId: GameId, frame: Buffer): string | number | null {
  switch (gameId) {
    case "lmu": return lmuSparseSourceIdentity(frame);
    case "acc": return packedKunosIdentity(frame, ACC_PACKED_MAGIC);
    case "ac-evo": return packedKunosIdentity(frame, ACEVO_PACKED_MAGIC);
    case "fm-2023":
    case "f1-2025":
    case "iracing":
    case "ams2":
    case "raceroom": return genericFrameIdentity(frame);
    default: return null;
  }
}

const SPARSE_CHECKPOINT_INTERVAL_FRAMES = 128;

/** Re-encode lap frames with segment-local checkpoints and source identities. */
function sparseLapRecords(
  buf: Buffer,
  start: number,
  end: number,
  gameId: GameId,
  includeFormatMarker: boolean,
  companions?: LmuCompanions,
  emittedLmuIdentities?: Set<string>,
): Buffer[] {
  const parts: Buffer[] = [];
  const encodeSparse = SPARSE_FRAME_ENCODERS[gameId];
  let previous: Buffer | null = null;
  let previousIdentity: string | number | null = null;
  let checkpoint = 0;
  let outputOffset = 0;
  let emitted = 0;
  const firstFrameOffset = firstFrameOffsetAcrossContext(buf, start);
  if (firstFrameOffset === null) return parts;
  if (firstFrameOffset > start) {
    parts.push(buf.subarray(start, firstFrameOffset));
    outputOffset += firstFrameOffset - start;
  }
  for (const record of iterateSessionCaptureRecords(buf, firstFrameOffset)) {
    if (record.offset >= end) break;
    if ("bytes" in record) {
      parts.push(record.bytes);
      outputOffset += record.bytes.length;
      continue;
    }
    if (record.kind !== "frame") continue;
    const isLmuSource = gameId === "lmu" && record.frame.length >= LMU_SOURCE_FRAME_V2_SIZE &&
      canHandleLMUSourceFrame(record.frame);
    const partition = isLmuSource ? partitionLMUSourceFrame(record.frame) : null;
    const frameSource = partition?.primary ?? record.frame;
    const identity = sparseFrameIdentity(gameId, frameSource);
    if (emittedLmuIdentities && gameId === "lmu" && identity !== null) {
      const acquisitionKey = lmuAcquisitionKey(frameSource);
      if (acquisitionKey && emittedLmuIdentities.has(acquisitionKey)) {
        previous = null;
        continue;
      }
      if (acquisitionKey) emittedLmuIdentities.add(acquisitionKey);
    }
    if (companions && partition?.companion) {
      const key = getLMUPartitionKey(frameSource);
      if (key) companions.set(key, { frame: partition.companion, timestamp: record.frameTimeMs });
    }
    let frame = frameSource;
    const checkpointDue = emitted % SPARSE_CHECKPOINT_INTERVAL_FRAMES === 0;
    if (encodeSparse && previous && identity !== null && identity === previousIdentity && !checkpointDue) {
      const sparse = encodeSparse(frameSource, previous, outputOffset - checkpoint);
      if (sparse.length < frameSource.length) frame = sparse;
    }
    if (frame === frameSource) checkpoint = outputOffset;
    const prefix = encodeFrameLength(frame.length, record.frameTimeMs);
    parts.push(prefix, frame);
    outputOffset += prefix.length + frame.length;
    if (includeFormatMarker && emitted === 0) {
      const marker = encodeSparseCaptureFormatFrame();
      parts.push(marker);
      outputOffset += marker.length;
    }
    previous = identity === null ? null : frameSource;
    previousIdentity = identity;
    emitted++;
  }
  return parts;
}
function advanceLapFramesAcrossContext(buf: Buffer, offset: number, count: number): number {
  const firstFrameOffset = firstFrameOffsetAcrossContext(buf, offset);
  if (firstFrameOffset === null) return offset;
  let advanced = 0;
  let end = offset;
  for (const record of iterateSessionCaptureRecords(buf, firstFrameOffset)) {
    if (record.kind === "segment-boundary" || record.kind === "parser-bootstrap") break;
    if (record.kind !== "frame") continue;
    end = record.endOffset;
    if (++advanced === count) break;
  }
  return end;
}
function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

interface SessionExport {
  /** Zip members in archive order. */
  members: Record<string, Uint8Array>;
  entry: ManifestEntry;
}

function assertExportableCaptureLayout(row: RawLapRow): void {
  const version = row.captureLayoutVersion;
  if (version == null || version === 3) return;
  if (version !== 1 && version !== 2) throw new Error(`Unsupported capture layout version ${version} for lap ${row.id}`);
  if (!row.captureManifestFile || !row.captureChunkId || (version === 2 && !row.captureArchiveFile)) {
    throw new Error(`Published capture layout for lap ${row.id} has incomplete capture references`);
  }
}

function describeSessionSource(row: RawLapRow, extension: ".ibt" | ".motec.zip" | ".bin.gz"): Omit<ManifestEntry, "laps"> {
  const gameId = row.gameId as GameId;
  const carId = row.carId ?? "";
  const trackId = row.trackId ?? "";
  const trackName = resolveTrackName(trackId, gameId);
  const carName = resolveCarName(carId, gameId);
  return {
    file: `${gameId}-${slugify(trackName) || `track${trackId}`}-session${row.sessionId}${extension}`,
    gameId, sessionId: row.sessionId, carId, trackId, carName, trackName, createdAt: row.createdAt,
  };
}

function withDriverName(entry: ManifestEntry, row: RawLapRow, driverName: string): ManifestEntry {
  return driverName && row.sessionOwnership === "mine" ? { ...entry, driverName } : entry;
}

function manifestLaps(rows: RawLapRow[]): ManifestLap[] {
  return rows.map((r) => ({ lapNumber: r.lapNumber, lapTime: r.lapTime, isValid: r.isValid, timingSource: r.timingSource, sectorTimes: r.sectorTimes, tyreCompound: r.tyreCompound }));
}

async function exportIbtSession(rows: RawLapRow[], allRows: RawLapRow[], wanted: ReadonlySet<number>): Promise<SessionExport> {
  const first = rows[0]!;
  if (rows.some((row) => row.gameId !== "iracing" || row.captureLayoutVersion != null)) {
    throw new Error("IBT source archives require original iRacing recordings without published BIN layouts");
  }
  if (allRows.some((row) => row.sessionId === first.sessionId && !wanted.has(row.id))) {
    throw new Error("Select all laps in the session to export the original IBT recording");
  }
  if (!first.rawFile) throw new Error("Original IBT source is missing");
  if ((await stat(first.rawFile)).size > LAPS_ZIP_LIMITS.maxEntryBytes) {
    throw new Error("IBT recording exceeds the ZIP entry size limit");
  }
  const sourceBytes = await readFile(first.rawFile);
  const source = describeSessionSource(first, ".ibt");
  const sourceLaps = rows.sort((a, b) => a.lapNumber - b.lapNumber);
  return { members: { [source.file]: sourceBytes }, entry: { ...source, laps: manifestLaps(sourceLaps) } };
}

/** A MoTeC archive holds the whole session, so its entry lists every lap, not only the selected ones. */
async function exportMotecSession(sessionId: number, allRows: RawLapRow[]): Promise<SessionExport> {
  const sessionRows = allRows.filter((row) => row.sessionId === sessionId);
  const first = sessionRows[0]!;
  let sourceBytes: Buffer | null;
  try {
    sourceBytes = first.rawFile ? await readFile(first.rawFile) : null;
  } catch {
    sourceBytes = null;
  }
  if (!sourceBytes || sourceBytes.byteLength === 0) throw new Error("MoTeC source archive is missing on disk");
  const source = describeSessionSource(first, ".motec.zip");
  const sourceLaps = sessionRows.sort((a, b) => a.lapNumber - b.lapNumber);
  return { members: { [source.file]: sourceBytes }, entry: { ...source, laps: manifestLaps(sourceLaps) } };
}

/** Records the parser needs before the lap so it decodes without the session's earlier laps. */
function parserStateBefore(buf: Buffer, start: number, gameId: string): Buffer[] {
  const bootstrap = parserBootstrapBefore(buf, start, gameId);
  if (gameId === "f1-2025") {
    const f1 = buildF1ContextRecords(buf, start);
    return parserStateRecords(f1.bootstrap, f1.records);
  }
  if (gameId === "iracing" && !bootstrap) {
    const sourceFrame = buildIRacingContextRecord(buf, start);
    return sourceFrame ? [sourceFrame] : [];
  }
  const needsPriorFrames = gameId === "ac-evo" || gameId === "acc" || gameId === "iracing";
  return parserStateRecords(bootstrap, needsPriorFrames ? buildParserContextRecords(buf, start) : []);
}

function parserStateRecords(bootstrap: Buffer | null, context: Buffer[]): Buffer[] {
  return bootstrap ? [bootstrap, ...contextBlock(context)] : contextBlock(context);
}

/** Frames after the lap that complete it. Only published layouts record the count; otherwise look for one such frame. */
function trailingFrameCount(row: RawLapRow, allRows: RawLapRow[], recordedCount: number, buf: Buffer, ownedEnd: number): number {
  if (row.captureLayoutVersion != null) return recordedCount;
  const hasTrailingFrame =
    allRows.some((candidate) => candidate.sessionId === row.sessionId && candidate.rawByteOffset === ownedEnd) ||
    getServerGame(row.gameId as GameId).appendsDelayedFinishFrame ||
    advanceLapFramesAcrossContext(buf, ownedEnd, 1) > ownedEnd;
  return hasTrailingFrame ? 1 : 0;
}

type ClockAnchor = NonNullable<ReturnType<typeof recordedCaptureClockAnchor>>;

interface LapSegments {
  segments: Buffer[];
  /** Where each lap starts, counted from the first segment. */
  windows: { lapId: number; rawByteOffset: number; rawFrameCount: number }[];
  clockAnchor: ClockAnchor | null;
}

function sourceClockAnchorBefore(buf: Buffer, start: number, known: ClockAnchor | null): ClockAnchor | null {
  let anchor = known;
  for (const record of iterateSessionCaptureRecords(buf)) {
    if (record.offset >= start) break;
    if (record.kind !== "clock-anchor") continue;
    if (anchor && anchor.utcTimeMs - anchor.frameTimeMs !== record.utcTimeMs - record.frameTimeMs) {
      throw new Error("Archive source clock mapping changed");
    }
    anchor ??= { frameTimeMs: record.frameTimeMs, utcTimeMs: record.utcTimeMs };
  }
  return anchor;
}

function byteLengthOf(parts: readonly Buffer[]): number {
  return parts.reduce((total, part) => total + part.length, 0);
}

/** One independently decodable segment per lap; laps without a readable capture are left out. */
async function buildLapSegments(
  rows: RawLapRow[],
  allRows: RawLapRow[],
  companions: LmuCompanions,
  emittedLmuIdentities: Set<string> | undefined,
): Promise<LapSegments> {
  const segments: Buffer[] = [];
  const windows: LapSegments["windows"] = [];
  const clockRow = await db.select({ anchor: storedSessions.captureClockAnchorJson }).from(storedSessions).where(eq(storedSessions.id, rows[0]!.sessionId)).get();
  let clockAnchor = recordedCaptureClockAnchor(clockRow?.anchor);
  let segmentStart = 0;
  let ownedRecordCount = 0;
  for (const row of rows) {
    const gameId = row.gameId as GameId;
    const capture = await loadLapCapture(row);
    const { buf, start, frameCount } = capture;
    if (!buf || start >= buf.length) continue;
    clockAnchor = sourceClockAnchorBefore(buf, start, clockAnchor);
    const parserState = parserStateBefore(buf, start, gameId);
    const ownedEnd = advanceLapFramesAcrossContext(buf, start, frameCount);
    const trailingCount = trailingFrameCount(row, allRows, capture.trailingContextFrameCount, buf, ownedEnd);
    const iracingEnd = gameId === "iracing" ? iracingSegmentEnd(buf, start, frameCount) : null;
    const end = iracingEnd ? iracingEnd.end : advanceLapFramesAcrossContext(buf, start, frameCount + trailingCount);
    const trailingContext = end > ownedEnd
      ? sparseLapRecords(buf, ownedEnd, end, gameId, false, companions, emittedLmuIdentities)
      : [];
    if (iracingEnd) trailingContext.push(...await iracingNextLapFinishRecords(row, iracingEnd));
    const ownedRecords = SPARSE_FRAME_ENCODERS[gameId]
      ? sparseLapRecords(buf, start, ownedEnd, gameId, ownedRecordCount === 0, companions, emittedLmuIdentities)
      : [buf.subarray(start, ownedEnd)];
    ownedRecordCount += ownedRecords.length;
    const leading = [encodeSegmentBoundaryFrame(), ...parserState];
    const segment = Buffer.concat([...leading, ...ownedRecords, ...contextBlock(trailingContext)]);
    windows.push({ lapId: row.id, rawByteOffset: segmentStart + byteLengthOf(leading), rawFrameCount: frameCount });
    segments.push(segment);
    segmentStart += segment.length;
  }
  return { segments, windows, clockAnchor };
}

function lmuSourceFile(row: RawLapRow): string | null {
  if (row.gameId !== "lmu" || !row.rawFile) return null;
  return row.captureManifestFile ?? row.rawFile;
}

type SessionSource = ReturnType<typeof describeSessionSource>;

/** Reads what the recording retains of its opponents, and collects their companion frames when it retains them. */
async function loadOpponentRetention(
  row: RawLapRow, source: SessionSource, slice: Buffer, companions: LmuCompanions,
): Promise<ManifestEntry["opponentRetention"]> {
  const rawFile = lmuSourceFile(row);
  if (rawFile === null) return undefined;
  const retention = await readLmuOpponentRetention(rawFile);
  if (retention.opponentAvailability === "incomplete" && isLegacyPlayerOnlyLmuCapture(slice)) return "not-recorded";
  if (retention.opponentRetention === "retained") {
    await loadSourceCompanions(slice, { rawFile, source: row.source ?? null, carId: source.carId, trackId: source.trackId }, companions);
  }
  return retention.opponentRetention;
}

/** The session's opponent companion as a ZIP member, and the manifest fields that describe it. */
async function exportOpponentCompanion(
  row: RawLapRow, source: SessionSource, slice: Buffer, companions: LmuCompanions,
): Promise<{ members: SessionExport["members"]; entry: Pick<ManifestEntry, "opponentRetention" | "opponentCompanionFile"> }> {
  const opponentRetention = await loadOpponentRetention(row, source, slice, companions);
  const companionRecords = encodeCompanionRecords(slice, companions);
  if (opponentRetention === "retained" && hasPartitionPrimary(slice) && companionRecords.length === 0) {
    throw new Error("Retained LMU source could not produce a complete archive companion");
  }
  const entry = opponentRetention ? { opponentRetention } : {};
  if (companionRecords.length === 0) return { members: {}, entry };
  const opponentCompanionFile = `${source.gameId}-${slugify(source.trackName)}-session${source.sessionId}.opponents.bin.gz`;
  const companionBytes = gzipBufferSync(Buffer.concat([encodeMetaFrame(), encodeSparseCaptureFormatFrame(), ...companionRecords]));
  return {
    members: { [opponentCompanionFile]: companionBytes },
    entry: { ...entry, opponentCompanionFile, opponentRetention: "retained" },
  };
}

/** A complete original with every native record, including what lies between laps; null when it cannot be proven. */
async function exportOriginalSession(usable: RawLapRow[], allRows: RawLapRow[]): Promise<SessionExport | null> {
  const first = usable[0]!;
  const { sessionId } = first;
  if (usable.length !== allRows.filter((row) => row.sessionId === sessionId).length) return null;
  const original = await loadFullOriginalPortableCapture(sessionId);
  if (!original) return null;
  const windows = usable.map((row) => {
    const window = original.windows.get(row.id);
    if (!window) throw new Error("Complete original is missing a lap source window");
    return { lapId: row.id, ...window };
  });
  const source = describeSessionSource(first, ".bin.gz");
  return {
    members: { [source.file]: gzipBufferSync(original.bytes) },
    entry: { ...source, laps: manifestLaps(usable), identity: await buildPortableCaptureIdentity(sessionId, original.bytes, windows) },
  };
}

/** Export the selected frame windows of a BIN session; null when none has a readable capture. */
async function exportCaptureSession(
  rows: RawLapRow[],
  allRows: RawLapRow[],
  opponent: SelectedOpponent | null,
): Promise<SessionExport | null> {
  const usable = usableRawLaps(rows).sort((a, b) => (a.rawByteOffset ?? 0) - (b.rawByteOffset ?? 0));
  if (usable.length === 0) return null;
  const first = usable[0]!;
  const original = opponent ? null : await exportOriginalSession(usable, allRows);
  if (original) return original;
  const companions: LmuCompanions = new Map();
  const { segments, windows, clockAnchor } = await buildLapSegments(usable, allRows, companions, opponent ? new Set() : undefined);
  if (segments.length === 0) return null;

  const source = describeSessionSource(first, ".bin.gz");
  const firstLapSegment = segments[0]!;
  if (opponent) addOpponentContextSegments(segments, opponent, companions);
  const header = [encodeMetaFrame(), ...(clockAnchor ? [encodeSessionClockAnchor(clockAnchor.frameTimeMs, clockAnchor.utcTimeMs)] : [])];
  const lapsStart = byteLengthOf(header) + byteLengthOf(segments.slice(0, segments.indexOf(firstLapSegment)));
  const slice = Buffer.concat([...header, ...segments]);
  const sourceBytes = gzipBufferSync(slice);
  const companion = await exportOpponentCompanion(first, source, slice, companions);
  return {
    members: { [source.file]: sourceBytes, ...companion.members },
    entry: {
      ...source,
      ...companion.entry,
      ...(opponent ? { opponentLap: opponentLapMetadata(opponent) } : {}),
      laps: manifestLaps(usable),
      identity: await buildPortableCaptureIdentity(first.sessionId, slice, windows.map((window) => ({ ...window, rawByteOffset: window.rawByteOffset + lapsStart }))),
    },
  };
}

/**
 * Build a zip containing selected raw lap windows grouped by session.
 * Each selected lap gets one completion trigger; boundaries reset import state.
 */
export async function buildLapsZip(
  lapIds: number[],
  options?: { opponentLap: string; opponentRevision: string },
  driverName = "",
): Promise<{ bytes: Uint8Array; manifest: LapsZipManifest }> {
  const wanted = new Set(lapIds);
  const allRows = await getLapsRaw();
  const sessions = selectedLapsBySession(allRows, wanted);
  if (sessions.size === 0) {
    throw new Error("No laps matched");
  }
  const playerLapId = lapIds[0]!;
  const opponent = options
    ? await loadSelectedOpponent(playerLapId, allRows.find((row) => row.id === playerLapId)?.sessionId, options)
    : null;

  const files: Record<string, Uint8Array> = {};
  const entries: ManifestEntry[] = [];
  for (const [sessionId, rows] of sessions) {
    for (const row of rows) assertExportableCaptureLayout(row);
    let exported: SessionExport | null;
    if (rows.some((row) => row.source === "ibt" || row.rawFile?.toLowerCase().endsWith(".ibt"))) {
      exported = await exportIbtSession(rows, allRows, wanted);
    } else if (rows.some((row) => row.source === "motec" || row.rawFile?.endsWith(".motec.zip"))) {
      exported = await exportMotecSession(sessionId, allRows);
    } else {
      exported = await exportCaptureSession(rows, allRows, opponent?.playerSessionId === sessionId ? opponent : null);
    }
    if (!exported) continue;
    Object.assign(files, exported.members);
    entries.push(withDriverName(exported.entry, rows[0]!, driverName));
  }
  if (entries.length === 0) {
    throw new Error("None of the selected laps have a raw capture available to export");
  }
  const manifest: LapsZipManifest = {
    version: LAPS_ZIP_VERSION, exportedAt: new Date().toISOString(), entries,
  };
  files[MANIFEST_FILE_NAME] = encodeManifestFile(manifest);
  const bytes = await createZip(files);
  preflightZip(bytes, LAPS_ZIP_LIMITS);
  return { bytes, manifest };
}

/** `raceiq-<track>-<n>laps-<date>.zip`, or a generic name for a mixed export. */
export function lapsZipFilename(manifest: LapsZipManifest): string {
  const date = manifest.exportedAt.slice(0, 10);
  const lapCount = manifest.entries.reduce((sum, e) => sum + e.laps.length, 0);
  const tracks = new Set(manifest.entries.map((e) => e.trackName));
  const trackPart =
    tracks.size === 1 ? `${slugify(tracks.values().next().value as string)}-` : "";
  return `raceiq-${trackPart}${lapCount}lap${lapCount === 1 ? "" : "s"}-${date}.zip`;
}

interface ImportZipResult {
  imported: number;
  skipped: number;
  laps: ImportedLap[];
  errors: string[];
}

interface ImportZipOptions {
  ownership?: SessionOwnership;
  identityOverrides?: Record<string, { carId: string; trackId: string }>;
}

function assertCompanionPairing(files: Record<string, Uint8Array>, entries: Iterable<ManifestEntry>): void {
  const referencedCompanions = new Set<string>();
  for (const entry of entries) {
    const companionFile = entry.opponentCompanionFile;
    if (!companionFile) continue;
    if (isPlayerOnlyRetention(entry)) {
      throw new Error("Player-only LMU archive cannot include an opponent companion");
    }
    if (referencedCompanions.has(companionFile) || entry.gameId !== "lmu" || !files[entry.file] ||
        !companionFile.endsWith(".opponents.bin.gz")) {
      throw new Error("Archive has multiply-owned or invalid opponent companion");
    }
    referencedCompanions.add(companionFile);
  }
  if (Object.keys(files).some((name) => name.endsWith(".opponents.bin.gz") && !referencedCompanions.has(name))) {
    throw new Error("Archive contains an unassociated opponent companion");
  }
}

function isPlayerOnlyRetention(entry: ManifestEntry | undefined): boolean {
  return entry?.opponentRetention === "removed" || entry?.opponentRetention === "not-recorded";
}

async function importIbtMember(
  name: string,
  memberBytes: Uint8Array,
  entry: ManifestEntry | undefined,
  ownership: SessionOwnership | undefined,
): Promise<ImportedLap[]> {
  if (entry && entry.gameId !== "iracing") throw new Error("IBT manifest metadata must identify iRacing");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(memberBytes);
      controller.close();
    },
  });
  const staged = await stageIbtUpload(stream, name, memberBytes.byteLength);
  if (!staged.token) throw new Error(staged.preview.reason ?? "IBT preview was not importable");
  const result = await commitStagedIbt(staged.token, ownership);
  await restoreExportedSectorTimes(result.laps, entry);
  return result.laps;
}

function motecIdentity(entry: ManifestEntry, override: { carId: string; trackId: string } | undefined): { carId: string; trackId: string } {
  const carId = override?.carId ?? entry.carId;
  const trackId = override?.trackId ?? entry.trackId;
  if (!carId || !trackId || !isCatalogCarId(entry.gameId, carId) || !isCatalogTrackId(entry.gameId, trackId)) {
    throw new Error("MoTeC car and track must resolve in current game catalogs");
  }
  return { carId, trackId };
}

async function importMotecMember(
  name: string,
  bytes: Buffer,
  entry: ManifestEntry | undefined,
  options: ImportZipOptions,
): Promise<ImportedLap[]> {
  if (!entry) throw new Error("missing MoTeC manifest metadata");
  const extracted = await extractMotecArchive(bytes);
  const { carId, trackId } = motecIdentity(entry, options.identityOverrides?.[name]);
  const result = await importMotec(extracted.ldBytes, extracted.ldxBytes, {
    gameId: entry.gameId,
    carId,
    trackId,
    ownership: options.ownership,
  });
  await restoreExportedSectorTimes(result.laps, entry);
  return result.laps;
}

function lacksOpponentCompanion(decompressed: Buffer, gameId: GameId, entry: ManifestEntry | undefined): boolean {
  return gameId === "lmu" && hasPartitionPrimary(decompressed) && !isPlayerOnlyRetention(entry) && !entry?.opponentCompanionFile;
}

/** Capture bytes ready for import, with a retained LMU opponent companion joined back in. */
function restoreCaptureBytes(
  bytes: Buffer,
  gameId: GameId,
  entry: ManifestEntry | undefined,
  files: Record<string, Uint8Array>,
): Buffer {
  const decompressed = decodeStoredBytes(bytes);
  if (lacksOpponentCompanion(decompressed, gameId, entry)) {
    throw new Error("Retained LMU archive is missing its opponent companion pairing");
  }
  if (entry?.gameId !== "lmu" || !entry.opponentCompanionFile) return bytes;
  const companionBytes = files[entry.opponentCompanionFile];
  if (!companionBytes) throw new Error("Retained archive opponent companion member is missing");
  return joinArchiveOpponentCompanion(decompressed, decodeStoredBytes(Buffer.from(companionBytes)));
}

async function updateMatchedLaps(
  imported: readonly ImportedLap[],
  exportedLaps: ManifestLap[],
  update: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], lap: ImportedLap, metadata: ManifestLap) => Promise<void>,
): Promise<void> {
  await withDatabaseWrite(() => db.transaction(async (tx) => {
    for (const lap of imported) {
      const matches = exportedLaps.filter((metadata) => metadata.lapNumber === lap.lapNumber);
      if (matches.length !== 1) continue;
      await update(tx, lap, matches[0]!);
    }
  }));
}

async function restoreExportedLapTimings(imported: readonly ImportedLap[], exportedLaps: ManifestLap[]): Promise<void> {
  await updateMatchedLaps(imported, exportedLaps, async (tx, lap, metadata) => {
    if (!isValidExportedLapTiming(metadata)) throw new Error("Invalid exported lap timing or validity");
    // Detector owns frame windows; archive metadata preserves saved timing/validity,
    // including finish timing reported after the selected native artifact ends.
    const sectorTimes = restorableSectorTimes(metadata);
    await tx.update(storedLaps).set({
      lapTime: metadata.lapTime, isValid: metadata.isValid,
      timingSource: metadata.timingSource === "native" || metadata.timingSource === "derived-boundary" ? metadata.timingSource : null,
      ...(sectorTimes ? { sectorTimes } : {}),
      ...(metadata.isValid ? { invalidReason: null } : {}),
    }).where(eq(storedLaps.id, lap.lapId)).run();
    lap.lapTime = metadata.lapTime;
    lap.isValid = metadata.isValid;
  });
}

/** Portable identity has no timing source or tyre compound, so they come from the archive metadata. */
async function restoreMissingLapDetails(imported: readonly ImportedLap[], exportedLaps: ManifestLap[]): Promise<void> {
  if (!Array.isArray(exportedLaps)) return;
  await updateMatchedLaps(imported, exportedLaps, async (tx, lap, metadata) => {
    const { timingSource, tyreCompound } = metadata;
    if (typeof tyreCompound === "string") {
      await tx.update(storedLaps).set({ tyreCompound }).where(and(eq(storedLaps.id, lap.lapId), isNull(storedLaps.tyreCompound))).run();
    }
    if (timingSource !== "native" && timingSource !== "derived-boundary") return;
    await tx.update(storedLaps).set({ timingSource }).where(and(eq(storedLaps.id, lap.lapId), isNull(storedLaps.timingSource))).run();
  });
}

/** An archive with portable identity: saved windows, timing and attribution are registered without a detector run. */
async function importPortableMember(bytes: Buffer, entry: ManifestEntry, identity: PortableCaptureIdentity, gameId: GameId, ownership: SessionOwnership | undefined): Promise<ImportedLap[]> {
  const result = await importPortableCapture(bytes, identity, { gameId, carId: entry.carId, trackId: entry.trackId, ownership });
  try {
    for (const sessionId of result.sessionIds) await enqueueSessionCaptureSplit(sessionId);
    await restoreMissingLapDetails(result.laps, entry.laps);
    notifyOnlineSync();
  } finally {
    result.releaseSourceMutations();
  }
  return result.laps;
}

async function importCaptureMember(
  name: string,
  bytes: Buffer,
  entry: ManifestEntry | undefined,
  files: Record<string, Uint8Array>,
  ownership: SessionOwnership | undefined,
): Promise<ImportedLap[]> {
  const gameId = parseCaptureGameId(name, bytes, new Map(entry ? [[name, entry.gameId]] : []));
  if (!gameId) throw new Error("could not determine which game this capture came from");
  const captureBytes = restoreCaptureBytes(bytes, gameId, entry, files);
  // Portable identity covers primary bytes only; companions and player-only recordings need the retention-aware import.
  if (entry?.identity !== undefined && !entry.opponentCompanionFile && !isPlayerOnlyRetention(entry)) {
    return importPortableMember(bytes, entry, entry.identity, gameId, ownership);
  }
  const exportedLaps = entry && Array.isArray(entry.laps) ? entry.laps : null;
  const result = await importSessionBin(captureBytes, gameId, {
    ownership,
    ...(entry?.gameId === "lmu" && entry.opponentRetention
      ? { opponentRetention: entry.opponentRetention }
      : {}),
    onImportedLaps: exportedLaps ? (imported) => restoreExportedLapTimings(imported, exportedLaps) : undefined,
  });
  return result.laps;
}

/**
 * Import ZIP members through their production source pipeline. Portable identity is
 * registered directly; original IBT is staged and committed as IBT, MoTeC is restored
 * as MoTeC, and legacy BIN members remain unproven detector imports.
 */
export async function importLapsZip(zipData: Uint8Array, options: ImportZipOptions = {}): Promise<ImportZipResult> {
  const files = await unzipBounded(zipData, LAPS_ZIP_LIMITS);
  const manifest = parseManifestFile(files);

  const manifestEntries = new Map<string, ManifestEntry>();
  for (const entry of manifest?.entries ?? []) manifestEntries.set(entry.file, entry);
  assertCompanionPairing(files, manifestEntries.values());

  const names = fileNamesForZip(files);
  if (names.length === 0) {
    throw new Error(
      "Zip contains no session captures (.bin/.bin.gz/.motec.zip/.ibt). Exports from an older RaceIQ version can't be imported."
    );
  }

  const laps: ImportedLap[] = [];
  const errors: string[] = [];
  for (const name of names) {
    const memberBytes = files[name];
    const bytes = Buffer.from(memberBytes.buffer, memberBytes.byteOffset, memberBytes.byteLength);
    const entry = manifestEntries.get(name);
    try {
      let imported: ImportedLap[];
      if (name.toLowerCase().endsWith(".ibt")) imported = await importIbtMember(name, memberBytes, entry, options.ownership);
      else if (name.endsWith(".motec.zip")) imported = await importMotecMember(name, bytes, entry, options);
      else imported = await importCaptureMember(name, bytes, entry, files, options.ownership);
      laps.push(...imported);
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { imported: laps.length, skipped: errors.length, laps, errors };
}
