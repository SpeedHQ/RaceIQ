import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db, flushDatabaseToDisk } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { runCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { decodeStoredBytes, readStoredEncoding } from "@raceiq/capture-formats/session/stored-file";
import { recordingAfterPowerCut } from "../../support/power-cut";

const RECORDED = "recorded packets ".repeat(1_000);
const folders: string[] = [];
const created: number[] = [];

afterEach(async () => {
  for (const id of created.splice(0)) await db.delete(sessions).where(eq(sessions.id, id)).run();
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function oldSession(): Promise<{ id: number; recording: string }> {
  const folder = await mkdtemp(join(tmpdir(), "raceiq-compressor-power-cut-"));
  folders.push(folder);
  const recording = join(folder, "session.bin");
  await writeFile(recording, RECORDED);
  const { id } = await db.insert(sessions).values({
    gameId: "fm-2023", carId: "1", trackId: "1", rawFile: recording, createdAt: "2020-01-01 00:00:00",
  }).returning({ id: sessions.id }).get();
  created.push(id);
  return { id, recording };
}

test("a compressed session keeps a readable recording after a power cut", async () => {
  const { id, recording } = await oldSession();
  expect(await flushDatabaseToDisk()).toBe(true);
  await runCompressionNow();
  expect(await readStoredEncoding(recording)).toBe("zstd");
  expect(await recordingAfterPowerCut(id)).toBe(recording);
  expect(decodeStoredBytes(await readFile(recording)).toString()).toBe(RECORDED);
});
