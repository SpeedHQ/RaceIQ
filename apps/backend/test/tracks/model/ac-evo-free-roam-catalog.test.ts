import { afterEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { registerAcEvoTrack } from "@raceiq/backend-core/db/ac-evo-discovery";
import { db } from "@raceiq/db";
import { discoveredTracks } from "@raceiq/db/schema";
import { trackRoutes } from "@raceiq/tracks-catalogue/server";

const EIFEL_ID = acEvoTrackId("Eifel", "Freeroam");

afterEach(async () => {
  await db
    .delete(discoveredTracks)
    .where(and(eq(discoveredTracks.trackId, EIFEL_ID), eq(discoveredTracks.gameId, "ac-evo")))
    .run();
});

describe("AC EVO free-roam catalog", () => {
  test("lists Eifel once as a road map, even after a live free-roam session discovers it", async () => {
    // Driving free roam registers the world like any unknown layout.
    await registerAcEvoTrack("Eifel", "Freeroam");

    const response = await trackRoutes.request("/api/tracks?gameId=ac-evo");
    const tracks = (await response.json()) as { id: string; category?: string; mapUrl?: string; hasOutline: boolean }[];
    const eifel = tracks.filter((track) => track.id === EIFEL_ID);

    expect(eifel).toEqual([
      expect.objectContaining({
        category: "free-roam",
        mapUrl: "/api/ac-evo-assets/free-roam/eifel.map.svg",
        hasOutline: false,
      }),
    ]);
  });

  test("serves the Eifel road map with every town label", async () => {
    const response = await trackRoutes.request("/api/ac-evo-assets/free-roam/eifel.map.svg");
    const svg = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("image/svg+xml");
    expect(svg).toContain('class="road"');
    for (const town of ["Adenau", "Nürburg", "Müllenbach", "Barweiler", "Wimbach", "Meuspath"]) {
      expect(svg).toContain(`>${town}</text>`);
    }
  });

  test("refuses assets outside the free-roam map list", async () => {
    for (const asset of ["unknown.map.svg", "..%2Fmonza.track.svg"]) {
      const response = await trackRoutes.request(`/api/ac-evo-assets/free-roam/${asset}`);
      expect(response.status).toBe(404);
    }
  });
});
