/**
 * Cuts the few seconds around a Race Engineer problem out of a recorded session, byte for byte:
 * bun packages/live-engineer-replay-tests/scripts/capture-moment.ts <session dir> <name> <from-to seconds> [<from-to> ...]
 * Slices belong in SpeedHQ/raceiq-fixtures; see packages/test-fixtures/README.md#remote-fixtures.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { decompressIfGzipSync, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { MOMENT_DIR, sha256, type MomentIndex, type MomentSlice } from "./moment-snapshot";

interface SourceFrame { offset: number; endOffset: number; timeMs: number; standalone: boolean }

type CaptureRecord = ReturnType<typeof iterateSessionCaptureRecords> extends Iterable<infer T> ? T : never;

function sourceFrames(bytes: ReturnType<typeof decompressIfGzipSync>): SourceFrame[] {
  const frames: SourceFrame[] = [];
  let inContext = false;
  for (const record of iterateSessionCaptureRecords(bytes, undefined, { strict: false })) {
    inContext = contextAfter(record, inContext);
    if (inContext) continue;
    const frame = sourceFrame(record);
    if (frame) frames.push(frame);
  }
  return frames;
}

function contextAfter(record: CaptureRecord, inContext: boolean): boolean {
  if (record.kind === "segment-context") return true;
  if (record.kind === "segment-context-end") return false;
  return inContext;
}

function sourceFrame(record: CaptureRecord): SourceFrame | null {
  if (record.kind !== "frame" || record.frameTimeMs === undefined) return null;
  const { offset, endOffset, frameTimeMs, frame } = record;
  return { offset, endOffset, timeMs: frameTimeMs, standalone: endOffset - offset >= frame.length };
}

const [dir, name, ...ranges] = process.argv.slice(2);
if (!dir || !name || ranges.length === 0) throw new Error("Usage: capture-moment.ts <session dir> <name> <from-to seconds> [<from-to> ...]");
const momentDir = resolve(MOMENT_DIR, name);
if (existsSync(momentDir)) throw new Error(`${name} already exists; recorded moments are never changed, capture a new name instead`);
const manifest = JSON.parse(readFileSync(resolve(dir, "capture-manifest.json"), "utf8")) as { gameId: "ac-evo"; chunks: { path: string; firstOrdinal: number }[] };
const chunks = [...manifest.chunks].sort((a, b) => a.firstOrdinal - b.firstOrdinal).flatMap(({ path }) => {
  const bytes = decompressIfGzipSync(readFileSync(resolve(dir, path)));
  const frames = sourceFrames(bytes);
  return frames.length > 0 ? [{ path, bytes, frames }] : [];
});
const startMs = chunks[0]!.frames[0]!.timeMs;

function chunkCovering(range: string, fromMs: number, toMs: number) {
  const chunk = chunks.find(({ frames }) => frames[0]!.timeMs <= fromMs && frames.at(-1)!.timeMs >= toMs);
  if (!chunk) throw new Error(`${range} is not inside one recorded lap`);
  return chunk;
}

function readableSpan(frames: SourceFrame[], range: string, fromMs: number, toMs: number) {
  const first = frames.findLast((frame) => frame.standalone && frame.timeMs <= fromMs);
  const last = frames.findLast((frame) => frame.timeMs <= toMs);
  if (!first || !last) throw new Error(`${range} has no frame that can be read on its own`);
  return { first, last };
}

const files = ranges.map((range): { slice: MomentSlice; bytes: Buffer } => {
  const [fromMs, toMs] = range.split("-").map((seconds) => startMs + Number(seconds) * 1000) as [number, number];
  const chunk = chunkCovering(range, fromMs, toMs);
  const { first, last } = readableSpan(chunk.frames, range, fromMs, toMs);
  const bytes = chunk.bytes.subarray(first.offset, last.endOffset);
  return { bytes, slice: { file: `${name}-${range}.capture.gz`, sha256: sha256(bytes), source: chunk.path, byteStart: first.offset, byteEnd: last.endOffset } };
});
mkdirSync(momentDir, { recursive: true });
for (const { slice, bytes } of files) writeFileSync(resolve(momentDir, slice.file), gzipSync(bytes, { level: 9 }), { flag: "wx" });
const index: MomentIndex = { game: manifest.gameId, session: basename(resolve(dir)), startMs, slices: files.map(({ slice }) => slice) };
writeFileSync(resolve(momentDir, "moment.json"), `${JSON.stringify(index, null, 2)}\n`, { flag: "wx" });
console.log(`${name}: ${files.reduce((total, { bytes }) => total + bytes.length, 0)} recorded bytes`);
