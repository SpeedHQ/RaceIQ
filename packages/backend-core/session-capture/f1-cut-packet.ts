import { F1_NATIVE_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";

const MOTION_EX_BYTES = 273;
const PACKET_ID_AT = 6;
const FLOAT32_NAN_LE = Buffer.from([0x00, 0x00, 0xc0, 0x7f]);

/** The recorder cuts unused channels off the end of MotionEx packets. Shared laps hold packets of the size the game sends. */
export function restoreF1PacketSize(frame: Buffer): Buffer {
  if (frame[PACKET_ID_AT] !== F1_NATIVE_PACKET_IDS.MOTION_EX || frame.length >= MOTION_EX_BYTES) return frame;
  const restored = Buffer.alloc(MOTION_EX_BYTES, FLOAT32_NAN_LE);
  frame.copy(restored);
  return restored;
}
