/**
 * Raw iRacing SDK records stored in dump containers (version 3+) next to the
 * processed source frames. Every raw record payload starts with f64le wallMs
 * (Date.now()) and f64le monoMs (performance.now()) of the read, then:
 *   HEADER           raw 112-byte irsdk header
 *   VARIABLE_HEADERS raw variable-header block (count * 144 bytes)
 *   SESSION_INFO     i32le sessionInfoUpdate + raw session-info bytes (null padding kept)
 *   ROW              i32le tick + raw telemetry row (exactly header.bufferLength bytes)
 * Header/variable headers/session info are written only when they change.
 * Processed source-frame readers skip all of these.
 */
export const IRACING_RAW_RECORD_HEADER = 1;
export const IRACING_RAW_RECORD_VARIABLE_HEADERS = 2;
export const IRACING_RAW_RECORD_SESSION_INFO = 3;
export const IRACING_RAW_RECORD_ROW = 4;
export const IRACING_RAW_TIME_PREFIX_SIZE = 16;
export const IRACING_RAW_MAX_PAYLOAD = 4 * 1024 * 1024 + 64;

export interface IRacingRawRecord {
  type: number;
  wallMs: number;
  monoMs: number;
  /** Payload after the time prefix; a view into the dump buffer. */
  body: Buffer;
}

export function isIRacingRawRecordType(type: number): boolean {
  return type >= IRACING_RAW_RECORD_HEADER && type <= IRACING_RAW_RECORD_ROW;
}

/** `lead` is written before `body` inside the payload, so callers need not concatenate. */
export function encodeIRacingRawRecord(type: number, wallMs: number, monoMs: number, body: Buffer, lead?: Buffer): Buffer {
  const leadLength = lead?.length ?? 0;
  const out = Buffer.allocUnsafe(5 + IRACING_RAW_TIME_PREFIX_SIZE + leadLength + body.length);
  out.writeUInt8(type, 0);
  out.writeUInt32LE(IRACING_RAW_TIME_PREFIX_SIZE + leadLength + body.length, 1);
  out.writeDoubleLE(wallMs, 5);
  out.writeDoubleLE(monoMs, 13);
  lead?.copy(out, 21);
  body.copy(out, 21 + leadLength);
  return out;
}
