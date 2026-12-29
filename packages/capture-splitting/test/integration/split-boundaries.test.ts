import { afterEach, expect, test } from "bun:test";
import { Effect } from "effect";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeFrameLength, encodeMetaFrame, encodeSegmentBoundaryFrame, encodeSegmentContextEndFrame, encodeSegmentContextFrame,
  iterateSessionCaptureRecords,
} from "@raceiq/capture-formats/session/framing";
import { encodeAccBroadcastCaptureRecord } from "@raceiq/capture-formats/acc/broadcast-capture";
import { splitCapturePromise, verifyManifest, type LapWindow } from "../../src/index";

const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

const frame = (value: number) => Buffer.concat([encodeFrameLength(1), Buffer.from([value])]);

/** Write the records as a capture and return each record's byte offset. */
function capture(records: readonly Buffer[]) {
  const root = mkdtempSync(join(tmpdir(), "raceiq-split-boundaries-"));
  directories.push(root);
  const header = encodeMetaFrame(records.length);
  const offsets: number[] = [];
  let offset = header.length;
  for (const record of records) {
    offsets.push(offset);
    offset += record.length;
  }
  const sourcePath = join(root, "source.bin");
  writeFileSync(sourcePath, Buffer.concat([header, ...records]));
  return { sourcePath, outputDirectory: join(root, "split"), offsets };
}

const lap = (lapNumber: number, startByteOffset: number, frameCount: number, trailingContextFrameCount?: number): LapWindow => ({
  lapId: `lap-${lapNumber}`, lapNumber, startByteOffset, frameCount,
  ...(trailingContextFrameCount === undefined ? {} : { trailingContextFrameCount }),
});

const invalidSplits: [string, readonly Buffer[], (offsets: number[]) => LapWindow[], string][] = [
  ["the same lap twice", [frame(1), frame(2)], ([first, second]) => [lap(1, first!, 1), lap(1, second!, 1)], "unique identities"],
  ["two trailing frames", [frame(1)], ([first]) => [lap(1, first!, 1, 2)], "at most one trailing context frame"],
  ["a lap that starts between frames", [frame(1), frame(2)], ([first]) => [lap(1, first! + 1, 1)], "not aligned to a source frame"],
  ["laps that share two frames", [frame(1), frame(2), frame(3)], ([first, second]) => [lap(1, first!, 3), lap(2, second!, 2)], "overlap beyond one shared frame"],
  ["a lap that crosses a session boundary", [frame(1), encodeSegmentBoundaryFrame(), frame(2)], ([first]) => [lap(1, first!, 2)], "crosses a parser or segment boundary"],
  ["a lap longer than the capture", [frame(1), frame(2)], ([, second]) => [lap(1, second!, 2)], "extends past source"],
];
for (const [name, records, windows, message] of invalidSplits) {
  test(`refuses to split ${name}`, async () => {
    const { sourcePath, outputDirectory, offsets } = capture(records);
    await expect(splitCapturePromise({
      sourcePath, outputDirectory, gameId: "fm-2023", sourceRevision: "invalid", lapWindows: windows(offsets),
    })).rejects.toThrow(message);
  });
}

test("a lap without its completion frame leaves the held-back markers in source order", async () => {
  const { sourcePath, outputDirectory, offsets } = capture([
    frame(1), encodeSegmentContextFrame(), encodeSegmentContextEndFrame(), encodeSegmentBoundaryFrame(), frame(2),
  ]);
  const manifest = await splitCapturePromise({
    sourcePath, outputDirectory, gameId: "fm-2023", sourceRevision: "markers", lapWindows: [lap(1, offsets[0]!, 1, 1)],
  });
  if (manifest.version !== 3) throw new Error("Expected directory manifest");
  expect(manifest.chunks.map(({ kind, recordCount, trailingContextFrameCount }) => [kind, recordCount, trailingContextFrameCount]))
    .toEqual([["lap", 1, 0], ["auxiliary", 4, undefined]]);
  const auxiliary = [...iterateSessionCaptureRecords(readFileSync(join(outputDirectory, manifest.chunks[1]!.path)))];
  expect(auxiliary.map(({ kind }) => kind)).toEqual(["segment-context", "segment-context-end", "segment-boundary", "frame"]);
});

test("ACC broadcast messages stay in the recording, inside a lap and around its completion frame", async () => {
  const broadcast = (frameReceivedAtMs: number) => encodeAccBroadcastCaptureRecord({ frameReceivedAtMs, events: [] });
  const { sourcePath, outputDirectory, offsets } = capture([
    broadcast(1), frame(1), broadcast(2), frame(2), broadcast(3), frame(3), broadcast(4),
  ]);
  const manifest = await splitCapturePromise({
    sourcePath, outputDirectory, gameId: "acc", sourceRevision: "broadcast", lapWindows: [lap(1, offsets[1]!, 2, 1)],
  });
  if (manifest.version !== 3) throw new Error("Expected directory manifest");
  const contents = manifest.chunks.map(({ kind, path }) => [kind, [...iterateSessionCaptureRecords(readFileSync(join(outputDirectory, path)))].map((record) =>
    record.kind === "frame" ? record.frame[0] : record.kind === "acc-broadcast" ? `at ${record.batch.frameReceivedAtMs}` : record.kind)]);
  expect(contents).toEqual([
    ["auxiliary", ["at 1"]],
    ["lap", [1, "at 2", 2, 3]],
    ["auxiliary", ["at 3", 3, "at 4"]],
  ]);
});

const manifestFaults: [string, (manifest: ReturnType<typeof JSON.parse>) => void, string][] = [
  ["a different source size", (manifest) => { manifest.sourceByteLength++; }, "source byte length mismatch"],
  ["a wrong record count in one file", (manifest) => { manifest.chunks[0].recordCount++; }, "invalid chunk range"],
  ["a missing first file", (manifest) => { manifest.chunks.shift(); }, "ordinal gap or overlap at 0"],
  ["the same lap in two files", (manifest) => { manifest.chunks[2].lapId = "lap-1"; }, "invalid or duplicate lap chunk"],
  ["lap details on an auxiliary file", (manifest) => { manifest.chunks[0].lapNumber = 1; }, "auxiliary chunk has lap metadata"],
  ["a wrong lap length", (manifest) => { manifest.chunks[1].ownedFrameCount++; }, "owned frame window mismatch"],
  ["an unlisted completion frame", (manifest) => { manifest.chunks[1].trailingContextFrameCount = 0; }, "unexpected output record"],
  ["a wrong file size", (manifest) => { manifest.chunks[0].byteLength++; }, "byte length mismatch"],
  ["a wrong total record count", (manifest) => { manifest.sourceRecordCount++; }, "source record count mismatch"],
];
for (const [name, change, message] of manifestFaults) {
  test(`verification rejects a manifest with ${name}`, async () => {
    const { sourcePath, outputDirectory, offsets } = capture([frame(1), frame(2), frame(3)]);
    const manifest = JSON.parse(JSON.stringify(await splitCapturePromise({
      sourcePath, outputDirectory, gameId: "fm-2023", sourceRevision: "verified",
      lapWindows: [lap(1, offsets[1]!, 1), lap(2, offsets[2]!, 1)],
    })));
    change(manifest);
    await expect(Effect.runPromise(verifyManifest(sourcePath, outputDirectory, manifest))).rejects.toThrow(message);
  });
}
