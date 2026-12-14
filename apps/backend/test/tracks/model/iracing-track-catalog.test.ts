import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { and, eq } from "drizzle-orm";
import {
  getAllIRacingTracks,
  getIRacingOvalDirection,
  getIRacingSharedTrackName,
  getIRacingTrack,
  getIRacingTrackName,
  getIRacingTrackOrdinalByName,
} from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";
import { getIRacingOfficialOutline } from "@raceiq/game-iracing-metadata/racing/tracks/official-outline";
import { outlineLengthMeters } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { iracingTrackGeometry } from "@raceiq/game-iracing/track-geometry";
import { registerDiscoveredTrack } from "@raceiq/db/discovered-tracks";
import { db } from "@raceiq/db";
import { discoveredTracks } from "@raceiq/db/schema";
import { trackRoutes } from "@raceiq/tracks-catalogue/server"

const FUTURE_TRACK_ID = "future-test-circuit";

async function cleanup(): Promise<void> {
  await db
    .delete(discoveredTracks)
    .where(
      and(
        eq(discoveredTracks.trackId, FUTURE_TRACK_ID),
        eq(discoveredTracks.gameId, "iracing"),
      ),
    )
    .run();
}

beforeEach(cleanup);
afterEach(cleanup);

describe("iRacing track catalog", () => {
  test("contains every non-retired native layout and its public SVG map", () => {
    const tracks = getAllIRacingTracks();

    expect(tracks.length).toBeGreaterThan(0);
    expect(new Set(tracks.map((track) => track.ordinal)).size).toBe(
      tracks.length,
    );
    expect(new Set(tracks.map((track) => track.path)).size).toBe(
      tracks.length,
    );
    expect(
      tracks.every((track) =>
        track.mapUrl.startsWith(
          "https://members-assets.iracing.com/public/track-maps/",
        ),
      ),
    ).toBe(true);
    expect(tracks.some((track) => track.name.startsWith("[Retired]"))).toBe(
      false,
    );
  });

  test("uses native configuration IDs and only aliases exact shared layouts", () => {
    expect(getIRacingTrackName(18)).toBe(
      "Road America - Full Course",
    );
    expect(getIRacingSharedTrackName(18)).toBe("road-america");
    expect(getIRacingTrackOrdinalByName("tracks\\roadamerica\\full")).toBe(
      18,
    );
    expect(iracingTrackGeometry.outline("18")).not.toBeNull();
    expect(outlineLengthMeters(iracingTrackGeometry.outline("18"))).toBeCloseTo(getIRacingTrack(18)!.lengthKm * 1000, 0);

    // Summit Point's native ID collides with another game's ordinal. It must
    // not inherit that unrelated centerline merely because the number matches;
    // its outline comes from its own official iRacing map.
    expect(getIRacingSharedTrackName(8)).toBeUndefined();
    expect(iracingTrackGeometry.outline("8")).toEqual(getIRacingOfficialOutline(8));
    expect(outlineLengthMeters(iracingTrackGeometry.outline("8"))).toBeCloseTo(getIRacingTrack(8)!.lengthKm * 1000, 0);
  });

  test("projects layout specifications and map-layer URLs", () => {
    const track = getAllIRacingTracks().find((entry) => entry.ordinal === 523);
    expect(track).toMatchObject({
      cornersPerLap: 21,
      pitRoadSpeedLimitMph: 45,
      numberPitStalls: 25,
      maxCars: 60,
      nightLighting: true,
      rainEnabled: true,
      latitude: 50.4369118,
      longitude: 5.969856,
      timeZone: "Europe/Brussels",
      pitMapUrl: "https://members-assets.iracing.com/public/track-maps/tracks_spa/523-spa-2024-up/pitroad.svg",
      startFinishMapUrl: "https://members-assets.iracing.com/public/track-maps/tracks_spa/523-spa-2024-up/start-finish.svg",
      turnsMapUrl: "https://members-assets.iracing.com/public/track-maps/tracks_spa/523-spa-2024-up/turns.svg",
    });
  });

  test("exposes physical direction only for oval maps", () => {
    expect(getIRacingOvalDirection(243)).toBe("right");
    expect(getIRacingOvalDirection(245)).toBe("left");
    expect(getIRacingOvalDirection(18)).toBeUndefined();
  });

  test("serves every official SVG as a renderable outline source", async () => {
    await registerDiscoveredTrack(
      "iracing",
      FUTURE_TRACK_ID,
      "Future Test Circuit",
    );
    const response = await trackRoutes.request(
      "/api/tracks?gameId=iracing",
    );

    expect(response.status).toBe(200);
    const tracks = (await response.json()) as Array<{
      id: string;
      hasOutline: boolean;
      hasMap: boolean;
      mapUrl: string | null;
      commonTrackName: string | null;
      cornersPerLap: number | null;
      pitRoadSpeedLimitMph: number | null;
      maxCars: number | null;
      rainEnabled: boolean | null;
    }>;
    expect(tracks).toHaveLength(getAllIRacingTracks().length + 1);
    expect(tracks.find((track) => track.id === "18")).toMatchObject({
      hasOutline: true,
      hasMap: true,
      commonTrackName: "road-america",
    });
    expect(tracks.find((track) => track.id === "523")).toMatchObject({
      cornersPerLap: 21,
      pitRoadSpeedLimitMph: 45,
      maxCars: 60,
      rainEnabled: true,
    });
    expect(tracks.find((track) => track.id === "8")).toMatchObject({
      hasOutline: true,
      hasMap: true,
      commonTrackName: null,
    });
    expect(
      tracks.find((track) => track.id === FUTURE_TRACK_ID),
    ).toMatchObject({
      hasOutline: false,
      hasMap: false,
      mapUrl: null,
      cornersPerLap: null,
      pitRoadSpeedLimitMph: null,
      maxCars: null,
      rainEnabled: null,
    });
  });
});
