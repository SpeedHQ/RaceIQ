import { decodeGameId } from "@raceiq/db/lap-meta";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { fileIdentity } from "../session-capture/gzip-swap";
import { decodeLapSliceIndex, lapSliceIndexKey, sameLapSliceIndexKey } from "../session-capture/lap-slice-index";
import { cloneSessionPacket, resolveLapCaptureArtifact } from "../session-capture/source-loader";
import { buildLapResult, getLapById, getLapMetadataRow, withLapProcessingMetadata, type LapMetadataRow, type LapWithTelemetry } from "./lap-read-queries";
import { assertLapRange, describeLapPackets, intervalsMatch, selectLapRange, type LapPacketRun, type LapRange, type LapRangeFacts } from "./lap-range";
import { getLapSliceIndex } from "./lap-slice-index-queries";
import { decodeLapSliceBytes, decodeLapSlices, finishLapSlice, readLapSliceBytes, type LapSliceSource } from "./lap-slices";
import { publishedLapCacheGet, sliceCacheGet, sliceCacheSet } from "./telemetry-replay-storage";

export type LapWithoutTelemetry = Omit<LapWithTelemetry, "telemetry">;

export interface LapRangeResult {
  readonly lap: LapWithoutTelemetry;
  /** Packets of every run, in lap order. */
  readonly packets: TelemetryPacket[];
  /** Whole-lap number of `packets[0]`; null when nothing matched. */
  readonly firstPacketIndex: number | null;
  /** Stretches of consecutive packets. A wrapped range, or a stretch driven twice, has more than one. */
  readonly runs: readonly { readonly firstPacketIndex: number; readonly packetCount: number }[];
  readonly facts: LapRangeFacts;
  /** False when the lap has no positions on the requested axis; `packets` is then the whole lap. */
  readonly axisAvailable: boolean;
  /** LMU only: the packets carry no opponents. Load the whole lap when they are needed. */
  readonly opponentsOmitted: boolean;
  readonly source: "slices" | "whole-lap";
}

type SelectedRange = Omit<LapRangeResult, "lap">;

interface PublishedLap {
  readonly path: string;
  readonly publicationIdentity: string;
  readonly frameByteOffset: number;
  readonly frameCount: number;
}

function describeRuns(runs: readonly LapPacketRun[]): Pick<LapRangeResult, "packets" | "firstPacketIndex" | "runs"> {
  return {
    // Cached packets are shared between callers.
    packets: runs.flatMap(({ packets }) => packets.map(cloneSessionPacket)),
    firstPacketIndex: runs[0]?.firstPacketIndex ?? null,
    runs: runs.map(({ firstPacketIndex, packets }) => ({ firstPacketIndex, packetCount: packets.length })),
  };
}

function selectFromWholeLap(gameId: LapSliceSource["index"]["gameId"], packets: TelemetryPacket[], range: LapRange, opponentsOmitted: boolean): SelectedRange {
  const facts = describeLapPackets(gameId, packets);
  const runs = selectLapRange(gameId, facts, range, [{ firstPacketIndex: 0, packets }]);
  return { ...describeRuns(runs), facts, axisAvailable: facts.axes[range.axis], opponentsOmitted, source: "whole-lap" };
}

async function resolvePublishedLap(row: LapMetadataRow): Promise<PublishedLap | null> {
  if (row.captureLayoutVersion !== 1 || !row.captureManifestFile || !row.captureChunkId) return null;
  const { path, chunk, publicationIdentity } = await resolveLapCaptureArtifact(row.captureManifestFile, row.captureChunkId, row.id, row);
  return { path, publicationIdentity, frameByteOffset: chunk.ownedFrameByteOffset!, frameCount: chunk.ownedFrameCount! };
}

async function openLapSlices(row: LapMetadataRow, lap: PublishedLap): Promise<LapSliceSource | null> {
  const stored = await getLapSliceIndex(row.id);
  if (!stored?.payload) return null;
  const identity = await fileIdentity(lap.path);
  if (!sameLapSliceIndexKey(stored, lapSliceIndexKey(decodeGameId(row.gameId), identity, lap.frameByteOffset, lap.frameCount))) return null;
  return {
    lapId: row.id,
    path: lap.path,
    fileIdentity: identity,
    publicationIdentity: lap.publicationIdentity,
    index: decodeLapSliceIndex(stored.payload),
  };
}

/** Slice source of a lap for callers that decode slices themselves; null when the lap has to be loaded whole. */
export async function getLapSliceSource(lapId: number): Promise<LapSliceSource | null> {
  const row = await getLapMetadataRow(lapId);
  if (!row) return null;
  try {
    const lap = await resolvePublishedLap(row);
    return lap && await openLapSlices(row, lap);
  } catch (error) {
    console.debug(`[LapRange] Lap ${lapId} has no usable slices:`, error);
    return null;
  }
}

