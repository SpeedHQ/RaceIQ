import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import type { GameId } from "@raceiq/shared/games/ids";
import { TELEMETRY_PARSER_VERSIONS, TELEMETRY_RESOLVER_VERSION } from "@raceiq/shared/telemetry/resolver/versions";
import type { LapRangeAxis, LapRangeFacts, PositionInterval } from "../db/lap-range";

const LAP_SLICE_INDEX_FORMAT = 1;
/** Bumped when a parser returns other packets for the same records, which an index counts. */
const PACKET_COUNT_REVISIONS: Partial<Record<GameId, string>> = { "f1-2025": "#3" };
const CHECKSUM_BYTES = 4;
const LENGTH_BYTES = 4;
const MAX_INDEX_BYTES = 256 * 1024 * 1024;

export interface LapSlice {
  /** Stored zstd frame, or gzip member of a file from an older version. */
  readonly offset: number;
  readonly length: number;
  readonly decodedOffset: number;
  readonly decodedLength: number;
  readonly frameCount: number;
  /** Leading packets that belong to the running start and are not part of the lap. */
  readonly skippedPackets: number;
  readonly firstPacketIndex: number;
  readonly packetCount: number;
  /** Positions covered on each axis; null matches every request. */
  readonly intervals: Readonly<Record<LapRangeAxis, readonly PositionInterval[] | null>>;
  /** Parser checkpoint taken just before the slice; null when a fresh parser is enough. */
  readonly parserState: Uint8Array | null;
}

export interface LapSliceIndex {
  readonly gameId: GameId;
  readonly frameByteOffset: number;
  readonly facts: LapRangeFacts;
  readonly slices: readonly LapSlice[];
}

type StoredSlice = Omit<LapSlice, "parserState"> & { readonly stateBytes: number | null };

/** What an index was built from; a different value means it no longer describes the lap. */
export interface LapSliceIndexKey {
  readonly fileIdentity: string;
  readonly formatVersion: number;
  readonly parserVersion: string;
  readonly frameWindow: string;
}

export function lapSliceIndexKey(gameId: GameId, fileIdentity: string, frameByteOffset: number, frameCount: number): LapSliceIndexKey {
  return {
    fileIdentity,
    formatVersion: LAP_SLICE_INDEX_FORMAT,
    parserVersion: `${TELEMETRY_PARSER_VERSIONS[gameId]}${PACKET_COUNT_REVISIONS[gameId] ?? ""}/${TELEMETRY_RESOLVER_VERSION}`,
    frameWindow: `${frameByteOffset}:${frameCount}`,
  };
}

export function sameLapSliceIndexKey(a: LapSliceIndexKey, b: LapSliceIndexKey): boolean {
  return a.fileIdentity === b.fileIdentity && a.formatVersion === b.formatVersion && a.parserVersion === b.parserVersion && a.frameWindow === b.frameWindow;
}

/** Parser states repeat most of their bytes, so all of them share one compressed block behind a checksum. */
export function encodeLapSliceIndex(index: LapSliceIndex): Buffer {
  const states: Uint8Array[] = [];
  const slices = index.slices.map(({ parserState, ...slice }): StoredSlice => {
    if (parserState) states.push(parserState);
    return { ...slice, stateBytes: parserState?.byteLength ?? null };
  });
  const json = Buffer.from(JSON.stringify({ ...index, slices }));
  const length = Buffer.alloc(LENGTH_BYTES);
  length.writeUInt32LE(json.length);
  const compressed = brotliCompressSync(Buffer.concat([length, json, ...states]), { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } });
  const checksum = Buffer.alloc(CHECKSUM_BYTES);
  checksum.writeUInt32LE(Bun.hash.crc32(compressed));
  return Buffer.concat([checksum, compressed]);
}

export function decodeLapSliceIndex(payload: Buffer): LapSliceIndex {
  const compressed = payload.subarray(CHECKSUM_BYTES);
  if (payload.length <= CHECKSUM_BYTES || payload.readUInt32LE(0) !== Bun.hash.crc32(compressed)) throw new Error("Lap slice index is damaged");
  const bytes = brotliDecompressSync(compressed, { maxOutputLength: MAX_INDEX_BYTES });
  let offset = LENGTH_BYTES + bytes.readUInt32LE(0);
  // The checksum proves these are the bytes encodeLapSliceIndex wrote.
  const stored = JSON.parse(bytes.toString("utf8", LENGTH_BYTES, offset)) as Omit<LapSliceIndex, "slices"> & { slices: StoredSlice[] };
  const slices = stored.slices.map(({ stateBytes, ...slice }): LapSlice => {
    if (stateBytes === null) return { ...slice, parserState: null };
    const parserState = bytes.subarray(offset, offset + stateBytes);
    offset += stateBytes;
    return { ...slice, parserState };
  });
  return { ...stored, slices };
}
