export interface BurgChunk {
  tag: string;
  flags: number;
  meta: number;
  offset: number;
  size: number;
}

const HEADER_SIZE = 20;
const ENTRY_SIZE = 24;

export function rev4CC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset + 3], bytes[offset + 2], bytes[offset + 1], bytes[offset]);
}

export function readBurgChunks(bytes: Uint8Array, totalLength = bytes.length): BurgChunk[] {
  if (bytes.length < HEADER_SIZE) throw new Error("burG: file too short");
  if (bytes[0] !== 0x62 || bytes[1] !== 0x75 || bytes[2] !== 0x72 || bytes[3] !== 0x47) {
    throw new Error("burG: bad magic");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(16, true);
  const tableEnd = HEADER_SIZE + count * ENTRY_SIZE;
  if (tableEnd > bytes.length) throw new Error("burG: chunk table out of bounds");
  const chunks: BurgChunk[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const p = HEADER_SIZE + i * ENTRY_SIZE;
    const chunk: BurgChunk = {
      tag: rev4CC(bytes, p),
      flags: view.getUint32(p + 4, true),
      meta: view.getUint32(p + 8, true),
      offset: view.getUint32(p + 12, true),
      size: view.getUint32(p + 16, true),
    };
    if (chunk.offset + chunk.size > totalLength) throw new Error(`burG: chunk ${chunk.tag} out of bounds`);
    chunks[i] = chunk;
  }
  return chunks;
}
