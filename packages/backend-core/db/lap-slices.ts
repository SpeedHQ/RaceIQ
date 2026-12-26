import { open } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { fileIdentity } from "../session-capture/gzip-swap";
import type { LapSliceIndex } from "../session-capture/lap-slice-index";
import { appendDelayedFinishPacket, LapFrameDecoder } from "./telemetry-replay-storage";

/** Everything needed to decode slices of a lap. Plain data, so it can be sent to another thread. */
export interface LapSliceSource {
  readonly lapId: number;
  readonly path: string;
  readonly fileIdentity: string;
  /** Changes whenever the published recording does; cached slices are tied to it. */
  readonly publicationIdentity: string;
  readonly index: LapSliceIndex;
}

/** Packets of one slice before the lap-level rules: the running start is still there and the finish is not appended. */
export interface DecodedLapSlice {
  readonly slice: number;
  readonly packets: TelemetryPacket[];
  /** Context frame after the lap; only the last slice can have one. */
  readonly trailing: TelemetryPacket | null;
}

export async function readLapSliceBytes({ path, fileIdentity: expected, index }: LapSliceSource, slices: readonly number[]): Promise<Buffer[]> {
  if (await fileIdentity(path) !== expected) throw new Error("Lap recording changed after its slice index was read");
  const file = await open(path, "r");
  try {
    const stored: Buffer[] = [];
    for (const slice of slices) {
      const { offset, length } = index.slices[slice]!;
      const bytes = Buffer.allocUnsafe(length);
      const { bytesRead } = await file.read(bytes, 0, length, offset);
      if (bytesRead !== length) throw new Error("Lap recording ended inside a slice");
      stored.push(bytes);
    }
    return stored;
  } finally {
    await file.close();
  }
}

/**
 * Synchronous because the LMU parser shares one decoder that every new parser state resets. `packetLimit` stops after
 * that many packets, for callers that only need the start of a slice.
 */
export function decodeLapSliceBytes(index: LapSliceIndex, slice: number, stored: Uint8Array, packetLimit = Infinity): { decoded: DecodedLapSlice; parserState: unknown } {
  const { decodedLength, frameCount, parserState } = index.slices[slice]!;
  const bytes = gunzipSync(stored, { maxOutputLength: decodedLength });
  if (bytes.length !== decodedLength) throw new Error("Lap slice does not have its recorded length");
  const game = getServerGame(index.gameId);
  const fresh: unknown = game.createParserState?.() ?? null;
  if (parserState && !game.restoreParserCheckpoint) throw new Error(`Parser checkpoint restore unavailable for ${index.gameId}`);
  const decoder = new LapFrameDecoder({
    game,
    rawFile: "<lap slice>",
    fileSize: bytes.length,
    rawByteOffset: slice === 0 ? index.frameByteOffset : 0,
    rawFrameCount: frameCount,
    parserState: parserState ? game.restoreParserCheckpoint!(fresh, parserState) : fresh,
  });
  for (const record of iterateSessionCaptureRecords(bytes, undefined, { strict: true })) {
    decoder.accept(record);
    if (decoder.complete || decoder.packets.length >= packetLimit) break;
  }
  if (decoder.packets.length < packetLimit && decoder.framesRead !== frameCount) throw new Error("Lap slice ended before its last frame");
  return { decoded: { slice, packets: decoder.packets, trailing: decoder.trailing }, parserState: decoder.parserState };
}

/** Reads and decodes only the given slices. Rejects when the file no longer matches the index or a slice is damaged. */
export async function decodeLapSlices(source: LapSliceSource, slices: readonly number[]): Promise<DecodedLapSlice[]> {
  const stored = await readLapSliceBytes(source, slices);
  return slices.map((slice, position) => decodeLapSliceBytes(source.index, slice, stored[position]!).decoded);
}

/** The slice's packets as they appear in the whole lap, starting at its `firstPacketIndex`. */
export function finishLapSlice(index: LapSliceIndex, { slice, packets, trailing }: DecodedLapSlice): TelemetryPacket[] {
  const finished = packets.slice(index.slices[slice]!.skippedPackets);
  if (slice === index.slices.length - 1) appendDelayedFinishPacket(finished, trailing, getServerGame(index.gameId));
  return finished;
}
