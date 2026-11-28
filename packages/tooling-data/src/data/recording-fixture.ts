import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { encodeFrameLength, iterateSessionCaptureRecordsAsync } from "@raceiq/capture-formats/session/framing";
import type { GameId } from "@raceiq/shared/games/ids";

export interface RecordingFixtureIndex {
  version: 1;
  gameId: GameId;
  rawHeader: string;
  rawFraming: "capture" | "typed-dump" | "length-dump";
  rawSha256: string;
  chunks: { file: string; parts?: number; firstFrame: number; frameCount: number }[];
}

export async function readRecordingFixtureIndex(path: string): Promise<RecordingFixtureIndex> {
  const index: RecordingFixtureIndex = JSON.parse(await readFile(path, "utf8"));
  if (index.version !== 1 || !["capture", "typed-dump", "length-dump"].includes(index.rawFraming) ||
      !/^(?:[a-f0-9]{2})*$/.test(index.rawHeader) || !/^[a-f0-9]{64}$/.test(index.rawSha256) || !index.chunks.length) {
    throw new Error(`Invalid recording fixture index: ${path}`);
  }
  for (const chunk of index.chunks) {
    if (basename(chunk.file) !== chunk.file || !chunk.file.endsWith(".bin.gz") ||
        (chunk.parts !== undefined && (!Number.isSafeInteger(chunk.parts) || chunk.parts < 2)) ||
        !Number.isSafeInteger(chunk.firstFrame) || chunk.firstFrame < 0 ||
        !Number.isSafeInteger(chunk.frameCount) || chunk.frameCount <= 0) throw new Error(`Invalid fixture chunk: ${chunk.file}`);
  }
  return index;
}

export async function* recordingFixtureFrames(path: string, index: RecordingFixtureIndex) {
  for (const chunk of index.chunks) {
    async function* compressedBytes() {
      for (let part = 1; part <= (chunk.parts ?? 1); part++) {
        const suffix = chunk.parts ? `.part${part}` : "";
        yield* createReadStream(join(dirname(path), chunk.file + suffix));
      }
    }
    const input = Readable.from(compressedBytes());
    const decoded = createGunzip();
    input.on("error", error => decoded.destroy(error));
    input.pipe(decoded);
    let ordinal = 0;
    let emitted = 0;
    try {
      for await (const record of iterateSessionCaptureRecordsAsync(decoded, { strict: true })) {
        if (record.kind !== "frame" || ordinal++ < chunk.firstFrame || emitted === chunk.frameCount) continue;
        emitted++;
        yield record;
      }
    } finally {
      input.destroy();
      decoded.destroy();
    }
    if (emitted !== chunk.frameCount) throw new Error(`Incomplete recording fixture chunk: ${chunk.file}`);
  }
}

export async function restoreRawRecordingFixture(path: string, destination: string): Promise<void> {
  const index = await readRecordingFixtureIndex(path);
  const hash = createHash("sha256");
  async function* rawBytes() {
    const header = Buffer.from(index.rawHeader, "hex");
    hash.update(header);
    yield header;
    for await (const { frame, frameTimeMs } of recordingFixtureFrames(path, index)) {
      const prefix = index.rawFraming === "typed-dump" ? Buffer.alloc(5) : encodeFrameLength(frame.length, frameTimeMs);
      if (index.rawFraming === "typed-dump") prefix.writeUInt32LE(frame.length, 1);
      hash.update(prefix).update(frame);
      yield prefix;
      yield frame;
    }
    if (hash.digest("hex") !== index.rawSha256) throw new Error(`Raw fixture digest mismatch: ${path}`);
  }
  const output = await open(destination, "wx");
  try {
    await pipeline(Readable.from(rawBytes()), createGzip(), output.createWriteStream());
  } catch (error) {
    await rm(destination, { force: true });
    throw error;
  } finally {
    await output.close();
  }
}
