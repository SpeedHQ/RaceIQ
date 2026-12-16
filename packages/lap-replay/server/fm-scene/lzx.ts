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

export function readChunks(data: Uint8Array, truncated = false): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;
  let p = 0;
  while (p < data.length) {
    let csize: number;
    const header = data[p] === 0xff ? 5 : 2;
    if (p + header > data.length) {
      if (truncated) break;
      throw new Error("LZX: truncated chunk header");
    }
    if (header === 5) {
      csize = (data[p + 3] << 8) | data[p + 4];
    } else {
      csize = (data[p] << 8) | data[p + 1];
    }
    p += header;
    if (csize === 0) break;
    if (p + csize > data.length) {
      if (truncated) break;
      throw new Error("LZX: chunk overruns payload");
    }
    parts.push(data.subarray(p, p + csize));
    total += csize;
    p += csize;
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const part of parts) {
    out.set(part, o);
    o += part.length;
  }
  return out;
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

function readLengths(b: BitReader, lens: Uint8Array, first: number, last: number): void {
  const pre = new Uint8Array(20);
  for (let i = 0; i < 20; i++) pre[i] = b.read(4);
  const tree = buildTable(pre, 20);
  let x = first;
  while (x < last) {
    const z = b.decode(tree);
    if (z === 17) {
      for (let c = b.read(4) + 4; c > 0 && x < last; c--) lens[x++] = 0;
    } else if (z === 18) {
      for (let c = b.read(5) + 20; c > 0 && x < last; c--) lens[x++] = 0;
    } else if (z === 19) {
      const c = b.read(1) + 4;
      const d = b.decode(tree);
      const v = (((lens[x] - d) % 17) + 17) % 17;
      for (let i = 0; i < c && x < last; i++) lens[x++] = v;
    } else {
      lens[x] = (((lens[x] - z) % 17) + 17) % 17;
      x++;
    }
  }
}

function readUint32LE(data: Uint8Array, offset: number): number {
  if (offset + 4 > data.length) throw new Error("LZX: uncompressed R value out of bounds");
  return (data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24)) >>> 0;
}

