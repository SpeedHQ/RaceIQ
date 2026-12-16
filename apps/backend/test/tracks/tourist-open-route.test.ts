import { expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { discoveredTracks } from "@raceiq/db/schema";
import { registerAcEvoTrack } from "@raceiq/backend-core/db/ac-evo-discovery";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../src/games/init";
import { trackOutlineRoutes } from "@raceiq/tracks-catalogue/server"
import { trackGeometryRoutes } from "@raceiq/tracks-catalogue/server"
import { trackSegmentRoutes } from "@raceiq/tracks-catalogue/server"

initGameAdapters();
initServerGameAdapters();

test("Tourist geometry never falls back to closed circuit maps or sectors", async () => {
  const trackId = await registerAcEvoTrack("Nurburgring", "Touristenfahrten");
  try {
    const suffix = `${encodeURIComponent(trackId)}?gameId=ac-evo`;
    const empty = await trackOutlineRoutes.request(`/api/track-outline/${suffix}`);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({ points: [], closed: false, source: "none", pitLines: [] });
    const boundaries = await trackGeometryRoutes.request(`/api/track-boundaries/${suffix}`);
    expect(await boundaries.json()).toBeNull();
    const emptySegments = await trackSegmentRoutes.request(`/api/track-sectors/${suffix}`);
    expect(await emptySegments.json()).toEqual({ segments: [] });
  } finally {
    await db.delete(discoveredTracks).where(and(eq(discoveredTracks.gameId, "ac-evo"), eq(discoveredTracks.trackId, trackId))).run();
  }
});
