import { closeSync, fstatSync, openSync } from "node:fs";
import { compressedPrefixBytes, decodeZipMemberData, readPositionedZipEntries, readRange, type FmArchiveEntry } from "./zip";

const LOCAL_SIGNATURE = 0x04034b50;

export class FmDedupe {
  private readonly fd: number;
  private readonly fileSize: number;
  private readonly entriesByKey = new Map<string, FmArchiveEntry>();
  private closed = false;

  constructor(path: string) {
    this.fd = openSync(path, "r");
    this.fileSize = fstatSync(this.fd).size;
    try {
      const entries = readPositionedZipEntries(this.fd, this.fileSize);
      for (const entry of entries) {
        const key = `${entry.crc32},${entry.compressedSize},${entry.uncompressedSize}`;
        if (!this.entriesByKey.has(key)) this.entriesByKey.set(key, entry);
      }
    } catch (error) {
      closeSync(this.fd);
      throw error;
    }
  }

  static open(path: string): FmDedupe {
    return new FmDedupe(path);
  }

  has(crc32: number, compressedSize: number, uncompressedSize: number): boolean {
    return this.entriesByKey.has(`${crc32},${compressedSize},${uncompressedSize}`);
  }

  resolve(crc32: number, compressedSize: number, uncompressedSize: number, limit = uncompressedSize): Uint8Array {
    if (this.closed) throw new Error("FM dedupe: store is closed");
    const key = `${crc32},${compressedSize},${uncompressedSize}`;
    const entry = this.entriesByKey.get(key);
    if (!entry) throw new Error(`FM dedupe: missing entry ${key}`);
    if (entry.localOffset + 30 > this.fileSize) throw new Error(`FM dedupe: local header out of bounds for ${key}`);
    const local = readRange(this.fd, entry.localOffset, 30);
    if (local.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new Error(`FM dedupe: bad local header for ${key}`);
    const dataStart = entry.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    if (dataStart + entry.compressedSize > this.fileSize) {
      throw new Error(`FM dedupe: payload out of bounds for ${key}`);
    }
    const payload = readRange(this.fd, dataStart, compressedPrefixBytes(entry.method, entry.compressedSize, uncompressedSize, limit));
    return decodeZipMemberData(entry.method, payload, uncompressedSize, entry.name, limit);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    closeSync(this.fd);
  }
}
