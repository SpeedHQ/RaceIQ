const POSITION_SLOTS = 34;
const MAIN_SYMBOLS = 256 + POSITION_SLOTS * 8;
const LENGTH_SYMBOLS = 249;
const FRAME_SIZE = 32768;

const EXTRA_BITS = new Uint8Array(POSITION_SLOTS + 1);
const POSITION_BASE = new Uint32Array(POSITION_SLOTS + 2);
for (let i = 0; i <= POSITION_SLOTS; i++) EXTRA_BITS[i] = i < 4 ? 0 : Math.min(17, (i >> 1) - 1);
for (let i = 0; i <= POSITION_SLOTS; i++) POSITION_BASE[i + 1] = POSITION_BASE[i] + (1 << EXTRA_BITS[i]);

interface HuffTable {
  table: Int32Array;
  bits: number;
}

function buildTable(lengths: ArrayLike<number>, count: number): HuffTable {
  let bits = 0;
  for (let i = 0; i < count; i++) if (lengths[i] > bits) bits = lengths[i];
  const table = new Int32Array(1 << bits);
  let code = 0;
  for (let len = 1; len <= bits; len++) {
    for (let sym = 0; sym < count; sym++) {
      if (lengths[sym] !== len) continue;
      const shift = bits - len;
      const start = code << shift;
      const end = start + (1 << shift);
      if (end > table.length) throw new Error("LZX: oversubscribed Huffman code");
      table.fill((sym << 5) | len, start, end);
      code++;
    }
    code <<= 1;
  }
  return { table, bits };
}

export function lzxPrefixPayloadBytes(outSize: number): number {
  return (Math.ceil(outSize / FRAME_SIZE) + 1) * (5 + 0xffff);
}

function endOrThrow(truncated: boolean, message: string): void {
  if (!truncated) throw new Error(message);
}

function chunkPayloadSize(data: Uint8Array, p: number, header: number): number {
  return header === 5 ? (data[p + 3]! << 8) | data[p + 4]! : (data[p]! << 8) | data[p + 1]!;
}

function joinParts(parts: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let o = 0;
  for (const part of parts) {
    out.set(part, o);
    o += part.length;
  }
  return out;
}

function readChunks(data: Uint8Array, truncated = false): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;
  let p = 0;
  while (p < data.length) {
    const header = data[p] === 0xff ? 5 : 2;
    if (p + header > data.length) {
      endOrThrow(truncated, "LZX: truncated chunk header");
      break;
    }
    const csize = chunkPayloadSize(data, p, header);
    p += header;
    if (csize === 0) break;
    if (p + csize > data.length) {
      endOrThrow(truncated, "LZX: chunk overruns payload");
      break;
    }
    parts.push(data.subarray(p, p + csize));
    total += csize;
    p += csize;
  }
  return joinParts(parts, total);
}

class BitReader {
  buf = 0;
  n = 0;
  p = 0;
  constructor(readonly data: Uint8Array) {}

  load(): void {
    const d = this.data;
    const word = this.p + 1 < d.length ? d[this.p] | (d[this.p + 1] << 8) : this.p < d.length ? d[this.p] : 0;
    this.p += 2;
    this.buf = (this.buf << 16) | word;
    this.n += 16;
  }

  read(k: number): number {
    if (k === 0) return 0;
    if (this.n < k) this.load();
    this.n -= k;
    const v = (this.buf >>> this.n) & ((1 << k) - 1);
    this.buf &= (1 << this.n) - 1;
    return v;
  }

  decode(t: HuffTable): number {
    if (this.n < 16) this.load();
    const e = t.table[(this.buf >>> (this.n - t.bits)) & ((1 << t.bits) - 1)];
    const len = e & 31;
    if (len === 0) throw new Error("LZX: invalid Huffman code");
    this.n -= len;
    this.buf &= (1 << this.n) - 1;
    return e >> 5;
  }

  alignWord(): void {
    this.n -= this.n % 16;
    this.buf &= (1 << this.n) - 1;
  }

  consumedBits(): number {
    return this.p * 8 - this.n;
  }
}

function wrapLength(value: number): number {
  return ((value % 17) + 17) % 17;
}

function fillLengths(lens: Uint8Array, x: number, last: number, count: number, value: number): number {
  const end = Math.min(last, x + count);
  lens.fill(value, x, end);
  return end;
}

function readLengths(b: BitReader, lens: Uint8Array, first: number, last: number): void {
  const pre = new Uint8Array(20);
  for (let i = 0; i < 20; i++) pre[i] = b.read(4);
  const tree = buildTable(pre, 20);
  let x = first;
  while (x < last) {
    const z = b.decode(tree);
    if (z === 17) {
      x = fillLengths(lens, x, last, b.read(4) + 4, 0);
    } else if (z === 18) {
      x = fillLengths(lens, x, last, b.read(5) + 20, 0);
    } else if (z === 19) {
      const count = b.read(1) + 4;
      const d = b.decode(tree);
      x = fillLengths(lens, x, last, count, wrapLength(lens[x] - d));
    } else {
      lens[x] = wrapLength(lens[x] - z);
      x++;
    }
  }
}

