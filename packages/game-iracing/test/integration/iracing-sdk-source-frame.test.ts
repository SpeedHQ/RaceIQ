import { registerGame } from "@raceiq/shared/games/registry";
import { iracingServerAdapter } from "../../src/index";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { getDiscoveredCarName, listDiscoveredCars, registerDiscoveredCar } from "@raceiq/db/discovered-cars";
import {
  getDiscoveredTrackName,
  listDiscoveredTracks,
  registerDiscoveredTrack,
} from "@raceiq/db/discovered-tracks";
import { db } from "@raceiq/db";
import { discoveredCars, discoveredTracks } from "@raceiq/db/schema";
import { registerLiveIRacingIdentity } from "../../src/identity";
import {
  injectDiscoveredIRacingIdentity,
  iracingAdapter,
} from "@raceiq/game-iracing-metadata/index";
import { sampleFrame } from "../support/games/iracing-sdk";

const identities = { registerCar: registerDiscoveredCar, registerTrack: registerDiscoveredTrack, getCarName: getDiscoveredCarName, getTrackName: getDiscoveredTrackName };
registerGame(iracingServerAdapter);
registerServerGame(iracingServerAdapter);
describe("iRacing raw source frame parser integration", () => {
  test("persists live source identity once per ID for restart hydration", async () => {
    const carOrdinal = 900_042;
    const trackOrdinal = 900_099;

    try {
      await registerLiveIRacingIdentity(identities, {
        ...sampleFrame().session,
        carId: carOrdinal,
        carName: "Persisted GT3",
        trackId: trackOrdinal,
        trackName: "Persisted Raceway",
      });
      await registerLiveIRacingIdentity(identities, {
        ...sampleFrame().session,
        carId: carOrdinal,
        carName: "Later Rename",
        trackId: trackOrdinal,
        trackName: "Later Track Rename",
      });

      expect(await getDiscoveredCarName("iracing", String(carOrdinal))).toBe("Persisted GT3");
      expect(await getDiscoveredTrackName("iracing", String(trackOrdinal))).toBe("Persisted Raceway");
      expect(
        (await listDiscoveredCars("iracing")).filter((row) => row.carId === String(carOrdinal)),
      ).toHaveLength(1);
      expect(
        (await listDiscoveredTracks("iracing")).filter((row) => row.trackId === String(trackOrdinal)),
      ).toHaveLength(1);
      expect(iracingAdapter.getCarName(String(carOrdinal))).toBe("Persisted GT3");
      expect(iracingAdapter.getTrackName(String(trackOrdinal))).toBe("Persisted Raceway");

      injectDiscoveredIRacingIdentity(
        await listDiscoveredCars("iracing"),
        await listDiscoveredTracks("iracing"),
      );
      expect(iracingAdapter.getCarName(String(carOrdinal))).toBe("Persisted GT3");
      expect(iracingAdapter.getTrackName(String(trackOrdinal))).toBe("Persisted Raceway");
    } finally {
      await db
        .delete(discoveredCars)
        .where(and(
          eq(discoveredCars.gameId, "iracing"),
          eq(discoveredCars.carId, String(carOrdinal)),
        ))
        .run();
      await db
        .delete(discoveredTracks)
        .where(and(
          eq(discoveredTracks.gameId, "iracing"),
          eq(discoveredTracks.trackId, String(trackOrdinal)),
        ))
        .run();
    }
  });
});
