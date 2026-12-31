/** Prints one line of geometry per catalog track of the game in argv, so a test can compare a bundled run with an installed pack. */
import { closeDb } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { loadTrackSegments } from "@raceiq/game-sdk/tracks/segments";
import { initServerGameAdapters } from "@raceiq/game-servers";
import { loadTrackGeometryCenterline } from "@raceiq/shared/racing/tracks/storage/meta";
import { trackRoutes } from "@raceiq/tracks-catalogue/server";

const gameId = process.argv[2]!;
await initDb();
initServerGameAdapters();
const adapter = getServerGame(gameId);
const provider = adapter.trackGeometry;
if (!provider) throw new Error(`${gameId} has no track geometry`);
const response = await trackRoutes.request(`/api/tracks?gameId=${gameId}`);
if (!response.ok) throw new Error(`/api/tracks failed for ${gameId}: ${response.status}`);
const digest = (value: unknown) => value == null || (Array.isArray(value) && value.length === 0) ? null : Bun.hash(JSON.stringify(value)).toString(36);

for (const track of await response.json() as { id: string }[]) {
  const slug = adapter.getSharedTrackName?.(track.id);
  console.log(JSON.stringify({
    track,
    boundaries: digest(provider.boundaries(track.id)),
    outline: digest(provider.outline(track.id, { sharedName: slug })),
    raceLine: digest(provider.raceLine(track.id)),
    altitude: digest(provider.altitude?.(track.id)),
    referenceOutline: digest(provider.referenceOutline?.(track.id)),
    map: digest(await provider.map?.(track.id)),
    lapStart: provider.sharedSegmentOffset?.(track.id) ?? null,
    segments: slug ? digest(loadTrackSegments(slug, gameId, track.id)) : null,
    centerline: slug ? digest(loadTrackGeometryCenterline(slug, gameId)) : null,
  }));
}
closeDb();
