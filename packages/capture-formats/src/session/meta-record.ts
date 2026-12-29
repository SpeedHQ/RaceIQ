import { ACC_BROADCAST_CAPTURE_MAGIC, decodeAccBroadcastCaptureRecord } from "../acc/broadcast-capture";
import {
  decodeParserBootstrapPayload, encodeParserBootstrapFrame, encodeSegmentBoundaryFrame, encodeSegmentContextEndFrame, encodeSegmentContextFrame,
  META_FRAME_MAGIC, SEGMENT_BOUNDARY_MAGIC, SEGMENT_BOUNDARY_VERSION, SEGMENT_CONTEXT_END_MAGIC, SEGMENT_CONTEXT_MAGIC, SEGMENT_CONTEXT_VERSION,
  type SessionCaptureRecord,
} from "./framing";

const META_HEADER_BYTES = 8;
const SEGMENT_MARKER_BYTES = 8;

type MetaCaptureRecord = Exclude<SessionCaptureRecord, { kind: "frame" }>;

/** The record exactly as it is stored in a capture. */
export function encodeMetaRecord(record: MetaCaptureRecord): Buffer {
  switch (record.kind) {
    case "segment-boundary": return encodeSegmentBoundaryFrame();
    case "segment-context": return encodeSegmentContextFrame();
    case "segment-context-end": return encodeSegmentContextEndFrame();
    case "parser-bootstrap": return encodeParserBootstrapFrame(record.gameId, record.payload);
    default: return record.bytes;
  }
}

function segmentMarkerKind(payload: Buffer): "segment-boundary" | "segment-context" | "segment-context-end" | null {
  if (payload.length !== SEGMENT_MARKER_BYTES) return null;
  const magic = payload.readUInt32LE(0);
  const version = payload.readUInt32LE(4);
  if (magic === SEGMENT_BOUNDARY_MAGIC && version === SEGMENT_BOUNDARY_VERSION) return "segment-boundary";
  if (magic === SEGMENT_CONTEXT_MAGIC && version === SEGMENT_CONTEXT_VERSION) return "segment-context";
  if (magic === SEGMENT_CONTEXT_END_MAGIC && version === SEGMENT_CONTEXT_VERSION) return "segment-context-end";
  return null;
}

/** Decodes one stored record that is not a frame; `bytes` must hold exactly that record. */
export function decodeMetaRecord(bytes: Buffer, offset: number): MetaCaptureRecord {
  if (bytes.length < META_HEADER_BYTES || bytes.readUInt32LE(0) !== META_FRAME_MAGIC || bytes.readUInt32LE(4) !== bytes.length - META_HEADER_BYTES) {
    throw new Error(`Invalid capture metadata at ${offset}`);
  }
  const endOffset = offset + bytes.length;
  const payload = bytes.subarray(META_HEADER_BYTES);
  if (payload.length >= 4 && payload.readUInt32LE(0) === ACC_BROADCAST_CAPTURE_MAGIC) {
    try {
      return { kind: "acc-broadcast", offset, endOffset, bytes, batch: decodeAccBroadcastCaptureRecord(payload) };
    } catch (error) {
      return { kind: "acc-broadcast-malformed", offset, endOffset, bytes, reason: error instanceof Error ? error.message : "invalid ACCB record" };
    }
  }
  const marker = segmentMarkerKind(payload);
  if (marker) return { kind: marker, offset, endOffset };
  const bootstrap = decodeParserBootstrapPayload(payload);
  return bootstrap ? { ...bootstrap, offset, endOffset } : { kind: "metadata", offset, endOffset, bytes };
}
