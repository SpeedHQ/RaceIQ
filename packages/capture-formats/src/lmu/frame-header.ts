import {
  LMU_SHARED_MEMORY_SIZE, LMU_SCORING_INFO_SIZE, LMU_SCORING_VEHICLE_SIZE, LMU_TELEMETRY_INFO_SIZE,
} from "./layout";
import { isLMUPartitionPrimary } from "./partition-format";

export const LMU_SOURCE_FRAME_MAGIC = Buffer.from("RQLMUSF\0", "ascii");
export const LMU_SOURCE_FRAME_HEADER_SIZE = 28;
export const LMU_SOURCE_FRAME_SIZE = LMU_SOURCE_FRAME_HEADER_SIZE + LMU_TELEMETRY_INFO_SIZE + LMU_SCORING_INFO_SIZE + LMU_SCORING_VEHICLE_SIZE;
export const LMU_SOURCE_FRAME_V2_SIZE = LMU_SOURCE_FRAME_HEADER_SIZE + LMU_SHARED_MEMORY_SIZE;
export const LMU_MAX_SOURCE_FRAME_SIZE = 16 * 1024 * 1024;
const CONTEXT_LENGTH_SIZE = 4;
export const LMU_SYNTHETIC_METADATA_MAX_BYTES = 4_096;
const LMU_SYNTHETIC_FRAME_MAX_SIZE = Math.min(
  LMU_SOURCE_FRAME_SIZE + LMU_SYNTHETIC_METADATA_MAX_BYTES,
  LMU_SOURCE_FRAME_V2_SIZE - 1,
);

export function canHandleLMUSourceFrame(buffer: Buffer): boolean {
  if (buffer.length < LMU_SOURCE_FRAME_HEADER_SIZE || buffer.length > LMU_MAX_SOURCE_FRAME_SIZE || !buffer.subarray(0, LMU_SOURCE_FRAME_MAGIC.length).equals(LMU_SOURCE_FRAME_MAGIC)) return false;
  const version = buffer.readUInt16LE(8);
  if (version === 5) return isLMUPartitionPrimary(buffer);
  if (version === 1) return buffer.length === LMU_SOURCE_FRAME_SIZE;
  if (version === 2) return buffer.length === LMU_SOURCE_FRAME_V2_SIZE;
  if (version === 4) {
    return buffer.length > LMU_SOURCE_FRAME_SIZE &&
      buffer.length <= LMU_SYNTHETIC_FRAME_MAX_SIZE;
  }
  return version === 3 && buffer.length >= LMU_SOURCE_FRAME_V2_SIZE + CONTEXT_LENGTH_SIZE && buffer.readUInt32LE(LMU_SOURCE_FRAME_V2_SIZE) === buffer.length - LMU_SOURCE_FRAME_V2_SIZE - CONTEXT_LENGTH_SIZE;
}
