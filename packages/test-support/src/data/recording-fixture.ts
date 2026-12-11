import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { encodeFrameLength, iterateSessionCaptureRecordsAsync } from "@raceiq/capture-formats/session/framing";
import { RAW_DUMP_EXTENSION } from "@raceiq/capture-formats/raw-dump";
import type { GameId } from "@raceiq/shared/games/ids";
import { dumpSourceFramesAsync } from "./dump-source-frames";

/** Legacy fixture: decoded frames re-framed as a session capture; the raw dump is rebuilt from them. */
export interface RecordingFixtureIndexV2 {
  version: 2;
  gameId: GameId;
  rawHeader: string;
  rawFraming: "capture" | "typed-dump" | "length-dump";
  rawSha256: string;
  file: string;
  parts: number;
  frameCount: number;
}

/** Dump fixture: the gzipped dump itself (any dump format, including raw `.riqdump` records), split into parts. */
export interface RecordingFixtureIndexV3 {
  version: 3;
  gameId: GameId;
  rawSha256: string;
  file: string;
  parts: number;
  frameCount: number;
}

export type RecordingFixtureIndex = RecordingFixtureIndexV2 | RecordingFixtureIndexV3;

/** Committed fixture parts stay under GitHub's per-file limit. */
export const RECORDING_FIXTURE_PART_BYTES = 64 * 1024 * 1024;

export async function readRecordingFixtureIndex(path: string): Promise<RecordingFixtureIndex> {
  const index: RecordingFixtureIndex = JSON.parse(await readFile(path, "utf8"));
  const common = /^[a-f0-9]{64}$/.test(index.rawSha256) &&
    typeof index.file === "string" && basename(index.file) === index.file &&
    Number.isSafeInteger(index.parts) && index.parts >= 1 &&
    Number.isSafeInteger(index.frameCount) && index.frameCount >= 1;
  const valid = index.version === 2
    ? common && ["capture", "typed-dump", "length-dump"].includes(index.rawFraming) &&
      /^(?:[a-f0-9]{2})*$/.test(index.rawHeader) && index.file.endsWith(".bin.gz")
    : index.version === 3 && common && index.file.endsWith(`${RAW_DUMP_EXTENSION}.gz`);
  if (!valid) throw new Error(`Invalid recording fixture index: ${path}`);
  return index;
}

/** Materialized raw dump file name for a fixture index. */
export function rawFixtureFileName(name: string, index: RecordingFixtureIndex): string {
  return index.version === 2 ? `${name}.bin.gz` : `${name}${RAW_DUMP_EXTENSION}.gz`;
}

async function* compressedBytes(path: string, index: RecordingFixtureIndex) {
  const file = join(dirname(path), index.file);
  for (let part = 1; part <= index.parts; part++) {
    yield* createReadStream(index.parts === 1 ? file : `${file}.part${part}`);
  }
}

async function* gunzipped(path: string, index: RecordingFixtureIndex): AsyncGenerator<Uint8Array> {
  const input = Readable.from(compressedBytes(path, index));
  const decoded = createGunzip();
  input.on("error", error => decoded.destroy(error));
  input.pipe(decoded);
  try {
    yield* decoded;
  } finally {
    input.destroy();
    decoded.destroy();
  }
}

export async function* recordingFixtureFrames(path: string, index: RecordingFixtureIndex) {
  const records = index.version === 3
    ? dumpSourceFramesAsync(index.gameId, gunzipped(path, index))
    : iterateSessionCaptureRecordsAsync(gunzipped(path, index), { strict: true });
  let frameCount = 0;
  for await (const record of records) {
    if (record.kind !== "frame") throw new Error(`Unexpected ${record.kind} in fixture: ${path}`);
    frameCount++;
    yield record;
  }
  if (frameCount !== index.frameCount) throw new Error(`Frame count mismatch in fixture: ${path}`);
}

async function verifyRawDigest(destination: string, index: RecordingFixtureIndex, path: string): Promise<void> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(destination).pipe(createGunzip())) hash.update(chunk as Buffer);
  if (hash.digest("hex") !== index.rawSha256) throw new Error(`Raw fixture digest mismatch: ${path}`);
}

export async function restoreRawRecordingFixture(path: string, destination: string): Promise<void> {
  const index = await readRecordingFixtureIndex(path);
  const hash = createHash("sha256");
  async function* rawBytes(v2: RecordingFixtureIndexV2) {
    const header = Buffer.from(v2.rawHeader, "hex");
    hash.update(header);
    yield header;
    for await (const { frame, frameTimeMs } of recordingFixtureFrames(path, v2)) {
      const prefix = v2.rawFraming === "typed-dump" ? Buffer.alloc(5) : encodeFrameLength(frame.length, frameTimeMs);
      if (v2.rawFraming === "typed-dump") prefix.writeUInt32LE(frame.length, 1);
      hash.update(prefix).update(frame);
      yield prefix;
      yield frame;
    }
    if (hash.digest("hex") !== v2.rawSha256) throw new Error(`Raw fixture digest mismatch: ${path}`);
  }
  const output = await open(destination, "wx");
  try {
    // A v3 fixture already is the gzipped dump: copy its parts, then check the dump digest.
    if (index.version === 3) await pipeline(Readable.from(compressedBytes(path, index)), output.createWriteStream());
    else await pipeline(Readable.from(rawBytes(index)), createGzip(), output.createWriteStream());
  } catch (error) {
    await output.close();
    await rm(destination, { force: true });
    throw error;
  }
  await output.close();
  if (index.version === 3) {
    try {
      await verifyRawDigest(destination, index, path);
    } catch (error) {
      await rm(destination, { force: true });
      throw error;
    }
  }
}
