import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client/sqlite3";
import { eq } from "drizzle-orm";
import { db, DB_PATH } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { runCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { recordingAfterPowerCut } from "../../support/power-cut";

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
  await writeFile(recording, "recorded packets");
  const { id } = await db.insert(sessions).values({
    gameId: "fm-2023", carId: "1", trackId: "1", rawFile: recording, createdAt: "2020-01-01 00:00:00",
  }).returning({ id: sessions.id }).get();
  created.push(id);
  return { id, recording };
}

test("a compressed session keeps a readable recording after a power cut", async () => {
  const { id, recording } = await oldSession();
  await runCompressionNow();
  expect(existsSync(recording)).toBeFalse();
  expect(await recordingAfterPowerCut(id)).toBe(`${recording}.gz`);
});

test("the original stays while the database cannot be saved to disk", async () => {
  const { id, recording } = await oldSession();
  const reader = createClient({ url: `file:${DB_PATH}` });
  const snapshot = await reader.transaction("read");
  try {
    await snapshot.execute("SELECT count(*) FROM sessions");
    await runCompressionNow();
    expect((await db.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, id)).get())?.rawFile).toBe(`${recording}.gz`);
    expect(existsSync(`${recording}.gz`)).toBeTrue();
    expect(existsSync(recording)).toBeTrue();
  } finally {
    snapshot.close();
    reader.close();
  }
});
