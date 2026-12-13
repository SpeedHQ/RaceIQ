import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { frameBackfills, trackOutlines } from "@raceiq/db/schema";
import { runFrameBackfill } from "@raceiq/backend-core/tracks/frame-backfill";
import { userGameDir } from "@raceiq/shared/racing/tracks/storage/files";

const CSV = "frame-backfill-test.csv";
const CSV_B = "frame-backfill-test-b.csv";
const MIRRORED = ["f1-2025", "fm-2023", "lmu", "ams2", "iracing"] as const;
const CANONICAL = ["acc", "ac-evo"] as const;
const GAMES = [...MIRRORED, ...CANONICAL] as const;
const TRACK_IDS = GAMES.map((gameId) => `frame-bf-${gameId}`);
const POINTS = [{ x: 10, z: 1, speed: 50 }, { x: -4.5, z: 2, speed: 60 }];
const CSV_BODY = "x,z,speed\n10,1,50\n-4.5,2,60\n";
const FLIPPED_BODY = "x,z,speed\n-10,1,50\n4.5,2,60\n";

const gzip = (points: unknown[]) => Buffer.from(Bun.gzipSync(new TextEncoder().encode(JSON.stringify(points))));
const gunzip = (blob: Buffer) => JSON.parse(new TextDecoder().decode(Bun.gunzipSync(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength) as ArrayBuffer)));

async function outlineFor(gameId: string) {
  const row = await db.select({ outline: trackOutlines.outline }).from(trackOutlines).where(eq(trackOutlines.gameId, gameId)).get();
  return gunzip(row!.outline as Buffer);
}

describe("frame backfill", () => {
  beforeEach(async () => {
    await cleanup();
    for (const [index, gameId] of GAMES.entries()) {
      writeFileSync(join(userGameDir(gameId), CSV), CSV_BODY);
      writeFileSync(join(userGameDir(gameId), CSV_B), CSV_BODY);
      await db.insert(trackOutlines).values({ trackId: TRACK_IDS[index]!, gameId, outline: gzip(POINTS) }).run();
    }
  });
  afterEach(cleanup);

  async function cleanup() {
    for (const gameId of GAMES) {
      rmSync(join(userGameDir(gameId), CSV), { force: true });
      rmSync(join(userGameDir(gameId), CSV_B), { force: true });
      rmSync(join(userGameDir(gameId), ".frame-backfill-staging"), { recursive: true, force: true });
    }
    await db.delete(trackOutlines).where(inArray(trackOutlines.trackId, TRACK_IDS)).run();
    await db.delete(frameBackfills).run();
  }

  test("negates every mirrored game x once, leaves ACC and AC EVO, marks ten stores", async () => {
    await runFrameBackfill();
    await runFrameBackfill();

    for (const gameId of MIRRORED) {
      expect(readFileSync(join(userGameDir(gameId), CSV), "utf8")).toBe(FLIPPED_BODY);
      expect(await outlineFor(gameId)).toEqual([{ x: -10, z: 1, speed: 50 }, { x: 4.5, z: 2, speed: 60 }]);
    }
    for (const gameId of CANONICAL) {
      expect(readFileSync(join(userGameDir(gameId), CSV), "utf8")).toBe(CSV_BODY);
      expect(await outlineFor(gameId)).toEqual(POINTS);
    }
    expect(await db.select().from(frameBackfills).all()).toHaveLength(10);
  });

  test("failure before the marker leaves originals untouched and retries cleanly", async () => {
    await runFrameBackfill({ writeStaged: () => { throw new Error("disk full"); } });
    for (const gameId of MIRRORED) {
      expect(readFileSync(join(userGameDir(gameId), CSV), "utf8")).toBe(CSV_BODY);
    }
    const markers = await db.select().from(frameBackfills).all();
    expect(markers.filter((marker) => marker.store === "recorded-outlines")).toHaveLength(0);

    await runFrameBackfill();
    expect(readFileSync(join(userGameDir("f1-2025"), CSV), "utf8")).toBe(FLIPPED_BODY);
    expect(await db.select().from(frameBackfills).all()).toHaveLength(10);
  });

  test("crash after staged with partial renames resumes without double negation", async () => {
    let renames = 0;
    await runFrameBackfill({
      renameFile: (from, to) => {
        if (renames++ >= 1) throw new Error("crash");
        renameSync(from, to);
      },
    });
    const recorded = await db.select().from(frameBackfills).where(eq(frameBackfills.store, "recorded-outlines")).all();
    expect(recorded.filter((marker) => marker.state === "staged").map((marker) => marker.gameId).sort()).toEqual([...MIRRORED].sort());

    await runFrameBackfill();
    await runFrameBackfill();
    for (const gameId of MIRRORED) {
      for (const name of [CSV, CSV_B]) expect(readFileSync(join(userGameDir(gameId), name), "utf8")).toBe(FLIPPED_BODY);
    }
    const markers = await db.select().from(frameBackfills).all();
    expect(markers).toHaveLength(10);
    expect(markers.every((marker) => marker.state === "done")).toBe(true);
  });
});
