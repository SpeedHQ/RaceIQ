import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { GRAPHICS_EVO } from "../ac-evo/structs";

export type KunosDumpGameId = "acc" | "ac-evo";

/** Header each game's dump recorder writes. Versions count independently per game. */
export const KUNOS_DUMP_FORMATS: Readonly<Record<KunosDumpGameId, { readonly magic: Buffer; readonly version: number }>> = {
  acc: { magic: Buffer.from("ACCTEST\0", "ascii"), version: 3 },
  "ac-evo": { magic: Buffer.from("ACEVTST\0", "ascii"), version: 1 },
};
const MAGIC_SIZE = 8;
const HEADER_SIZE = 16; // magic (8) + version (4) + frameCount (4)
const FRAME_HEADER = 5; // type (1) + size (4)
const SUPPORTED_ACC_VERSIONS = new Set([2, 3]);

function isAccMagic(magic: Buffer): boolean {
  return magic.equals(KUNOS_DUMP_FORMATS.acc.magic);
}

/** Detect the native dump container of either Kunos game. */
export function hasKunosDumpMagic(data: Buffer): boolean {
  const magic = data.subarray(0, MAGIC_SIZE);
  return isAccMagic(magic) || magic.equals(KUNOS_DUMP_FORMATS["ac-evo"].magic);
}

/**
 * Whether a dump with this header may hold the game's frames. AC Evo dumps used ACC's header
 * before they had their own, so for those `isKunosDumpGraphicsOf` settles the game.
 */
export function acceptsKunosDumpHeader(gameId: KunosDumpGameId, magic: Buffer, version: number): boolean {
  if (isAccMagic(magic)) return SUPPORTED_ACC_VERSIONS.has(version);
  const evo = KUNOS_DUMP_FORMATS["ac-evo"];
  return gameId === "ac-evo" && magic.equals(evo.magic) && version === evo.version;
}

/** Whether a graphics page belongs to the game. Under ACC's magic only the page size tells: ACC's never reaches AC Evo's. */
export function isKunosDumpGraphicsOf(gameId: KunosDumpGameId, magic: Buffer, graphics: Buffer): boolean {
  return !isAccMagic(magic) || (graphics.length >= GRAPHICS_EVO.SIZE) === (gameId === "ac-evo");
}

/** Read the header of a dump the game's reader supports, or null for anything else. */
function readSupportedHeader(gameId: KunosDumpGameId, data: Buffer): { magic: Buffer; maxFrameIdx: number } | null {
  if (data.length < HEADER_SIZE || !hasKunosDumpMagic(data)) return null;
  const magic = data.subarray(0, MAGIC_SIZE);
  const version = data.readUInt32LE(8);
  if (!acceptsKunosDumpHeader(gameId, magic, version)) {
    console.warn(`[Kunos frame-reader] Not a supported ${gameId} dump: ${magic.toString("latin1", 0, MAGIC_SIZE - 1)} v${version}`);
    return null;
  }

  // A zero count means the recorder process ended before patching the header.
  // Frame lengths already make EOF authoritative, so avoid a redundant full-file
  // scan and read until EOF in that case.
  const frameCount = data.readUInt32LE(12);
  return { magic, maxFrameIdx: frameCount === 0 ? Number.MAX_SAFE_INTEGER : frameCount };
}

/** Decode assembled triplets from a game's dump buffer. Yields nothing for the other Kunos game's dump. */
export function readKunosFramesFromBuffer(gameId: KunosDumpGameId, data: Buffer, limit?: number): { physics: Buffer; graphics: Buffer; staticData: Buffer }[] {
  const header = readSupportedHeader(gameId, data);
  if (!header) return [];
  const { magic, maxFrameIdx } = header;

  // The writer emits [physics, graphics, static?] per poll, where static
  // frames are deduplicated (only written when the bytes change). A triplet is
  // therefore flushed when the NEXT poll's physics frame arrives (or at EOF),
  // carrying the last-seen static forward across polls that skipped it.
  const frames: { physics: Buffer; graphics: Buffer; staticData: Buffer }[] = [];
  let pendingPhysics: Buffer | null = null;
  let pendingGraphics: Buffer | null = null;
  let lastStatic: Buffer = Buffer.alloc(0);
  let offset = HEADER_SIZE;
  let frameIdx = 0;

  const flush = (): void => {
    if (pendingPhysics && pendingGraphics && lastStatic.length > 0) {
      frames.push({ physics: pendingPhysics, graphics: pendingGraphics, staticData: lastStatic });
    }
    pendingPhysics = null;
    pendingGraphics = null;
  };

  while (frameIdx < maxFrameIdx && offset + FRAME_HEADER <= data.length) {
    const frameType = data.readUInt8(offset);
    const bufferSize = data.readUInt32LE(offset + 1);
    offset += FRAME_HEADER;
    if (offset + bufferSize > data.length) break;

    // Frames are immutable parser inputs. Slices avoid duplicating every frame
    // while retaining the decompressed backing buffer for the result lifetime.
    const bufferData = data.subarray(offset, offset + bufferSize);
    offset += bufferSize;

    switch (frameType) {
      case 0: flush(); pendingPhysics = bufferData; break; // new poll begins
      case 1:
        if (!isKunosDumpGraphicsOf(gameId, magic, bufferData)) {
          console.warn(`[Kunos frame-reader] Not a ${gameId} dump: graphics page is ${bufferSize} bytes`);
          return frames;
        }
        pendingGraphics = bufferData;
        break;
      case 2: lastStatic = bufferData; break;
      default: frameIdx++; continue;
    }

    if (limit !== undefined && frames.length >= limit) return frames;
    frameIdx++;
  }

  flush(); // final poll has no trailing physics frame to trigger it
  return frames;
}

/**
 * Read assembled triplets from a game's dump (plain or .gz).
 * Supports ACCTEST versions 2 and 3 for both games and ACEVTST version 1 for AC Evo.
 */
export function readKunosFrames(gameId: KunosDumpGameId, filePath: string, limit?: number): { physics: Buffer; graphics: Buffer; staticData: Buffer }[] {
  const raw = readFileSync(filePath);
  const data = filePath.endsWith(".gz") ? gunzipSync(raw) : raw;
  return readKunosFramesFromBuffer(gameId, data, limit);
}
