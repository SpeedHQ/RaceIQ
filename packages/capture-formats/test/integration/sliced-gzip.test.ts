import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { encodeGzipMember, locateGzipMembers, readSlicedDecodedLength } from "@raceiq/capture-formats/session/sliced-gzip";
import { storedFileHasDecodedLength } from "@raceiq/capture-formats/session/stored-file";

const first = Buffer.from("first slice ".repeat(200));
const second = Buffer.from("second slice ".repeat(50));
const decoded = Buffer.concat([first, second]);
const members = [encodeGzipMember(first, decoded.length), encodeGzipMember(second)];
const sliced = Buffer.concat(members);

let directory: string;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "raceiq-sliced-gzip-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

async function hasLength(bytes: Uint8Array, length: number): Promise<boolean> {
  const path = join(directory, "lap.bin");
  await writeFile(path, bytes);
  return storedFileHasDecodedLength(path, length);
}

test("a standard gzip reader decodes the slices as one stream, and each slice alone", () => {
  expect(gunzipSync(sliced)).toEqual(decoded);
  expect(gunzipSync(members[1]!)).toEqual(second);
});

test("locates every slice from the file alone", () => {
  expect(locateGzipMembers(sliced)).toEqual([
    { offset: 0, length: members[0]!.length, decodedOffset: 0, decodedLength: first.length },
    { offset: members[0]!.length, length: members[1]!.length, decodedOffset: first.length, decodedLength: second.length },
  ]);
});

test("does not locate slices in a file that lost one or was cut short", () => {
  expect(locateGzipMembers(members[0]!)).toBeNull();
  expect(locateGzipMembers(sliced.subarray(0, -5))).toBeNull();
});

test("an ordinary gzip file is not a sliced file", () => {
  const plain = gzipSync(decoded);
  expect(readSlicedDecodedLength(plain)).toBeNull();
  expect(locateGzipMembers(plain)).toBeNull();
});

test("checks a sliced file against its total length, not the length of its last slice", async () => {
  expect(await hasLength(sliced, decoded.length)).toBe(true);
  expect(await hasLength(sliced, second.length)).toBe(false);
});

test("still checks single-stream gzip and plain files", async () => {
  expect(await hasLength(gzipSync(decoded), decoded.length)).toBe(true);
  expect(await hasLength(gzipSync(decoded), decoded.length + 1)).toBe(false);
  expect(await hasLength(decoded, decoded.length)).toBe(true);
});
