import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { frameBackfills, trackOutlines } from "@raceiq/db/schema";
import { runFrameBackfill } from "@raceiq/backend-core/tracks/frame-backfill";
import { acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { userGameDir } from "@raceiq/shared/racing/tracks/storage/files";

const CSV = "frame-backfill-test.csv";
const CSV_B = "frame-backfill-test-b.csv";
const MIRRORED = ["f1-2025", "fm-2023", "lmu", "ams2", "iracing"] as const;
const TOURIST_ID = acEvoTrackId("nurburgring", "touristenfahrten");
const OTHER_EVO_ID = acEvoTrackId("brands_hatch", "gp");
const csvFor = (trackId: string) => `native-${Buffer.from(trackId).toString("base64url")}-computed-average.csv`;
const TOURIST_CSV = csvFor(TOURIST_ID);
const OTHER_EVO_CSV = csvFor(OTHER_EVO_ID);
const GAMES = [...MIRRORED, "acc"] as const;
const EVO_TRACK_IDS = [TOURIST_ID, OTHER_EVO_ID];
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
    for (const [name, trackId] of [[TOURIST_CSV, TOURIST_ID], [OTHER_EVO_CSV, OTHER_EVO_ID]] as const) {
      writeFileSync(join(userGameDir("ac-evo"), name), CSV_BODY);
      await db.insert(trackOutlines).values({ trackId, gameId: "ac-evo", outline: gzip(POINTS) }).run();
    }
  });
  afterEach(cleanup);

  async function cleanup() {
    for (const gameId of GAMES) {
      rmSync(join(userGameDir(gameId), CSV), { force: true });
      rmSync(join(userGameDir(gameId), CSV_B), { force: true });
      rmSync(join(userGameDir(gameId), ".frame-backfill-staging"), { recursive: true, force: true });
    }
    for (const name of [TOURIST_CSV, OTHER_EVO_CSV]) rmSync(join(userGameDir("ac-evo"), name), { force: true });
    await db.delete(trackOutlines).where(inArray(trackOutlines.trackId, [...TRACK_IDS, ...EVO_TRACK_IDS])).run();
    await db.delete(frameBackfills).run();
  }

  test("negates every mirrored game x once (AC EVO Tourist only), leaves ACC, marks twelve stores", async () => {
    await runFrameBackfill();
    await runFrameBackfill();

    for (const gameId of MIRRORED) {
      expect(readFileSync(join(userGameDir(gameId), CSV), "utf8")).toBe(FLIPPED_BODY);
      expect(await outlineFor(gameId)).toEqual([{ x: -10, z: 1, speed: 50 }, { x: 4.5, z: 2, speed: 60 }]);
    }
    expect(readFileSync(join(userGameDir("ac-evo"), TOURIST_CSV), "utf8")).toBe(FLIPPED_BODY);
    expect(readFileSync(join(userGameDir("ac-evo"), OTHER_EVO_CSV), "utf8")).toBe(CSV_BODY);
    const evoRows = await db.select({ trackId: trackOutlines.trackId, outline: trackOutlines.outline }).from(trackOutlines).where(eq(trackOutlines.gameId, "ac-evo")).all();
    expect(gunzip(evoRows.find((row) => row.trackId === TOURIST_ID)!.outline as Buffer)).toEqual([{ x: -10, z: 1, speed: 50 }, { x: 4.5, z: 2, speed: 60 }]);
    expect(gunzip(evoRows.find((row) => row.trackId === OTHER_EVO_ID)!.outline as Buffer)).toEqual(POINTS);
    expect(readFileSync(join(userGameDir("acc"), CSV), "utf8")).toBe(CSV_BODY);
    expect(await outlineFor("acc")).toEqual(POINTS);
    expect(await db.select().from(frameBackfills).all()).toHaveLength(12);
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
    expect(await db.select().from(frameBackfills).all()).toHaveLength(12);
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
    expect(recorded.filter((marker) => marker.state === "staged").map((marker) => marker.gameId).sort()).toEqual([...MIRRORED, "ac-evo"].sort());

    await runFrameBackfill();
    await runFrameBackfill();
    for (const gameId of MIRRORED) {
      for (const name of [CSV, CSV_B]) expect(readFileSync(join(userGameDir(gameId), name), "utf8")).toBe(FLIPPED_BODY);
    }
    const markers = await db.select().from(frameBackfills).all();
    expect(markers).toHaveLength(12);
    expect(markers.every((marker) => marker.state === "done")).toBe(true);
  });
});
