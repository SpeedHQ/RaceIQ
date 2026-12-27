import { isGenericSparseFrame } from "./generic-sparse";
import { isKunosSparseFrame } from "./kunos-sparse";
import { isLmuSparseFrame } from "./lmu-sparse";
import { META_FRAME_MAGIC, readFramePrefix } from "./framing";

const SLICES_PER_LAP = 20;
const MAX_CUTS = 2 * SLICES_PER_LAP;
/** A larger step between two frames is a position that wrapped or jumped, not driving. */
export const MAX_DRIVEN_STEP = 0.5;

/** Offsets of frames stored whole, where decoding can start without an earlier frame. */
export function fullFrameOffsets(decoded: Buffer): Set<number> {
  const offsets = new Set<number>();
  let offset = 0;
  while (offset + 8 <= decoded.length) {
    if (decoded.readUInt32LE(offset) === META_FRAME_MAGIC) {
      offset += 8 + decoded.readUInt32LE(offset + 4);
      continue;
    }
    const prefix = readFramePrefix(decoded, offset);
    if (!prefix) break;
    const start = offset + prefix.prefixBytes;
    const payload = decoded.subarray(start, start + prefix.length);
    if (!isLmuSparseFrame(payload) && !isKunosSparseFrame(payload) && !isGenericSparseFrame(payload)) offsets.add(offset);
    offset = start + prefix.length;
  }
  return offsets;
}

/**
 * Frames that start a new slice: the first one that can, after an earlier frame reached new ground past the next
 * twentieth of the lap and the slice before it holds `minFrames`. `positions` are fractions of the lap, null where a
 * frame has none.
 */
export function planSliceCuts(positions: readonly (number | null)[], canStartSlice: (frame: number) => boolean, minFrames = 1): number[] {
  const cuts: number[] = [];
  let furthest: number | null = null;
  let previous = 0;
  let nextStep = 0;
  for (let frame = 0; frame < positions.length && cuts.length < MAX_CUTS; frame++) {
    if (furthest !== null && furthest * SLICES_PER_LAP >= nextStep && frame - (cuts.at(-1) ?? 0) >= minFrames && canStartSlice(frame)) {
      cuts.push(frame);
      nextStep = Math.floor(furthest * SLICES_PER_LAP) + 1;
    }
    const position = positions[frame] ?? null;
    if (position === null || !Number.isFinite(position)) continue;
    if (furthest === null || previous - position > MAX_DRIVEN_STEP) {
      furthest = position;
      nextStep = Math.floor(position * SLICES_PER_LAP) + 1;
    } else if (position > furthest) {
      furthest = position;
    }
    previous = position;
  }
  return cuts;
}
