import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { iterateSessionCaptureRecordsAsync } from "@raceiq/capture-formats/session/framing";
import { convertSeedFramesToSparse } from "@raceiq/tooling-data/data/seed-capture-conversion";
import type { GameId } from "@raceiq/shared/games/ids";

interface RawFixtureMetadata {
  rawHeader: string;
  rawFraming: "capture" | "typed-dump" | "length-dump";
  rawSha256: string;
}

const PART_SIZE = 95_000_000;

export async function prepareRecordingFixture(
  output: string,
  gameId: GameId,
  metadata: RawFixtureMetadata,
  records: AsyncIterable<{ frame: Buffer; frameTimeMs?: number }>,
): Promise<void> {
  let frameCount = 0;
  async function* countFrames() {
    for await (const record of records) {
      frameCount++;
      yield record;
    }
  }
  const capture = await convertSeedFramesToSparse(gameId, countFrames());
  try {
    await mkdir(output, { recursive: true });
    const file = `${basename(output)}.bin.gz`;
    const path = join(output, file);
    await pipeline(createReadStream(capture.path), createGzip({ level: 9 }), createWriteStream(path, { flags: "wx" }));
    const bytes = (await stat(path)).size;
    const parts = bytes < 100_000_000 ? 1 : Math.ceil(bytes / PART_SIZE);
    if (parts > 1) {
      for (let part = 0; part < parts; part++) {
        const start = part * PART_SIZE;
        await pipeline(
          createReadStream(path, { start, end: Math.min(start + PART_SIZE, bytes) - 1 }),
          createWriteStream(`${path}.part${part + 1}`, { flags: "wx" }),
        );
      }
      await rm(path);
    }
    const index = { version: 2, gameId, ...metadata, file, parts, frameCount };
    await writeFile(join(output, "fixture.json"), JSON.stringify(index, null, 2) + "\n", { flag: "wx" });
    console.log(`${gameId}: ${frameCount} frames, ${bytes} compressed bytes, ${parts} file(s)`);
  } finally {
    capture.cleanup();
  }
}

if (import.meta.main) {
  const [input, game, output] = process.argv.slice(2);
  if (!input || !game || !output) throw new Error("Expected normalized source directory, game ID and output directory");
  const { rawHeader, rawFraming, rawSha256 } = JSON.parse(await readFile(join(input, "source.json"), "utf8"));
  async function* readFrames() {
    for await (const record of iterateSessionCaptureRecordsAsync(createReadStream(join(input!, "source.bin")), { strict: true })) {
      if (record.kind !== "frame") throw new Error(`Unexpected ${record.kind} in normalized fixture`);
      yield record;
    }
  }
  await prepareRecordingFixture(output, game as GameId, { rawHeader, rawFraming, rawSha256 }, readFrames());
}
