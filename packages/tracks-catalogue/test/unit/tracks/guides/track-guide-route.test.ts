import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { SHARED_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import type { ResolvedTrackGuide, TrackGuideFile } from "@raceiq/shared/racing/tracks/guide/types";
import { trackSegmentRoutes } from "../../../../server/segments-routes";

initGameAdapters();

const ROAD_AMERICA = "/api/track-guide/-398562049?gameId=ams2";
const LMU_SPA = `/api/track-guide/${encodeURIComponent("spa_2023/spawec")}?gameId=lmu`;

const character = (path: string) => (JSON.parse(readFileSync(resolve(SHARED_DIR, "tracks", "guides", path), "utf-8")) as TrackGuideFile).character;

async function guide(address: string): Promise<ResolvedTrackGuide> {
  const response = await trackSegmentRoutes.request(address);
  expect(response.status).toBe(200);
  return await response.json() as ResolvedTrackGuide;
}

test.each([
  ["Automobilista 2", ROAD_AMERICA, "road-america"],
  ["Le Mans Ultimate", LMU_SPA, "spa"],
])("%s returns the guide in the requested language", async (_game, address, slug) => {
  expect(await guide(`${address}&locale=de`)).toMatchObject({ id: slug, locale: "de", character: character(`de/${slug}.json`) });
});

test("a request without a language returns English", async () => {
  expect(await guide(ROAD_AMERICA)).toMatchObject({ id: "road-america", locale: "en", character: character("road-america.json") });
});

test.each(["xx", "DE", "", "../de"])("the unknown language %p is rejected", async (locale) => {
  const response = await trackSegmentRoutes.request(`${ROAD_AMERICA}&locale=${encodeURIComponent(locale)}`);
  expect(response.status).toBe(400);
});