async function loadSlices(source: LapSliceSource, slices: readonly number[]): Promise<LapPacketRun[]> {
  const loaded = new Map<number, TelemetryPacket[]>();
  for (const slice of slices) {
    const cached = sliceCacheGet(source.lapId, slice, source.publicationIdentity);
    if (cached) loaded.set(slice, cached);
  }
  const missing = slices.filter((slice) => !loaded.has(slice));
  if (missing.length > 0) {
    for (const decoded of await decodeLapSlices(source, missing)) {
      const packets = finishLapSlice(source.index, decoded);
      loaded.set(decoded.slice, packets);
      sliceCacheSet(source.lapId, decoded.slice, packets, source.publicationIdentity);
    }
  }
  return slices.map((slice) => ({ firstPacketIndex: source.index.slices[slice]!.firstPacketIndex, packets: loaded.get(slice)! }));
}

/** All packets of consecutive slices, from this thread's cached copy of the lap when it has one. */
export async function readLapSlicePackets(source: LapSliceSource, firstSlice: number, lastSlice: number): Promise<TelemetryPacket[]> {
  const cached = publishedLapCacheGet(source.lapId, source.publicationIdentity);
  if (cached && !cached.hasCompanion) {
    const last = source.index.slices[lastSlice]!;
    return cached.packets.slice(source.index.slices[firstSlice]!.firstPacketIndex, last.firstPacketIndex + last.packetCount);
  }
  const runs = await loadSlices(source, Array.from({ length: lastSlice - firstSlice + 1 }, (_, offset) => firstSlice + offset));
  return runs.flatMap(({ packets }) => packets);
}

/** At least the first `packetCount` packets of a slice, or all it has, without decoding the rest of it. */
export async function readLapSliceStart(source: LapSliceSource, slice: number, packetCount: number): Promise<TelemetryPacket[]> {
  const cached = sliceCacheGet(source.lapId, slice, source.publicationIdentity);
  const { skippedPackets, packetCount: available } = source.index.slices[slice]!;
  if (cached || packetCount >= available) return readLapSlicePackets(source, slice, slice);
  const [stored] = await readLapSliceBytes(source, [slice]);
  return decodeLapSliceBytes(source.index, slice, stored!, skippedPackets + packetCount).decoded.packets.slice(skippedPackets);
}

async function readFromSlicesOrCache(row: LapMetadataRow, range: LapRange): Promise<SelectedRange | null> {
  const lap = await resolvePublishedLap(row);
  if (!lap) return null;
  const isLmu = row.gameId === "lmu";
  const cached = publishedLapCacheGet(row.id, lap.publicationIdentity);
  if (cached) return selectFromWholeLap(decodeGameId(row.gameId), cached.packets, range, isLmu && !cached.hasCompanion);
  const source = await openLapSlices(row, lap);
  if (!source) return null;
  const { gameId, facts, slices } = source.index;
  if (!facts.axes[range.axis]) return null;
  const needed = slices.flatMap(({ intervals, packetCount }, slice) => packetCount > 0 && intervalsMatch(intervals[range.axis], range) ? [slice] : []);
  const runs = selectLapRange(gameId, facts, range, await loadSlices(source, needed));
  return { ...describeRuns(runs), facts, axisAvailable: true, opponentsOmitted: isLmu, source: "slices" };
}

/**
 * Packets of `getLapById` inside a range, plus one on each side, decoding only the slices that hold them. Any problem
 * with the slice index loads the whole lap instead. Null when the lap does not exist; `lap.parseError` reports a
 * recording that cannot be read.
 */
export async function readLapRange(lapId: number, range: LapRange, knownProcessing?: ProcessingMetadata): Promise<LapRangeResult | null> {
  assertLapRange(range);
  const row = await getLapMetadataRow(lapId);
  if (!row) return null;
  try {
    const selected = await readFromSlicesOrCache(row, range);
    if (selected) {
      const projected = knownProcessing ? { ...row, processing: knownProcessing } : (await withLapProcessingMetadata([row]))[0]!;
      const { telemetry: _telemetry, ...lap } = buildLapResult(projected, []);
      return { lap, ...selected };
    }
  } catch (error) {
    console.debug(`[LapRange] Loading lap ${lapId} whole:`, error);
  }
  const whole = await getLapById(lapId, knownProcessing);
  if (!whole) return null;
  const { telemetry, ...lap } = whole;
  return { lap, ...selectFromWholeLap(whole.gameId, telemetry, range, false) };
}
