import { describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getTrackGuide } from "@raceiq/assistant/ai/track-guides";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { getTrackGuideTool } from "@raceiq/assistant/mastra/tools/track-guide";
import { initServerGameAdapters } from "../../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

const ROAD_AMERICA = "3";
const ROAD_AMERICA_EAST = "5";
const SILVERSTONE_NATIONAL = "22";
const HOMESTEAD_OVAL = "1110";

async function guideFor(trackName: string, trackId?: string, gameId = "fm-2023"): Promise<{ guide: string; available: boolean }> {
  const requestContext = trackId ? bindLapScope(undefined, [1], gameId, trackId) : undefined;
  return await getTrackGuideTool.execute!({ trackName }, { requestContext } as never) as { guide: string; available: boolean };
}

describe("get_track_guide", () => {
  test.each([
    ["Road America", ROAD_AMERICA_EAST],
    ["road-america", ROAD_AMERICA_EAST],
    ["Silverstone", SILVERSTONE_NATIONAL],
    ["Homestead", HOMESTEAD_OVAL],
    ["Homestead-Miami Speedway", HOMESTEAD_OVAL],
  ])("%s on layout %s does not return the main circuit's guide", async (name, trackId) => {
    expect(await guideFor(name, trackId)).toEqual({ guide: "", available: false });
  });

  test.each([
    ["Silverstone", "f1-2025", "39"],
    ["Silverstone", "ams2", "-526206945"],
    ["Las Vegas", "iracing", "103"],
    ["Miami", "iracing", "22"],
    ["Indianapolis", "iracing", "232"],
  ])("%s on %s track %s, which has no slug, returns no guide", async (name, gameId, trackId) => {
    expect(await guideFor(name, trackId, gameId)).toEqual({ guide: "", available: false });
  });

  test("another track is looked up by name from a track without a slug", async () => {
    const { guide } = await guideFor("Spa", "39", "f1-2025");
    expect(guide).toContain(getTrackGuide("Spa")!.character);
  });

  test("the main layout returns its guide", async () => {
    const { guide, available } = await guideFor("Road America", ROAD_AMERICA);
    expect(available).toBe(true);
    expect(guide).toContain(getTrackGuide("Road America", { slug: "road-america" })!.character);
  });

  test("another track is still looked up by name", async () => {
    const { guide } = await guideFor("Spa", ROAD_AMERICA_EAST);
    expect(guide).toContain(getTrackGuide("Spa")!.character);
  });

  test.each([
    ["Nürburgring Combined - Gesamtstrecke 24h", "iracing", "250", "nordschleife"],
    ["Nürburgring Grand-Prix-Strecke - Grand Prix", "iracing", "252", "nurburgring"],
    ["Fuji", "fm-2023", "78", "fuji"],
    ["Fuji", "fm-2023", "83", "fuji"],
  ])("%s asked from %s track %s returns the %s guide", async (name, gameId, trackId, expected) => {
    const { guide } = await guideFor(name, trackId, gameId);
    expect(guide).toContain(getTrackGuide(expected, { slug: expected })!.character);
  });

  test("another named layout of the same venue returns its own guide", async () => {
    const { guide } = await guideFor("Silverstone International Circuit", SILVERSTONE_NATIONAL);
    expect(guide).toContain(getTrackGuide("Silverstone International Circuit")!.character);
  });

  test("a name works without a current lap", async () => {
    expect((await guideFor("Road America")).available).toBe(true);
  });
});