export function lzxDecodeStream(payload: Uint8Array, outSize: number): Uint8Array {
  const out = new Uint8Array(outSize);
  const mainLens = new Uint8Array(MAIN_SYMBOLS);
  const lenLens = new Uint8Array(LENGTH_SYMBOLS);
  const R = [1, 1, 1];
  let btype = 0;
  let brem = 0;
  let wordBase = 0;
  let main!: HuffTable;
  let length!: HuffTable;
  let aligned!: HuffTable;
  const b = new BitReader(payload);
  let pos = 0;

  if (b.read(1)) {
    b.read(16);
    b.read(16);
  }

  while (pos < outSize) {
    const frameEnd = Math.min(pos + FRAME_SIZE, outSize);
    while (pos < frameEnd) {
      if (brem === 0) {
        btype = b.read(3);
        brem = (b.read(16) << 8) | b.read(8);
        if (btype === 2) {
          const al = new Uint8Array(8);
          for (let i = 0; i < 8; i++) al[i] = b.read(3);
          aligned = buildTable(al, 8);
        }
        if (btype === 1 || btype === 2) {
          readLengths(b, mainLens, 0, 256);
          readLengths(b, mainLens, 256, MAIN_SYMBOLS);
          main = buildTable(mainLens, MAIN_SYMBOLS);
          readLengths(b, lenLens, 0, LENGTH_SYMBOLS);
          length = buildTable(lenLens, LENGTH_SYMBOLS);
        } else if (btype === 3) {
          const consumed = b.consumedBits() - wordBase * 8;
          const rem = consumed % 16;
          const dataBit = rem === 0 ? consumed + 16 : consumed + 16 - rem;
          b.p = wordBase + (dataBit >> 3);
          b.n = 0;
          b.buf = 0;
          for (let k = 0; k < 3; k++) {
            R[k] = readUint32LE(payload, b.p);
            b.p += 4;
          }
        } else {
          throw new Error(`LZX: bad block type ${btype} at output ${pos}`);
        }
      }
      const n = Math.min(brem, frameEnd - pos);
      if (btype === 3) {
        if (b.p + n > payload.length) throw new Error("LZX: uncompressed block overruns payload");
        out.set(payload.subarray(b.p, b.p + n), pos);
        b.p += n;
        pos += n;
        brem -= n;
        if (brem === 0) wordBase = b.p;
        continue;
      }
      const start = pos;
      const target = pos + n;
      while (pos < target) {
        let me = b.decode(main);
        if (me < 256) {
          out[pos++] = me;
          continue;
        }
        me -= 256;
        let ml = me & 7;
        if (ml === 7) ml += b.decode(length);
        ml += 2;
        const mo = me >> 3;
        let off: number;
        if (mo > 2) {
          const ex = EXTRA_BITS[mo];
          off = POSITION_BASE[mo] - 2;
          if (btype === 2) {
            if (ex > 3) {
              off += b.read(ex - 3) << 3;
              off += b.decode(aligned);
            } else if (ex === 3) off += b.decode(aligned);
            else if (ex > 0) off += b.read(ex);
            else off = 1;
          } else if (mo !== 3) off += b.read(ex);
          else off = 1;
          R[2] = R[1];
          R[1] = R[0];
          R[0] = off;
        } else if (mo === 0) off = R[0];
        else if (mo === 1) {
          off = R[1];
          R[1] = R[0];
          R[0] = off;
        } else {
          off = R[2];
          R[2] = R[0];
          R[0] = off;
        }
        let s = pos - off;
        if (s < 0) throw new Error(`LZX: match offset ${off} before start at output ${pos}`);
        const end = Math.min(pos + ml, outSize);
        while (pos < end) out[pos++] = out[s++];
      }
      brem -= pos - start;
    }
    b.alignWord();
  }
  return out;
}


