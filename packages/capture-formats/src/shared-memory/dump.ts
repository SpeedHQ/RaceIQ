import { createReadStream } from "node:fs";
import { createGunzip } from "node:zlib";

export const SHARED_MEMORY_DUMP_HEADER_SIZE = 16;
export const SHARED_MEMORY_DUMP_VERSION = 1;
export const SHARED_MEMORY_MAX_BYTES = 1024 * 1024;
const FRAME_HEADER_BYTES = 24;
const MAX_FRAME_BYTES = SHARED_MEMORY_MAX_BYTES + FRAME_HEADER_BYTES;

/** Raw dump framing is distinct from production sparse session captures. */
export class SharedMemoryDumpFormat {
  readonly gameName: string;
  readonly magic: Buffer;

  constructor(gameName: string, magic: Buffer) {
    this.gameName = gameName;
    this.magic = magic;
  }

  hasMagic(bytes: Buffer): boolean {
    return bytes.subarray(0, 8).equals(this.magic);
  }

  *readFramesFromBuffer(bytes: Buffer): Generator<Buffer> {
    const declared = this.readDeclaredCount(bytes);
    let count = 0;
    let offset = SHARED_MEMORY_DUMP_HEADER_SIZE;
    while (offset < bytes.length) {
      if (offset + 4 > bytes.length) throw new Error(`Truncated ${this.gameName} dump length`);
      const size = this.frameSize(bytes, offset);
      offset += 4;
      if (offset + size > bytes.length) throw new Error(`Truncated ${this.gameName} dump frame`);
      yield bytes.subarray(offset, offset + size);
      offset += size;
      count++;
    }
    this.assertCount(declared, count);
  }

  /** Streaming .bin/.bin.gz reader; keeps only a bounded input chunk and source frame. */
  async *readFrames(filePath: string): AsyncGenerator<Buffer> {
    const input = createReadStream(filePath);
    const stream = filePath.endsWith(".gz") ? input.pipe(createGunzip()) : input;
    // Forward filesystem errors through the gzip stream as well.
    if (stream !== input) input.on("error", (error) => stream.destroy(error));
    let pending: Buffer = Buffer.alloc(0);
    let declared: number | null = null;
    let count = 0;
    try {
      for await (const chunk of stream) {
        pending = Buffer.concat([pending, Buffer.from(chunk)]);
        if (declared === null) {
          if (pending.length < SHARED_MEMORY_DUMP_HEADER_SIZE) continue;
          declared = this.readDeclaredCount(pending);
          pending = pending.subarray(SHARED_MEMORY_DUMP_HEADER_SIZE);
        }
        for (let end = this.completeFrameEnd(pending); end !== null; end = this.completeFrameEnd(pending)) {
          yield Buffer.from(pending.subarray(4, end));
          pending = pending.subarray(end);
          count++;
        }
      }
      if (declared === null || pending.length) throw new Error(`Truncated ${this.gameName} dump`);
      this.assertCount(declared, count);
    } finally {
      stream.destroy();
      input.destroy();
    }
  }

  private readDeclaredCount(bytes: Buffer): number {
    if (bytes.length < SHARED_MEMORY_DUMP_HEADER_SIZE || !this.hasMagic(bytes) || bytes.readUInt32LE(8) !== SHARED_MEMORY_DUMP_VERSION) {
      throw new Error(`Invalid ${this.gameName} dump header or version`);
    }
    return bytes.readUInt32LE(12);
  }

  private frameSize(bytes: Buffer, offset: number): number {
    const size = bytes.readUInt32LE(offset);
    if (size < FRAME_HEADER_BYTES || size > MAX_FRAME_BYTES) throw new Error(`Invalid ${this.gameName} dump frame length`);
    return size;
  }

  private completeFrameEnd(pending: Buffer): number | null {
    if (pending.length < 4) return null;
    const end = this.frameSize(pending, 0) + 4;
    return pending.length < end ? null : end;
  }

  private assertCount(declared: number, count: number): void {
    if (declared !== 0 && declared !== count) throw new Error(`${this.gameName} dump frame count mismatch`);
  }
}
