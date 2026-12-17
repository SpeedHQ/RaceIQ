import { resolve } from "node:path";
import { parseDump, type DumpResult, type ParseDumpOptions, type RecordingGameSupport } from "./parse-dump";

const parsed = new Map<string, Promise<DumpResult>>();

/** Parses each recording once per test process; callers must treat the result as read-only. */
export function parseDumpOnce(game: RecordingGameSupport, dumpPath: string, options: ParseDumpOptions = {}): Promise<DumpResult> {
  const key = `${game.adapter.id}\0${resolve(dumpPath)}\0${options.capturePackets ?? true}\0${options.accFrameStride ?? ""}`;
  let result = parsed.get(key);
  if (!result) {
    result = parseDump(game, dumpPath, options);
    parsed.set(key, result);
  }
  return result;
}
