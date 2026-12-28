import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readFile, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { encodeFrameLength, iterateSessionCaptureRecordsAsync } from "@raceiq/capture-formats/session/framing";
import { RAW_DUMP_EXTENSION } from "@raceiq/capture-formats/raw-dump";
import type { GameId } from "@raceiq/shared/games/ids";

import { isCurrentRemoteFixture, pullRemoteFixtures, remoteFixturePaths } from "./remote-fixtures";

const root = resolve(import.meta.dir, "../../../..");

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

export function recordingFixtureParts(path: string, index: RecordingFixtureIndex): string[] {
  const file = join(dirname(path), index.file);
  if (index.parts === 1) return [file];
  return Array.from({ length: index.parts }, (_, part) => `${file}.part${part + 1}`);
}

const pulledParts = new Set<string>();

async function pullRemoteParts(parts: string[]): Promise<void> {
  const remote = new Set(remoteFixturePaths(root));
  const wanted = parts.map((part) => relative(root, resolve(part)).replaceAll("\\", "/")).filter((part) => remote.has(part) && !pulledParts.has(part) &&
    (Boolean(process.env.RACEIQ_FIXTURES_DIR) || !isCurrentRemoteFixture(root, part)));
  if (wanted.length === 0) return;
  await pullRemoteFixtures(wanted, { root });
  for (const part of wanted) pulledParts.add(part);
}

async function* compressedBytes(path: string, index: RecordingFixtureIndex) {
  const parts = recordingFixtureParts(path, index);
  await pullRemoteParts(parts);
  for (const part of parts) yield* createReadStream(part);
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

export async function* recordingFixtureCompressedBytes(path: string, index: RecordingFixtureIndex) {
  yield* gunzipped(path, index);
}

export async function* recordingFixtureCaptureFrames(path: string, index: RecordingFixtureIndex) {
  const records = iterateSessionCaptureRecordsAsync(gunzipped(path, index), { strict: true });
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
    for await (const { frame, frameTimeMs } of recordingFixtureCaptureFrames(path, v2)) {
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
