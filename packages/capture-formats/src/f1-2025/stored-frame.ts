import { F1_HEADER_SIZE, F1_PACKET_IDS, isF1PacketFormat } from "./f1-wire";

const MOTION_EX_BYTES = 273;
const SUSPENSION_ACCELERATION_START = F1_HEADER_SIZE + 32;
const SUSPENSION_ACCELERATION_END = SUSPENSION_ACCELERATION_START + 16;
const WHEEL_CAMBER_START = F1_HEADER_SIZE + 212;
const FLOAT32_NAN_LE = Buffer.from([0x00, 0x00, 0xc0, 0x7f]);

/**
 * Returns the frame to save, without the MotionEx channels listed in docs/architecture/telemetry-recording.md.
 * The source frame is never changed: live consumers still hold it.
 */
export function omitF1MotionPlatformChannels(frame: Buffer): Buffer {
  if (frame.length !== MOTION_EX_BYTES || frame[6] !== F1_PACKET_IDS.MOTION_EX || frame[5] !== 1) return frame;
  const format = frame.readUInt16LE(0);
  if (!isF1PacketFormat(format)) return frame;
  // UDP 2026 readers reject a MotionEx packet of any other size, so its tail is blanked instead of cut.
  const stored = Buffer.from(format === 2026 ? frame : frame.subarray(0, WHEEL_CAMBER_START));
  stored.fill(FLOAT32_NAN_LE, SUSPENSION_ACCELERATION_START, SUSPENSION_ACCELERATION_END);
  if (format === 2026) stored.fill(FLOAT32_NAN_LE, WHEEL_CAMBER_START);
  return stored;
}
