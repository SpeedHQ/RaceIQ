import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { RAW_DUMP_EXTENSION } from "../raw-dump";
import { SHARED_MEMORY_DUMP_HEADER_SIZE, SHARED_MEMORY_DUMP_VERSION, type SharedMemoryDumpFormat } from "./dump";

export class SharedMemoryDumpRecorder {
  private readonly format: SharedMemoryDumpFormat;
  private readonly filePrefix: string;
  private readonly isSourceFrame: (frame: Buffer) => boolean;
  private sink: Bun.FileSink | null = null;
  private path: string | null = null;
  private count = 0;
  private stopping: Promise<void> | null = null;

  constructor(format: SharedMemoryDumpFormat, filePrefix: string, isSourceFrame: (frame: Buffer) => boolean) {
    this.format = format;
    this.filePrefix = filePrefix;
    this.isSourceFrame = isSourceFrame;
  }

  get recording(): boolean {
    return this.sink !== null;
  }
  start(directory = resolve(process.cwd(), "packages/test-fixtures/artifacts/sessions")): string {
    if (this.sink && this.path) return this.path;
    if (this.stopping) throw new Error(`${this.format.gameName} dump is still flushing`);
    mkdirSync(directory, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    this.path = resolve(directory, `${this.filePrefix}-${stamp}-${randomUUID().slice(0, 8)}${RAW_DUMP_EXTENSION}`);
    this.sink = Bun.file(this.path).writer();
    this.count = 0;
    const header = Buffer.alloc(SHARED_MEMORY_DUMP_HEADER_SIZE);
    this.format.magic.copy(header);
    header.writeUInt32LE(SHARED_MEMORY_DUMP_VERSION, 8);
    this.sink.write(header);
    this.sink.flush();
    return this.path;
  }
  writeFrame(frame: Buffer): void {
    if (!this.sink) throw new Error(`${this.format.gameName} dump recorder is not running`);
    if (!this.isSourceFrame(frame)) throw new Error(`Invalid ${this.format.gameName} source frame`);
    const size = Buffer.allocUnsafe(4);
    size.writeUInt32LE(frame.length);
    this.sink.write(size);
    this.sink.write(frame);
    this.count++;
  }
  flush(): void {
    this.sink?.flush();
  }
  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    if (!this.sink || !this.path) return;
    const sink = this.sink,
      filePath = this.path,
      count = this.count;
    this.sink = null;
    this.stopping = (async () => {
      await sink.end();
      const fd = openSync(filePath, "r+");
      try {
        const bytes = Buffer.allocUnsafe(4);
        bytes.writeUInt32LE(count);
        writeSync(fd, bytes, 0, 4, 12);
      } finally {
        closeSync(fd);
      }
      console.log(`[${this.format.gameName}] Dump flushed: ${count} source frames → ${filePath}`);
    })();
    try {
      await this.stopping;
    } finally {
      this.stopping = null;
    }
  }
}
