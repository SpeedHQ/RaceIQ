export interface PvsRecord {
  index: number;
  guid: string;
  position: [number, number, number];
  matrix3: Float32Array;
  prev: number;
  next: number;
}

export interface PvsFile {
  version: number;
  recordOffset: number;
  recordSize: number;
  records: PvsRecord[];
}

const RECORD_SIZE_BY_VERSION = new Map<number, number>([
  [0x83, 160],
  [0x84, 164],
]);
const OFF_INDEX = 8;
const OFF_POSITION = 22;
const OFF_MATRIX = 34;
const OFF_PREV = 72;
const OFF_NEXT = 76;
const OFF_GUID = 123;
const MIN_RECORDS = 12;

function halfToFloat(h: number): number {
  const sign = (h & 0x8000) >> 15;
  const exp = (h & 0x7c00) >> 10;
  const frac = h & 0x03ff;
  let value: number;
  if (exp === 0) value = (frac / 1024) * Math.pow(2, -14);
  else if (exp === 0x1f) value = frac ? NaN : Infinity;
  else value = (1 + frac / 1024) * Math.pow(2, exp - 15);
  return sign ? -value : value;
}

function readGuid(view: DataView, off: number): string {
  const hex = (n: number, width: number) => n.toString(16).padStart(width, "0");
  const d1 = view.getUint32(off, true);
  const d2 = view.getUint16(off + 4, true);
  const d3 = view.getUint16(off + 6, true);
  let d4 = "";
  for (let i = 8; i < 10; i++) d4 += hex(view.getUint8(off + i), 2);
  let d5 = "";
  for (let i = 10; i < 16; i++) d5 += hex(view.getUint8(off + i), 2);
  return `${hex(d1, 8)}-${hex(d2, 4)}-${hex(d3, 4)}-${d4}-${d5}`;
}

function locateRecordTable(
  view: DataView,
  length: number,
  recordSize: number,
): { offset: number; count: number } | null {
  let best: { offset: number; count: number } | null = null;
  for (let off = 0; off + MIN_RECORDS * recordSize <= length; off++) {
    if (view.getUint32(off + OFF_INDEX, true) !== 0) continue;
    let count = 1;
    while (
      off + count * recordSize + 12 <= length &&
      view.getUint32(off + count * recordSize + OFF_INDEX, true) === count
    ) {
      count++;
    }
    if (count >= 1000) return { offset: off, count };
    if (count >= MIN_RECORDS && (!best || count > best.count)) best = { offset: off, count };
  }
  return best;
}

export function decodePvs(bytes: Uint8Array): PvsFile {
  if (bytes.byteLength < 64) throw new Error("FM PVS: input too small");
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== "SVPF") throw new Error(`FM PVS: expected SVPF magic, got "${magic}"`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  const recordSize = RECORD_SIZE_BY_VERSION.get(version);
  if (!recordSize) throw new Error(`FM PVS: unsupported version 0x${version.toString(16)}`);
  const table = locateRecordTable(view, bytes.byteLength, recordSize);
  if (!table) throw new Error("FM PVS: placement record table not found");

  const records: PvsRecord[] = new Array(table.count);
  for (let i = 0; i < table.count; i++) {
    const off = table.offset + i * recordSize;
    const matrix3 = new Float32Array(9);
    for (let j = 0; j < 9; j++) matrix3[j] = halfToFloat(view.getUint16(off + OFF_MATRIX + j * 2, true));
    records[i] = {
      index: view.getUint32(off + OFF_INDEX, true),
      guid: readGuid(view, off + OFF_GUID),
      position: [
        view.getFloat32(off + OFF_POSITION, true),
        view.getFloat32(off + OFF_POSITION + 4, true),
        view.getFloat32(off + OFF_POSITION + 8, true),
      ],
      matrix3,
      prev: view.getUint32(off + OFF_PREV, true),
      next: view.getUint32(off + OFF_NEXT, true),
    };
  }
  return { version, recordOffset: table.offset, recordSize, records };
}
