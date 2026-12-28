import { META_FRAME_MAGIC } from "@raceiq/capture-formats/session/framing";

interface SessionBinFrame {
  frame: Buffer;
  /** Start of the frame's length prefix. */
  offset: number;
}

/** Telemetry frames of an uncompressed session bin, without its meta frames or a truncated last frame. */
export function* sessionBinFrames(bytes: Buffer): Generator<SessionBinFrame> {
  let offset = 0;
  while (offset + 4 <= bytes.length) {
    const length = bytes.readUInt32LE(offset);
    if (length === META_FRAME_MAGIC) {
      if (offset + 8 > bytes.length) return;
      offset += 8 + bytes.readUInt32LE(offset + 4);
      continue;
    }
    const end = offset + 4 + length;
    if (end > bytes.length) return;
    yield { frame: bytes.subarray(offset + 4, end), offset };
    offset = end;
  }
}
