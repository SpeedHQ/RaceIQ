import { SHARED_MEMORY_MAX_BYTES, SharedMemoryDumpFormat } from "../shared-memory/dump";

export const AMS2_DUMP_MAGIC = Buffer.from("AMS2DMP1", "ascii");
export const AMS2_MAX_MEMORY_BYTES = SHARED_MEMORY_MAX_BYTES;
export const AMS2_DUMP_FORMAT = new SharedMemoryDumpFormat("AMS2", AMS2_DUMP_MAGIC);

export const hasAMS2DumpMagic = (bytes: Buffer): boolean => AMS2_DUMP_FORMAT.hasMagic(bytes);
export const readAMS2DumpFramesFromBuffer = (bytes: Buffer): Generator<Buffer> => AMS2_DUMP_FORMAT.readFramesFromBuffer(bytes);
export const readAMS2DumpFrames = (filePath: string): AsyncGenerator<Buffer> => AMS2_DUMP_FORMAT.readFrames(filePath);
