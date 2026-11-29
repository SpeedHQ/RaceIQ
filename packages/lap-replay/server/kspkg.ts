import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";

const STEAM_ROOTS = [
  "C:\\Program Files (x86)\\Steam\\steamapps\\common",
  "C:\\SteamLibrary\\steamapps\\common",
  "D:\\SteamLibrary\\steamapps\\common",
  "E:\\SteamLibrary\\steamapps\\common",
];
const ENTRY_SIZE = 0x100;
const PATH_SIZE = 0xe0;
const TABLE_SIZES = [0x4_000_000, 0x2_000_000];
const XOR_KEY = Buffer.from([0xc1, 0x35, 0x11, 0x7d, 0xa9, 0x21, 0x97, 0x9f]);
export const FLAG_DIRECTORY = 1;
export const FLAG_XOR_CIPHER = 1 << 8;

export interface KspkgEntry {
  path: string;
  flags: number;
  isDirectory: boolean;
  size: number;
  offset: number;
  pathHash: bigint;
}

export function findContentKspkg(explicit?: string): string | null {
  const candidates = [
    explicit,
    process.env.AC_EVO_KSPKG,
    ...STEAM_ROOTS.map(root => join(root, "Assetto Corsa EVO", "content.kspkg")),
  ];
  return candidates.find(candidate => candidate && existsSync(candidate)) ?? null;
}

function xorInPlace(buffer: Buffer, entryOffset = 0): Buffer {
  for (let index = 0; index < buffer.length; index++) buffer[index] ^= XOR_KEY[(entryOffset + index) & 7];
  return buffer;
}

export function kspkgPathHash(path: string): bigint {
  const data = Buffer.from(path.toLowerCase().replace(/\//g, "\\"), "utf16le");
  let hash = 0xcbf29ce484222325n;
  for (const byte of data) hash = ((hash ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return hash;
}

function parseEntry(buffer: Buffer, offset: number): KspkgEntry | null {
  const pathHash = buffer.readBigUInt64LE(offset + 0xe8);
  if (pathHash === 0n) return null;
  const flags = buffer.readInt16LE(offset + 0xe4);
  const pathLength = buffer.readInt16LE(offset + 0xe6);
  if (pathLength <= 0 || pathLength > PATH_SIZE) return null;
  return {
    path: buffer.toString("ascii", offset, offset + pathLength),
    flags,
    isDirectory: (flags & FLAG_DIRECTORY) !== 0,
    size: Number(buffer.readBigInt64LE(offset + 0xf0)),
    offset: Number(buffer.readBigInt64LE(offset + 0xf8)),
    pathHash,
  };
}

export class Kspkg {
  private fd: number;
  private fileSize: number;
  readonly entries: KspkgEntry[] = [];
  private byHash = new Map<bigint, KspkgEntry>();

  private constructor(fd: number, fileSize: number) {
    this.fd = fd;
    this.fileSize = fileSize;
  }

  static open(path: string): Kspkg {
    const fd = openSync(path, "r");
    const pkg = new Kspkg(fd, fstatSync(fd).size);
    try { pkg.parseFileTable(); }
    catch (error) { closeSync(fd); throw error; }
    return pkg;
  }

  private readAt(offset: number, length: number): Buffer {
    const buffer = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
      const count = readSync(this.fd, buffer, read, length - read, offset + read);
      if (!count) throw new Error(`unexpected EOF at ${offset + read}`);
      read += count;
    }
    return buffer;
  }

  private detectTableSize(): number {
    for (const tableSize of TABLE_SIZES) {
      if (tableSize >= this.fileSize) continue;
      const probe = xorInPlace(this.readAt(this.fileSize - tableSize, ENTRY_SIZE));
      const entry = parseEntry(probe, 0);
      if (entry && /^[\x20-\x7e]+$/.test(entry.path)) return tableSize;
    }
    throw new Error("could not detect kspkg file table (not a content.kspkg?)");
  }

  private parseFileTable(): void {
    const tableSize = this.detectTableSize();
    const table = xorInPlace(this.readAt(this.fileSize - tableSize, tableSize));
    for (let offset = 0; offset + ENTRY_SIZE <= tableSize; offset += ENTRY_SIZE) {
      const entry = parseEntry(table, offset);
      if (!entry) break;
      this.entries.push(entry);
      this.byHash.set(entry.pathHash, entry);
    }
  }

  find(path: string): KspkgEntry | undefined { return this.byHash.get(kspkgPathHash(path)); }

  readFile(entry: KspkgEntry | string): Buffer {
    const found = typeof entry === "string" ? this.find(entry) : entry;
    if (!found) throw new Error(`kspkg entry not found: ${String(entry)}`);
    return this.readRange(found, 0, found.size);
  }

  readRange(entry: KspkgEntry, offset: number, length: number): Buffer {
    if (entry.isDirectory) throw new Error(`kspkg entry is a directory: ${entry.path}`);
    if (!Number.isSafeInteger(entry.offset) || entry.offset < 0 ||
        !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > this.fileSize - entry.offset ||
        !Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(length) || length < 0 || length > entry.size - offset) {
      throw new RangeError(`kspkg range out of bounds: ${entry.path}`);
    }
    const data = this.readAt(entry.offset + offset, length);
    return (entry.flags & FLAG_XOR_CIPHER) !== 0 ? xorInPlace(data, offset) : data;
  }

  close(): void { closeSync(this.fd); }
}
