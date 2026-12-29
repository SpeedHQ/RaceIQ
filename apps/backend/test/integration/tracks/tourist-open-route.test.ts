import { expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { discoveredTracks } from "@raceiq/db/schema";
import { registerAcEvoTrack } from "@raceiq/backend-core/db/ac-evo-discovery";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { trackOutlineRoutes } from "@raceiq/tracks-catalogue/server"
import { trackGeometryRoutes } from "@raceiq/tracks-catalogue/server"
import { trackSegmentRoutes } from "@raceiq/tracks-catalogue/server"

initGameAdapters();
initServerGameAdapters();

test("Tourist map draws the bundled Nordschleife centre line as an open route with auto-detected turns", async () => {
  const trackId = await registerAcEvoTrack("Nurburgring", "Touristenfahrten");
  try {
    const suffix = `${encodeURIComponent(trackId)}?gameId=ac-evo`;
    const outline = await trackOutlineRoutes.request(`/api/track-outline/${suffix}`);
    expect(outline.status).toBe(200);
    const body = await outline.json() as { points: { x: number; z: number }[]; closed: boolean; recorded: boolean; source: string; pitLines: unknown[] };
    expect(body).toMatchObject({ closed: false, recorded: true, source: "bundled", pitLines: [] });
    let routeLengthM = 0;
    for (let i = 1; i < body.points.length; i++) routeLengthM += Math.hypot(body.points[i].x - body.points[i - 1].x, body.points[i].z - body.points[i - 1].z);
    // Recorded Tourist laps cover about 18.9 km from start to finish; the full Nordschleife ring is 20.8 km.
    expect(routeLengthM).toBeGreaterThan(18_800);
    expect(routeLengthM).toBeLessThan(19_200);
    const boundaries = await trackGeometryRoutes.request(`/api/track-boundaries/${suffix}`);
    expect(await boundaries.json()).toBeNull();
    const segmentsResponse = await trackSegmentRoutes.request(`/api/track-sectors/${suffix}`);
    const segments = await segmentsResponse.json() as { source: string; segments: { type: string }[] };
    expect(segments.source).toBe("auto");
    expect(segments.segments.filter((segment) => segment.type === "corner").length).toBeGreaterThan(20);
  } finally {
    await db.delete(discoveredTracks).where(and(eq(discoveredTracks.gameId, "ac-evo"), eq(discoveredTracks.trackId, trackId))).run();
  }
});