function compactChunks(data: Uint8Array): Uint8Array {
  let p = 0;
  let dest = 0;
  while (p < data.length) {
    let csize: number;
    if (data[p] === 0xff) {
      if (p + 5 > data.length) throw new Error("LZX: truncated extended chunk header");
      csize = (data[p + 3]! << 8) | data[p + 4]!;
      p += 5;
    } else {
      if (p + 2 > data.length) throw new Error("LZX: truncated chunk header");
      csize = (data[p]! << 8) | data[p + 1]!;
      p += 2;
    }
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

export function lzxDecodeToChunks(payload: Uint8Array, outSize: number, onChunk: (chunk: Uint8Array) => void): void {
  const window = new Uint8Array(WINDOW_SIZE);
  const flushBuffer = new Uint8Array(FLUSH_SIZE + 512);
  const mainLens = new Uint8Array(MAIN_SYMBOLS);
  const lenLens = new Uint8Array(LENGTH_SYMBOLS);
  const R = [1, 1, 1];
  let btype = 0;
  let brem = 0;
  let wordBase = 0;
  let main!: HuffTable;
  let length!: HuffTable;
  let aligned!: HuffTable;
  const b = new BitReader(payload);
  let pos = 0;
  let flushed = 0;
  let nextFlush = FLUSH_SIZE;

  function flush(end: number): void {
    while (flushed < end) {
      const count = Math.min(FLUSH_SIZE, end - flushed);
      const start = flushed & WINDOW_MASK;
      const first = Math.min(count, WINDOW_SIZE - start);
      flushBuffer.set(window.subarray(start, start + first), 0);
      if (first < count) flushBuffer.set(window.subarray(0, count - first), first);
      onChunk(flushBuffer.subarray(0, count));
      flushed += count;
    }
    nextFlush = flushed + FLUSH_SIZE;
  }

  if (b.read(1)) {
    b.read(16);
    b.read(16);
  }

  while (pos < outSize) {
    const frameEnd = Math.min(pos + FRAME_SIZE, outSize);
    while (pos < frameEnd) {
      if (brem === 0) {
        btype = b.read(3);
        brem = (b.read(16) << 8) | b.read(8);
        if (btype === 2) {
          const al = new Uint8Array(8);
          for (let i = 0; i < 8; i++) al[i] = b.read(3);
          aligned = buildTable(al, 8);
        }
        if (btype === 1 || btype === 2) {
          readLengths(b, mainLens, 0, 256);
          readLengths(b, mainLens, 256, MAIN_SYMBOLS);
          main = buildTable(mainLens, MAIN_SYMBOLS);
          readLengths(b, lenLens, 0, LENGTH_SYMBOLS);
          length = buildTable(lenLens, LENGTH_SYMBOLS);
        } else if (btype === 3) {
          const consumed = b.consumedBits() - wordBase * 8;
          const rem = consumed % 16;
          const dataBit = rem === 0 ? consumed + 16 : consumed + 16 - rem;
          b.p = wordBase + (dataBit >> 3);
          b.n = 0;
          b.buf = 0;
          for (let k = 0; k < 3; k++) {
            R[k] = readUint32LE(payload, b.p);
            b.p += 4;
          }
        } else {
          throw new Error(`LZX: bad block type ${btype} at output ${pos}`);
        }
      }
      const n = Math.min(brem, frameEnd - pos);
      if (btype === 3) {
        if (b.p + n > payload.length) throw new Error("LZX: uncompressed block overruns payload");
        for (let i = 0; i < n; i++) window[(pos + i) & WINDOW_MASK] = payload[b.p + i]!;
        b.p += n;
        pos += n;
        brem -= n;
        if (brem === 0) wordBase = b.p;
        if (pos >= nextFlush) flush(pos);
        continue;
      }
      const start = pos;
      const target = pos + n;
      while (pos < target) {
        let me = b.decode(main);
        if (me < 256) {
          window[pos & WINDOW_MASK] = me;
          pos++;
          if (pos >= nextFlush) flush(pos);
          continue;
        }
        me -= 256;
        let ml = me & 7;
        if (ml === 7) ml += b.decode(length);
        ml += 2;
        const mo = me >> 3;
        let off: number;
        if (mo > 2) {
          const ex = EXTRA_BITS[mo];
          off = POSITION_BASE[mo] - 2;
          if (btype === 2) {
            if (ex > 3) {
              off += b.read(ex - 3) << 3;
              off += b.decode(aligned);
            } else if (ex === 3) off += b.decode(aligned);
            else if (ex > 0) off += b.read(ex);
            else off = 1;
          } else if (mo !== 3) off += b.read(ex);
          else off = 1;
          R[2] = R[1];
          R[1] = R[0];
          R[0] = off;
        } else if (mo === 0) off = R[0];
        else if (mo === 1) {
          off = R[1];
          R[1] = R[0];
          R[0] = off;
        } else {
          off = R[2];
          R[2] = R[0];
          R[0] = off;
        }
        let s = pos - off;
        if (s < 0) throw new Error(`LZX: match offset ${off} before start at output ${pos}`);
        const end = Math.min(pos + ml, outSize);
        while (pos < end) {
          window[pos & WINDOW_MASK] = window[s & WINDOW_MASK];
          pos++;
          s++;
        }
      }
      brem -= pos - start;
    }
    b.alignWord();
    if (pos >= nextFlush) flush(pos);
  }
  if (flushed < outSize) flush(outSize);
}

export function lzxDecompress(data: Uint8Array, outSize: number, truncated = false): Uint8Array {
  return lzxDecodeStream(readChunks(data, truncated), outSize);
}

export function lzxDecompressToChunks(data: Uint8Array, outSize: number, onChunk: (chunk: Uint8Array) => void): void {
  lzxDecodeToChunks(compactChunks(data), outSize, onChunk);
}
