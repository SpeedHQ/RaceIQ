/**
 * Schema-free protobuf wire decoder for AC EVO `.carsetup` files.
 *
 * Byte spans are absolute offsets into the top-level file buffer so the writer
 * can surgically patch fields without re-encoding untouched bytes.
 */

interface Span {
  tagStart?: number;
  valueStart?: number;
  valueEnd?: number;
}

interface LenSpan extends Span {
  lenStart?: number;
  lenEnd?: number;
}

export type WireField =
  | ({ no: number; type: "varint"; value: string } & Span)
  | ({ no: number; type: "fixed64"; double: number } & Span)
  | ({ no: number; type: "float"; value: number } & Span)
  | ({ no: number; type: "message"; fields: WireField[] } & LenSpan)
  | ({ no: number; type: "string"; value: string } & LenSpan)
  | ({ no: number; type: "bytes"; hex: string; floats: number[] | null } & LenSpan);

export interface CarSetupFile {
  /** Preset identifier string if present (field #9). */
  presetId: string | null;
  /** Full decoded wire tree for inspection and semantic mapping. */
  raw: WireField[];
}

function readVarint(buf: Buffer, pos: number): [bigint, number] | null {
  let result = 0n;
  let shift = 0n;
  while (pos < buf.length) {
    const b = buf[pos]!;
    result |= BigInt(b & 0x7f) << shift;
    pos++;
    if ((b & 0x80) === 0) return [result, pos];
    shift += 7n;
    if (shift > 63n) return null;
  }
  return null;
}

/** Decode a length-delimited payload of N*4 bytes as packed floats, if plausible. */
function tryFloats(bytes: Buffer): number[] | null {
  if (bytes.length === 0 || bytes.length % 4 !== 0) return null;
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i += 4) {
    const f = bytes.readFloatLE(i);
    if (!Number.isFinite(f) || (f !== 0 && (Math.abs(f) < 1e-20 || Math.abs(f) > 1e12))) return null;
    out.push(f);
  }
  return out;
}

interface FieldTag {
  no: number;
  wire: number;
  start: number;
  end: number;
}

interface DecodedField {
  field: WireField;
  /** Offset just past the field, relative to the message being decoded. */
  end: number;
}

type FieldReader = (buf: Buffer, tag: FieldTag, depth: number, absOffset: number) => DecodedField | null;

type DecodedPayload =
  | { type: "message"; fields: WireField[] }
  | { type: "string"; value: string }
  | { type: "bytes"; hex: string; floats: number[] | null };

function readFieldTag(buf: Buffer, start: number): FieldTag | null {
  const tag = readVarint(buf, start);
  if (!tag) return null;
  const no = Number(tag[0] >> 3n);
  if (no === 0 || no > 10000) return null;
  return { no, wire: Number(tag[0] & 7n), start, end: tag[1] };
}

function absoluteSpan(tag: FieldTag, valueStart: number, valueEnd: number, absOffset: number): Span {
  return {
    tagStart: absOffset + tag.start,
    valueStart: absOffset + valueStart,
    valueEnd: absOffset + valueEnd,
  };
}

function readVarintField(buf: Buffer, tag: FieldTag, _depth: number, absOffset: number): DecodedField | null {
  const value = readVarint(buf, tag.end);
  if (!value) return null;
  const [decoded, end] = value;
  return { field: { no: tag.no, type: "varint", value: decoded.toString(), ...absoluteSpan(tag, tag.end, end, absOffset) }, end };
}

function readFixed64Field(buf: Buffer, tag: FieldTag, _depth: number, absOffset: number): DecodedField | null {
  const end = tag.end + 8;
  if (end > buf.length) return null;
  return { field: { no: tag.no, type: "fixed64", double: buf.readDoubleLE(tag.end), ...absoluteSpan(tag, tag.end, end, absOffset) }, end };
}

function readFloatField(buf: Buffer, tag: FieldTag, _depth: number, absOffset: number): DecodedField | null {
  const end = tag.end + 4;
  if (end > buf.length) return null;
  return { field: { no: tag.no, type: "float", value: buf.readFloatLE(tag.end), ...absoluteSpan(tag, tag.end, end, absOffset) }, end };
}

/** Wire type 2 does not say what it holds: prefer a nested message, then printable text, then raw bytes. */
function decodePayload(bytes: Buffer, depth: number, absOffset: number): DecodedPayload {
  const fields = bytes.length > 0 ? parseMessage(bytes, depth, absOffset) : [];
  if (fields) return { type: "message", fields };
  const text = bytes.toString("utf8");
  if (/^[\x20-\x7e\r\n\t]+$/.test(text)) return { type: "string", value: text };
  return { type: "bytes", hex: bytes.toString("hex"), floats: tryFloats(Buffer.from(bytes)) };
}

function readLengthDelimitedField(buf: Buffer, tag: FieldTag, depth: number, absOffset: number): DecodedField | null {
  const length = readVarint(buf, tag.end);
  if (!length) return null;
  const valueStart = length[1];
  const end = valueStart + Number(length[0]);
  if (end > buf.length) return null;
  const payload = decodePayload(buf.subarray(valueStart, end), depth + 1, absOffset + valueStart);
  return {
    field: {
      no: tag.no,
      ...payload,
      ...absoluteSpan(tag, valueStart, end, absOffset),
      lenStart: absOffset + tag.end,
      lenEnd: absOffset + valueStart,
    },
    end,
  };
}

/** Readers by protobuf wire type; the group types 3 and 4 never appear in these files. */
const FIELD_READERS: Partial<Record<number, FieldReader>> = {
  0: readVarintField,
  1: readFixed64Field,
  2: readLengthDelimitedField,
  5: readFloatField,
};

function parseMessage(buf: Buffer, depth = 0, absOffset = 0): WireField[] | null {
  if (depth > 16) return null;
  const fields: WireField[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const tag = readFieldTag(buf, pos);
    const decoded = tag && FIELD_READERS[tag.wire]?.(buf, tag, depth, absOffset);
    if (!decoded) return null;
    fields.push(decoded.field);
    pos = decoded.end;
  }
  return fields;
}

/** Parse a `.carsetup` buffer. Returns null if it is not valid wire format. */
export function parseCarSetup(data: Buffer): CarSetupFile | null {
  const raw = parseMessage(data);
  if (!raw) return null;
  const preset = raw.find(
    (field): field is Extract<WireField, { type: "string" }> => field.no === 9 && field.type === "string",
  );
  return { presetId: preset?.value ?? null, raw };
}
