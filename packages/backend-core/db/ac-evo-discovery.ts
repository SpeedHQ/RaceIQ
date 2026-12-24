import { injectDiscoveredAcEvoCars } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { injectDiscoveredAcEvoTracks } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { acEvoCarId, acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { and, eq } from "drizzle-orm";
import { db, readDb } from "@raceiq/db";
import { listDiscoveredCars } from "@raceiq/db/discovered-cars";
import { listDiscoveredTracks } from "@raceiq/db/discovered-tracks";
import { discoveredCars, discoveredTracks } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";

export async function registerAcEvoCar(name: string, model = ""): Promise<string> {
  const id = acEvoCarId(name);
  if (!id) return "";
  await withDatabaseWrite(async () => {
    await db.insert(discoveredCars).values({
      gameId: "ac-evo", carId: id, name: id, model,
    }).onConflictDoNothing().run();
  });
  injectDiscoveredAcEvoCars([{ id, name: id, model }]);
  return id;
}

export async function hydrateDiscoveredAcEvoCars(): Promise<void> {
  injectDiscoveredAcEvoCars((await listDiscoveredCars("ac-evo")).map((row) => ({
    id: row.carId, name: row.name, model: row.model,
  })));
}

export async function registerAcEvoTrack(trackName: string, trackConfiguration: string): Promise<string> {
  if (!trackName.trim()) return "";
  const name = trackName.trim();
  const configuration = trackConfiguration.trim();
  const id = acEvoTrackId(name, configuration);
  await withDatabaseWrite(async () => {
    await db.insert(discoveredTracks).values({
      gameId: "ac-evo", trackId: id, name,
      trackName: name, trackConfiguration: configuration,
    }).onConflictDoNothing().run();
  });
  injectDiscoveredAcEvoTracks([{ id, name, trackName: name, trackConfiguration: configuration }]);
  return id;
}

export async function getDiscoveredAcEvoTrackSource(
  trackId: string,
): Promise<{ trackName: string; trackConfiguration: string } | undefined> {
  const row = await readDb.select({
    trackName: discoveredTracks.trackName,
    trackConfiguration: discoveredTracks.trackConfiguration,
  }).from(discoveredTracks)
    .where(and(eq(discoveredTracks.gameId, "ac-evo"), eq(discoveredTracks.trackId, trackId))).get();
  if (!row?.trackName || row.trackConfiguration === null) return undefined;
  return { trackName: row.trackName, trackConfiguration: row.trackConfiguration };
}

export async function hydrateDiscoveredAcEvoTracks(): Promise<void> {
  injectDiscoveredAcEvoTracks((await listDiscoveredTracks("ac-evo")).map((row) => ({
    id: row.trackId,
    name: row.name, trackName: row.trackName, trackConfiguration: row.trackConfiguration,
  })));
}
