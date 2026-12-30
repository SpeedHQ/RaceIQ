import { ACC_BROADCAST_CAPTURE_MAGIC } from "../acc/broadcast-capture";
import {
  accBroadcastRecord, decodeParserBootstrapPayload, encodeParserBootstrapFrame, encodeSegmentBoundaryFrame, encodeSegmentContextEndFrame,
  encodeSegmentContextFrame, encodeSessionClockAnchor, decodeSessionClockAnchorPayload, META_FRAME_MAGIC, segmentMarkerKind, type SessionCaptureRecord,
} from "./framing";

const META_HEADER_BYTES = 8;
const SEGMENT_MARKER_BYTES = 8;

type MetaCaptureRecord = Exclude<SessionCaptureRecord, { kind: "frame" }>;

/** The record exactly as it is stored in a capture. */
export function encodeMetaRecord(record: MetaCaptureRecord): Buffer {
  switch (record.kind) {
    case "clock-anchor": return encodeSessionClockAnchor(record.frameTimeMs, record.utcTimeMs);
    case "segment-boundary": return encodeSegmentBoundaryFrame();
    case "segment-context": return encodeSegmentContextFrame();
    case "segment-context-end": return encodeSegmentContextEndFrame();
    case "parser-bootstrap": return encodeParserBootstrapFrame(record.gameId, record.payload);
    default: return record.bytes;
  }
}

/** Decodes one stored record that is not a frame; `bytes` must hold exactly that record. */
export function decodeMetaRecord(bytes: Buffer, offset: number): MetaCaptureRecord {
  if (bytes.length < META_HEADER_BYTES || bytes.readUInt32LE(0) !== META_FRAME_MAGIC || bytes.readUInt32LE(4) !== bytes.length - META_HEADER_BYTES) {
    throw new Error(`Invalid capture metadata at ${offset}`);
  }
  const endOffset = offset + bytes.length;
  const payload = bytes.subarray(META_HEADER_BYTES);
  const anchor = decodeSessionClockAnchorPayload(payload);
  if (anchor) return { ...anchor, offset, endOffset };
  if (payload.length >= 4 && payload.readUInt32LE(0) === ACC_BROADCAST_CAPTURE_MAGIC) {
    return accBroadcastRecord(payload, offset, endOffset, bytes);
  }
  const marker = payload.length === SEGMENT_MARKER_BYTES ? segmentMarkerKind(payload) : null;
  if (marker) return { kind: marker, offset, endOffset };
  const bootstrap = decodeParserBootstrapPayload(payload);
  return bootstrap ? { ...bootstrap, offset, endOffset } : { kind: "metadata", offset, endOffset, bytes };
}
