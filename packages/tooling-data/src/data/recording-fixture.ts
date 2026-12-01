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
  version: 2;
  gameId: GameId;
  rawHeader: string;
  rawFraming: "capture" | "typed-dump" | "length-dump";
  rawSha256: string;
  file: string;
  parts: number;
  frameCount: number;
}

export async function readRecordingFixtureIndex(path: string): Promise<RecordingFixtureIndex> {
  const index: RecordingFixtureIndex = JSON.parse(await readFile(path, "utf8"));
  if (index.version !== 2 || !["capture", "typed-dump", "length-dump"].includes(index.rawFraming) ||
      !/^(?:[a-f0-9]{2})*$/.test(index.rawHeader) || !/^[a-f0-9]{64}$/.test(index.rawSha256) ||
      typeof index.file !== "string" || basename(index.file) !== index.file || !index.file.endsWith(".bin.gz") ||
      !Number.isSafeInteger(index.parts) || index.parts < 1 ||
      !Number.isSafeInteger(index.frameCount) || index.frameCount < 1) {
    throw new Error(`Invalid recording fixture index: ${path}`);
  }
  return index;
}

export async function* recordingFixtureFrames(path: string, index: RecordingFixtureIndex) {
  async function* compressedBytes() {
    const file = join(dirname(path), index.file);
    for (let part = 1; part <= index.parts; part++) {
      yield* createReadStream(index.parts === 1 ? file : `${file}.part${part}`);
    }
  }
  const input = Readable.from(compressedBytes());
  const decoded = createGunzip();
  input.on("error", error => decoded.destroy(error));
  input.pipe(decoded);
  let frameCount = 0;
  try {
    for await (const record of iterateSessionCaptureRecordsAsync(decoded, { strict: true })) {
      if (record.kind !== "frame") throw new Error(`Unexpected ${record.kind} in fixture: ${path}`);
      frameCount++;
      yield record;
    }
    if (frameCount !== index.frameCount) throw new Error(`Frame count mismatch in fixture: ${path}`);
  } finally {
    input.destroy();
    decoded.destroy();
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
