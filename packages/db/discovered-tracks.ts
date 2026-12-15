import { and, eq } from "drizzle-orm";
import { db, readDb } from "./index"
import { discoveredTracks } from "./schema";
import { withDatabaseWrite } from "./write-coordination";


export interface DiscoveredTrackRow {
  id: number;
  gameId: string;
  trackId: string;
  name: string;
  trackName: string | null;
  trackConfiguration: string | null;
  createdAt: string;
}

export async function registerDiscoveredTrack(gameId: string, trackId: string, name: string): Promise<void> {
  await withDatabaseWrite(async () => {
    await db.insert(discoveredTracks).values({ gameId, trackId, name }).onConflictDoNothing().run();
  });
}

export async function getDiscoveredTrackName(gameId: string, trackId: string): Promise<string | undefined> {
  const row = await readDb.select({ name: discoveredTracks.name }).from(discoveredTracks)
    .where(and(eq(discoveredTracks.gameId, gameId), eq(discoveredTracks.trackId, trackId))).get();
  return row?.name;
}

export async function listDiscoveredTracks(gameId?: string): Promise<DiscoveredTrackRow[]> {
  if (gameId) return readDb.select().from(discoveredTracks).where(eq(discoveredTracks.gameId, gameId)).all();
  return readDb.select().from(discoveredTracks).all();
}

