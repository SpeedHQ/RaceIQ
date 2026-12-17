import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { lzxDecompress, lzxDecompressToChunks, lzxPrefixPayloadBytes } from "./lzx";
import type { FmDedupe } from "./dedupe";

export interface FmArchiveEntry {
  name: string;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  stub: boolean;
}

interface FmArchiveOpenOptions {
  dedupe?: FmDedupe;
}

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const STUB_EXTRA_ID = 0xc0e3;
const ZIP64_EXTRA_ID = 0x0001;
const MAX_EOCD_SIZE = 0xffff + 22;

export function readRange(fd: number, position: number, length: number): Buffer {
  const buffer = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    const read = readSync(fd, buffer, offset, length - offset, position + offset);
    if (read <= 0) throw new Error("FM archive: unexpected end of file");
    offset += read;
  }
  return buffer;
}

function safeOffset(value: bigint, label: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error(`FM archive: ${label} out of range`);
  return n;
}

function findEndOfCentralDirectory(tail: Buffer): number {
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== EOCD_SIGNATURE) continue;
    if (i + 22 + tail.readUInt16LE(i + 20) !== tail.length) continue;
    return i;
  }
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD_SIGNATURE) return i;
  }
  throw new Error("FM archive: end of central directory not found");
}

interface DirectoryLocation {
  total: number;
  cdSize: number;
  cdOffset: number;
}

function readZip64Directory(fd: number, eocdOffset: number): DirectoryLocation {
  if (eocdOffset < 20) throw new Error("FM archive: ZIP64 locator missing");
  const locator = readRange(fd, eocdOffset - 20, 20);
  if (locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE) {
    throw new Error("FM archive: ZIP64 locator missing");
  }
  const zip64Offset = safeOffset(locator.readBigUInt64LE(8), "ZIP64 directory offset");
  const record = readRange(fd, zip64Offset, 56);
  if (record.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
    throw new Error("FM archive: bad ZIP64 end of central directory");
  }
  return {
    total: safeOffset(record.readBigUInt64LE(32), "entry count"),
    cdSize: safeOffset(record.readBigUInt64LE(40), "central directory size"),
    cdOffset: safeOffset(record.readBigUInt64LE(48), "central directory offset"),
  };
}

function readDirectoryLocation(fd: number, tail: Buffer, tailStart: number, eocd: number): DirectoryLocation {
  const location = {
    total: tail.readUInt16LE(eocd + 10),
    cdSize: tail.readUInt32LE(eocd + 12),
    cdOffset: tail.readUInt32LE(eocd + 16),
  };
  if (location.total === 0xffff || location.cdSize === 0xffffffff || location.cdOffset === 0xffffffff) {
    return readZip64Directory(fd, tailStart + eocd);
  }
  return location;
}

interface Zip64Cursor {
  pos: number;
  end: number;
}

function readZip64Value(cd: Buffer, cursor: Zip64Cursor, value: number, label: string): number {
  if (value !== 0xffffffff) return value;
  if (cursor.pos + 8 > cursor.end) throw new Error("FM archive: truncated ZIP64 extra");
  const resolved = safeOffset(cd.readBigUInt64LE(cursor.pos), label);
  cursor.pos += 8;
  return resolved;
}

function applyZip64Extra(cd: Buffer, start: number, end: number, entry: FmArchiveEntry): void {
  const cursor = { pos: start, end };
  entry.uncompressedSize = readZip64Value(cd, cursor, entry.uncompressedSize, "uncompressed size");
  entry.compressedSize = readZip64Value(cd, cursor, entry.compressedSize, "compressed size");
  entry.localOffset = readZip64Value(cd, cursor, entry.localOffset, "local header offset");
}

function readExtraFields(cd: Buffer, extraStart: number, extraEnd: number, entry: FmArchiveEntry): void {
  let ep = extraStart;
  while (ep + 4 <= extraEnd) {
    const id = cd.readUInt16LE(ep);
    const size = cd.readUInt16LE(ep + 2);
    const dataStart = ep + 4;
    if (dataStart + size > extraEnd) break;
    if (id === STUB_EXTRA_ID) entry.stub = true;
    else if (id === ZIP64_EXTRA_ID) applyZip64Extra(cd, dataStart, dataStart + size, entry);
    ep = dataStart + size;
  }
}

function readCentralEntry(cd: Buffer, p: number): { entry: FmArchiveEntry; next: number } {
  if (p + 46 > cd.length || cd.readUInt32LE(p) !== CENTRAL_SIGNATURE) {
    throw new Error("FM archive: bad central directory entry");
  }
  const nameLength = cd.readUInt16LE(p + 28);
  const extraLength = cd.readUInt16LE(p + 30);
  const commentLength = cd.readUInt16LE(p + 32);
  const nameStart = p + 46;
  const extraStart = nameStart + nameLength;
  const extraEnd = extraStart + extraLength;
  const next = extraEnd + commentLength;
  const entry: FmArchiveEntry = {
    name: "",
    method: cd.readUInt16LE(p + 10),
    crc32: cd.readUInt32LE(p + 16),
    compressedSize: cd.readUInt32LE(p + 20),
    uncompressedSize: cd.readUInt32LE(p + 24),
    localOffset: cd.readUInt32LE(p + 42),
    stub: false,
  };
  if (next > cd.length) throw new Error("FM archive: truncated central directory entry");
  entry.name = cd.toString("utf8", nameStart, extraStart);
  readExtraFields(cd, extraStart, extraEnd, entry);
  return { entry, next };
}

