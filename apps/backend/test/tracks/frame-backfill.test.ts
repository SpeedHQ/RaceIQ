import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { client, db } from "@raceiq/db";
import { frameBackfills, trackOutlines } from "@raceiq/db/schema";
import { runFrameBackfill } from "@raceiq/backend-core/tracks/frame-backfill";
import { userGameDir } from "@raceiq/shared/racing/tracks/storage/files";

const CSV = "frame-backfill-test.csv";
const CSV_NEW = "frame-backfill-test-new.csv";
const CSV_B = "frame-backfill-test-b.csv";
const ROTATED: readonly string[] = ["lmu", "ams2"];
const MIRRORED = ["f1-2025", "fm-2023", "lmu", "ams2", "iracing"] as const;
const CANONICAL = ["acc", "ac-evo"] as const;
const GAMES = [...MIRRORED, ...CANONICAL] as const;
const TRACK_IDS = GAMES.map((gameId) => `frame-bf-${gameId}`);
const POINTS = [{ x: 10, z: 1, speed: 50 }, { x: -4.5, z: 2, speed: 60 }];
const CSV_BODY = "x,z,speed\n10,1,50\n-4.5,2,60\n";
const FLIPPED_BODY = "x,z,speed\n-10,1,50\n4.5,2,60\n";
const ROTATED_BODY = "x,z,speed\n-10,-1,50\n4.5,-2,60\n";
const BEFORE_UPGRADE = new Date("2020-01-01T00:00:00Z");

