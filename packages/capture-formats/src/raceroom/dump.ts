import { SharedMemoryDumpFormat } from "../shared-memory/dump";

export const RACEROOM_DUMP_FORMAT = new SharedMemoryDumpFormat("RaceRoom", Buffer.from("RROOMDP1", "ascii"));

export const hasRaceRoomDumpMagic = (bytes: Buffer): boolean => RACEROOM_DUMP_FORMAT.hasMagic(bytes);
export const readRaceRoomDumpFramesFromBuffer = (bytes: Buffer): Generator<Buffer> => RACEROOM_DUMP_FORMAT.readFramesFromBuffer(bytes);
export const readRaceRoomDumpFrames = (filePath: string): AsyncGenerator<Buffer> => RACEROOM_DUMP_FORMAT.readFrames(filePath);