export function readPositionedZipEntries(fd: number, fileSize: number): FmArchiveEntry[] {
  if (fileSize < 22) throw new Error("FM archive: file too small");
  const tailLength = Math.min(fileSize, MAX_EOCD_SIZE);
  const tailStart = fileSize - tailLength;
  const tail = readRange(fd, tailStart, tailLength);
  const eocd = findEndOfCentralDirectory(tail);
  const { total, cdSize, cdOffset } = readDirectoryLocation(fd, tail, tailStart, eocd);
  if (cdOffset + cdSize > fileSize) throw new Error("FM archive: central directory out of bounds");
  const cd = readRange(fd, cdOffset, cdSize);
  const entries: FmArchiveEntry[] = [];
  let p = 0;
  for (let i = 0; i < total; i++) {
    const { entry, next } = readCentralEntry(cd, p);
    entries.push(entry);
    p = next;
  }
  return entries;
}

export function decodeZipMemberData(
  method: number,
  payload: Uint8Array,
  uncompressedSize: number,
  name: string,
  limit = uncompressedSize,
): Uint8Array {
  const length = Math.min(limit, uncompressedSize);
  let data: Uint8Array;
  switch (method) {
    case 0:
      data = payload.subarray(0, length);
      break;
    case 8:
      data = inflateRawSync(payload).subarray(0, length);
      break;
    case 21:
      data = lzxDecompress(payload, length, length < uncompressedSize);
      break;
    default:
      throw new Error(`FM archive: unsupported method ${method} for member ${name}`);
  }
  if (length < uncompressedSize) {
    if (data.length !== length) throw new Error(`FM archive: short prefix for member ${name}`);
    return data;
  }
  if (data.length !== uncompressedSize) {
    throw new Error(`FM archive: size mismatch for member ${name} (${data.length} != ${uncompressedSize})`);
  }
  return data;
}

export function compressedPrefixBytes(method: number, compressedSize: number, uncompressedSize: number, limit: number): number {
  if (limit >= uncompressedSize || method === 8) return compressedSize;
  if (method === 0) return Math.min(compressedSize, limit);
  return Math.min(compressedSize, lzxPrefixPayloadBytes(limit));
}

export class FmArchive {
  private closed = false;
  private readonly map: Map<string, FmArchiveEntry>;

  private constructor(
    private readonly fd: number,
    private readonly fileSize: number,
    entries: FmArchiveEntry[],
    private readonly defaultDedupe?: FmDedupe,
  ) {
    this.map = new Map(entries.map(entry => [entry.name, entry]));
  }

  static open(path: string, options?: FmArchiveOpenOptions): FmArchive {
    const fd = openSync(path, "r");
    try {
      const fileSize = fstatSync(fd).size;
      const entries = readPositionedZipEntries(fd, fileSize);
      return new FmArchive(fd, fileSize, entries, options?.dedupe);
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  }

  entries(): ReadonlyMap<string, FmArchiveEntry> {
    return this.map;
  }

  has(name: string): boolean {
    return this.map.has(name);
  }

  entry(name: string): FmArchiveEntry | undefined {
    return this.map.get(name);
  }

  read(name: string, dedupe?: FmDedupe): Uint8Array {
    if (this.closed) throw new Error("FM archive: archive is closed");
    const entry = this.map.get(name);
    if (!entry) throw new Error(`FM archive: member "${name}" not found`);
    const store = dedupe ?? this.defaultDedupe;
    if (entry.stub) return this.resolveStub(entry, store);

    const payload = this.readPayload(entry);
    if (!payload) return this.resolveStub(entry, store);
    return decodeZipMemberData(entry.method, payload, entry.uncompressedSize, entry.name);
  }

  readPrefix(name: string, limit: number): Uint8Array {
    if (this.closed) throw new Error("FM archive: archive is closed");
    const entry = this.map.get(name);
    if (!entry) throw new Error(`FM archive: member "${name}" not found`);
    const payload = entry.stub ? null : this.readPayload(entry, limit);
    if (!payload) return this.resolveStub(entry, this.defaultDedupe, limit);
    return decodeZipMemberData(entry.method, payload, entry.uncompressedSize, entry.name, limit);
  }

  readStream(name: string, onChunk: (chunk: Uint8Array) => void): void {
    if (this.closed) throw new Error("FM archive: archive is closed");
    const entry = this.map.get(name);
    if (!entry) throw new Error(`FM archive: member "${name}" not found`);
    const payload = this.readPayload(entry);
    if (!payload) {
      onChunk(this.resolveStub(entry, this.defaultDedupe));
      return;
    }
    if (entry.method === 21) {
      lzxDecompressToChunks(payload, entry.uncompressedSize, onChunk);
      return;
    }
    onChunk(decodeZipMemberData(entry.method, payload, entry.uncompressedSize, entry.name));
  }

  private readPayload(entry: FmArchiveEntry, limit = entry.uncompressedSize): Uint8Array | null {
    let payload: Uint8Array | null = null;
    if (entry.localOffset + 30 <= this.fileSize) {
      const local = readRange(this.fd, entry.localOffset, 30);
      if (local.readUInt32LE(0) === LOCAL_SIGNATURE) {
        const dataStart = entry.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
        if (dataStart + entry.compressedSize <= this.fileSize) {
          const data = readRange(this.fd, dataStart, compressedPrefixBytes(entry.method, entry.compressedSize, entry.uncompressedSize, limit));
          const looksLikeStub =
            entry.compressedSize >= 4 && data.readUInt32LE(0) === LOCAL_SIGNATURE;
          if (!looksLikeStub) payload = data;
        }
      }
    }
    return payload;
  }

  private resolveStub(entry: FmArchiveEntry, store: FmDedupe | undefined, limit?: number): Uint8Array {
    if (!store) {
      throw new Error(`FM archive: member "${entry.name}" is a stub and no dedupe store was provided`);
    }
    return store.resolve(entry.crc32, entry.compressedSize, entry.uncompressedSize, limit);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    closeSync(this.fd);
  }
}