function writeOldFrameCsv(path: string): void {
  writeFileSync(path, CSV_BODY);
  utimesSync(path, BEFORE_UPGRADE, BEFORE_UPGRADE);
}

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
      writeOldFrameCsv(join(userGameDir(gameId), CSV));
      writeOldFrameCsv(join(userGameDir(gameId), CSV_B));
      await db.insert(trackOutlines).values({ trackId: TRACK_IDS[index]!, gameId, outline: gzip(POINTS) }).run();
    }
  });
  afterEach(cleanup);

  async function cleanup() {
    for (const gameId of GAMES) {
      rmSync(join(userGameDir(gameId), CSV), { force: true });
      rmSync(join(userGameDir(gameId), CSV_B), { force: true });
      rmSync(join(userGameDir(gameId), ".frame-backfill-staging"), { recursive: true, force: true });
      rmSync(join(userGameDir(gameId), ".frame-backfill-manifest.json"), { force: true });
      rmSync(join(userGameDir(gameId), CSV_NEW), { force: true });
    }
    await db.delete(trackOutlines).where(inArray(trackOutlines.trackId, TRACK_IDS)).run();
    await db.delete(frameBackfills).run();
  }

  test("negates every mirrored game x once (LMU and AMS2 also z), leaves ACC and AC EVO, marks ten stores", async () => {
    await runFrameBackfill();
    await runFrameBackfill();

    for (const gameId of MIRRORED) {
      const rotated = ROTATED.includes(gameId);
      expect(readFileSync(join(userGameDir(gameId), CSV), "utf8")).toBe(rotated ? ROTATED_BODY : FLIPPED_BODY);
      expect(await outlineFor(gameId)).toEqual(rotated ? [{ x: -10, z: -1, speed: 50 }, { x: 4.5, z: -2, speed: 60 }] : [{ x: -10, z: 1, speed: 50 }, { x: 4.5, z: 2, speed: 60 }]);
    }
    for (const gameId of CANONICAL) {
      expect(readFileSync(join(userGameDir(gameId), CSV), "utf8")).toBe(CSV_BODY);
      expect(await outlineFor(gameId)).toEqual(POINTS);
    }
    expect(await db.select().from(frameBackfills).all()).toHaveLength(10);
  });

  test("a recording written after the upgrade is never negated, even when the run starts from scratch", async () => {
    await client.execute("UPDATE schema_migrations SET applied_at = datetime('now', '-1 hour') WHERE version = 91");
    writeFileSync(join(userGameDir(F1), CSV_NEW), CSV_BODY);
    await runFrameBackfill();

    expect(read(CSV)).toBe(FLIPPED_BODY);
    expect(read(CSV_NEW)).toBe(CSV_BODY);
  });

  test("failure before any rename leaves originals untouched, stays staged, and retries cleanly", async () => {
    await runFrameBackfill({ writeStaged: () => { throw new Error("disk full"); } });
    for (const gameId of MIRRORED) {
      expect(readFileSync(join(userGameDir(gameId), CSV), "utf8")).toBe(CSV_BODY);
    }
    const markers = await db.select().from(frameBackfills).all();
    expect(markers.filter((marker) => marker.store === "recorded-outlines").every((marker) => marker.state === "staged")).toBe(true);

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
      for (const name of [CSV, CSV_B]) expect(readFileSync(join(userGameDir(gameId), name), "utf8")).toBe(ROTATED.includes(gameId) ? ROTATED_BODY : FLIPPED_BODY);
    }
    const markers = await db.select().from(frameBackfills).all();
    expect(markers).toHaveLength(10);
    expect(markers.every((marker) => marker.state === "done")).toBe(true);
  });

  const F1 = "f1-2025";
  const read = (name: string) => readFileSync(join(userGameDir(F1), name), "utf8");
  const failOnly = (name: string) => (path: string) => {
    if (path.startsWith(userGameDir(F1)) && basename(path) === name) throw new Error("disk full");
  };
  const recordedState = async () => (await db.select().from(frameBackfills)
    .where(and(eq(frameBackfills.store, "recorded-outlines"), eq(frameBackfills.gameId, F1))).get())?.state;

  test("one failed file does not block or re-flip the others; retry finishes only the failed file", async () => {
    const failB = failOnly(CSV_B);
    await runFrameBackfill({ writeStaged: (path, content) => { failB(path); writeFileSync(path, content); } });

    expect(read(CSV)).toBe(FLIPPED_BODY);
    expect(read(CSV_B)).toBe(CSV_BODY);
    expect(await recordedState()).toBe("staged");

    writeFileSync(join(userGameDir(F1), CSV_NEW), CSV_BODY);
    await runFrameBackfill();

    expect(read(CSV)).toBe(FLIPPED_BODY);
    expect(read(CSV_B)).toBe(FLIPPED_BODY);
    expect(read(CSV_NEW)).toBe(CSV_BODY);
    expect(await recordedState()).toBe("done");
    expect(existsSync(join(userGameDir(F1), ".frame-backfill-manifest.json"))).toBe(false);
  });

  test("rename crash for one file retries to exactly one negation", async () => {
    const crashB = failOnly(CSV_B);
    await runFrameBackfill({ renameFile: (from, to) => { crashB(to); renameSync(from, to); } });
    expect(read(CSV)).toBe(FLIPPED_BODY);
    expect(read(CSV_B)).toBe(CSV_BODY);
    expect(await recordedState()).toBe("staged");

    await runFrameBackfill();
    expect(read(CSV)).toBe(FLIPPED_BODY);
    expect(read(CSV_B)).toBe(FLIPPED_BODY);
    expect(await recordedState()).toBe("done");
  });

  test("a pending file rewritten before the retry is left as rewritten", async () => {
    const failB = failOnly(CSV_B);
    await runFrameBackfill({ writeStaged: (path, content) => { failB(path); writeFileSync(path, content); } });

    const rewritten = "x,z,speed\n7,1,50\n8,2,60\n9,3,70\n";
    writeFileSync(join(userGameDir(F1), CSV_B), rewritten);
    await runFrameBackfill();

    expect(read(CSV_B)).toBe(rewritten);
    expect(read(CSV)).toBe(FLIPPED_BODY);
    expect(await recordedState()).toBe("done");
  });
});