function readUint32LE(data: Uint8Array, offset: number): number {
  if (offset + 4 > data.length) throw new Error("LZX: uncompressed R value out of bounds");
  return (data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24)) >>> 0;
}

function readAlignedTable(b: BitReader): HuffTable {
  const lengths = new Uint8Array(8);
  for (let i = 0; i < 8; i++) lengths[i] = b.read(3);
  return buildTable(lengths, 8);
}

class LzxBlocks {
  readonly b: BitReader;
  readonly R = [1, 1, 1];
  btype = 0;
  brem = 0;
  main!: HuffTable;
  length!: HuffTable;
  private aligned!: HuffTable;
  private wordBase = 0;
  private readonly mainLens = new Uint8Array(MAIN_SYMBOLS);
  private readonly lenLens = new Uint8Array(LENGTH_SYMBOLS);

  constructor(private readonly payload: Uint8Array) {
    this.b = new BitReader(payload);
    if (this.b.read(1)) {
      this.b.read(16);
      this.b.read(16);
    }
  }

  beginBlock(pos: number): void {
    const { b } = this;
    this.btype = b.read(3);
    this.brem = (b.read(16) << 8) | b.read(8);
    if (this.btype === 2) this.aligned = readAlignedTable(b);
    if (this.btype === 1 || this.btype === 2) this.readTrees();
    else if (this.btype === 3) this.beginUncompressed();
    else throw new Error(`LZX: bad block type ${this.btype} at output ${pos}`);
  }

  private readTrees(): void {
    const { b, mainLens, lenLens } = this;
    readLengths(b, mainLens, 0, 256);
    readLengths(b, mainLens, 256, MAIN_SYMBOLS);
    this.main = buildTable(mainLens, MAIN_SYMBOLS);
    readLengths(b, lenLens, 0, LENGTH_SYMBOLS);
    this.length = buildTable(lenLens, LENGTH_SYMBOLS);
  }

  private beginUncompressed(): void {
    const { b, payload, R } = this;
    const consumed = b.consumedBits() - this.wordBase * 8;
    const rem = consumed % 16;
    const dataBit = rem === 0 ? consumed + 16 : consumed + 16 - rem;
    b.p = this.wordBase + (dataBit >> 3);
    b.n = 0;
    b.buf = 0;
    for (let k = 0; k < 3; k++) {
      R[k] = readUint32LE(payload, b.p);
      b.p += 4;
    }
  }

  takeUncompressed(n: number): number {
    const { b } = this;
    if (b.p + n > this.payload.length) throw new Error("LZX: uncompressed block overruns payload");
    const from = b.p;
    b.p += n;
    this.brem -= n;
    if (this.brem === 0) this.wordBase = b.p;
    return from;
  }

  matchLength(symbol: number): number {
    let length = symbol & 7;
    if (length === 7) length += this.b.decode(this.length);
    return length + 2;
  }

  matchOffset(slot: number): number {
    const { R } = this;
    if (slot > 2) {
      const off = this.readNewOffset(slot);
      R[2] = R[1];
      R[1] = R[0];
      R[0] = off;
      return off;
    }
    if (slot === 0) return R[0];
    const recent = slot === 1 ? 1 : 2;
    const off = R[recent];
    R[recent] = R[0];
    R[0] = off;
    return off;
  }

  private readNewOffset(slot: number): number {
    const ex = EXTRA_BITS[slot];
    const base = POSITION_BASE[slot] - 2;
    if (this.btype === 2) return this.readAlignedOffset(ex, base);
    return slot !== 3 ? base + this.b.read(ex) : 1;
  }

  private readAlignedOffset(ex: number, base: number): number {
    const { b } = this;
    if (ex > 3) {
      const high = b.read(ex - 3) << 3;
      return base + high + b.decode(this.aligned);
    }
    if (ex === 3) return base + b.decode(this.aligned);
    return ex > 0 ? base + b.read(ex) : 1;
  }
}

function matchStart(pos: number, off: number): number {
  const start = pos - off;
  if (start < 0) throw new Error(`LZX: match offset ${off} before start at output ${pos}`);
  return start;
}

function decodeVerbatimRun(blocks: LzxBlocks, out: Uint8Array, pos: number, target: number, outSize: number): number {
  const { b, main } = blocks;
  while (pos < target) {
    const symbol = b.decode(main);
    if (symbol < 256) {
      out[pos++] = symbol;
      continue;
    }
    const slotSymbol = symbol - 256;
    const length = blocks.matchLength(slotSymbol);
    const off = blocks.matchOffset(slotSymbol >> 3);
    let s = matchStart(pos, off);
    const end = Math.min(pos + length, outSize);
    while (pos < end) out[pos++] = out[s++];
  }
  return pos;
}

function lzxDecodeStream(payload: Uint8Array, outSize: number): Uint8Array {
  const out = new Uint8Array(outSize);
  const blocks = new LzxBlocks(payload);
  let pos = 0;
  while (pos < outSize) {
    const frameEnd = Math.min(pos + FRAME_SIZE, outSize);
    while (pos < frameEnd) {
      if (blocks.brem === 0) blocks.beginBlock(pos);
      const n = Math.min(blocks.brem, frameEnd - pos);
      if (blocks.btype === 3) {
        const from = blocks.takeUncompressed(n);
        out.set(payload.subarray(from, from + n), pos);
        pos += n;
        continue;
      }
      const start = pos;
      pos = decodeVerbatimRun(blocks, out, pos, pos + n, outSize);
      blocks.brem -= pos - start;
    }
    blocks.b.alignWord();
  }
  return out;
}

function compactHeaderSize(data: Uint8Array, p: number): number {
  if (data[p] === 0xff) {
    if (p + 5 > data.length) throw new Error("LZX: truncated extended chunk header");
    return 5;
  }
  if (p + 2 > data.length) throw new Error("LZX: truncated chunk header");
  return 2;
}

function compactChunks(data: Uint8Array): Uint8Array {
  let p = 0;
  let dest = 0;
  while (p < data.length) {
    const header = compactHeaderSize(data, p);
    const csize = chunkPayloadSize(data, p, header);
    p += header;
    if (csize === 0) break;
    if (p + csize > data.length) throw new Error("LZX: chunk overruns payload");
    if (dest !== p) data.copyWithin(dest, p, p + csize);
    dest += csize;
    p += csize;
  }
  return data.subarray(0, dest);
}

const WINDOW_BITS = 17;
const WINDOW_SIZE = 1 << WINDOW_BITS;
const WINDOW_MASK = WINDOW_SIZE - 1;
const FLUSH_SIZE = 65536;

class WindowSink {
  readonly window = new Uint8Array(WINDOW_SIZE);
  private readonly flushBuffer = new Uint8Array(FLUSH_SIZE + 512);
  private flushed = 0;
  private nextFlush = FLUSH_SIZE;

  constructor(private readonly onChunk: (chunk: Uint8Array) => void) {}

  flush(end: number): void {
    while (this.flushed < end) {
      const count = Math.min(FLUSH_SIZE, end - this.flushed);
      const start = this.flushed & WINDOW_MASK;
      const first = Math.min(count, WINDOW_SIZE - start);
      this.flushBuffer.set(this.window.subarray(start, start + first), 0);
      if (first < count) this.flushBuffer.set(this.window.subarray(0, count - first), first);
      this.onChunk(this.flushBuffer.subarray(0, count));
      this.flushed += count;
    }
    this.nextFlush = this.flushed + FLUSH_SIZE;
  }

  flushIfDue(pos: number): void {
    if (pos >= this.nextFlush) this.flush(pos);
  }

  flushRemainder(outSize: number): void {
    if (this.flushed < outSize) this.flush(outSize);
  }
}

function decodeWindowRun(blocks: LzxBlocks, sink: WindowSink, pos: number, target: number, outSize: number): number {
  const { b, main } = blocks;
  const { window } = sink;
  while (pos < target) {
    const symbol = b.decode(main);
    if (symbol < 256) {
      window[pos & WINDOW_MASK] = symbol;
      pos++;
      sink.flushIfDue(pos);
      continue;
    }
    const slotSymbol = symbol - 256;
    const length = blocks.matchLength(slotSymbol);
    const off = blocks.matchOffset(slotSymbol >> 3);
    let s = matchStart(pos, off);
    const end = Math.min(pos + length, outSize);
    while (pos < end) {
      window[pos & WINDOW_MASK] = window[s & WINDOW_MASK];
      pos++;
      s++;
    }
  }
  return pos;
}

function lzxDecodeToChunks(payload: Uint8Array, outSize: number, onChunk: (chunk: Uint8Array) => void): void {
  const sink = new WindowSink(onChunk);
  const blocks = new LzxBlocks(payload);
  let pos = 0;
  while (pos < outSize) {
    const frameEnd = Math.min(pos + FRAME_SIZE, outSize);
    while (pos < frameEnd) {
      if (blocks.brem === 0) blocks.beginBlock(pos);
      const n = Math.min(blocks.brem, frameEnd - pos);
      if (blocks.btype === 3) {
        const from = blocks.takeUncompressed(n);
        for (let i = 0; i < n; i++) sink.window[(pos + i) & WINDOW_MASK] = payload[from + i]!;
        pos += n;
        sink.flushIfDue(pos);
        continue;
      }
      const start = pos;
      pos = decodeWindowRun(blocks, sink, pos, pos + n, outSize);
      blocks.brem -= pos - start;
    }
    blocks.b.alignWord();
    sink.flushIfDue(pos);
  }
  sink.flushRemainder(outSize);
}

export function lzxDecompress(data: Uint8Array, outSize: number, truncated = false): Uint8Array {
  return lzxDecodeStream(readChunks(data, truncated), outSize);
}

export function lzxDecompressToChunks(data: Uint8Array, outSize: number, onChunk: (chunk: Uint8Array) => void): void {
  lzxDecodeToChunks(compactChunks(data), outSize, onChunk);
}
