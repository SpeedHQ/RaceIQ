import { and, eq } from "drizzle-orm";
import { db, readDb } from "./index"
import { discoveredCars } from "./schema";
import { withDatabaseWrite } from "./write-coordination";

export interface DiscoveredCarRow {
  id: number;
  gameId: string;
  carId: string;
  name: string;
  model: string;
  createdAt: string;
}

export async function registerDiscoveredCar(gameId: string, carId: string, name: string): Promise<void> {
  await withDatabaseWrite(async () => {
    await db.insert(discoveredCars).values({ gameId, carId, name }).onConflictDoNothing().run();
  });
}

export async function getDiscoveredCarName(gameId: string, carId: string): Promise<string | undefined> {
  const row = await readDb.select({ name: discoveredCars.name }).from(discoveredCars)
    .where(and(eq(discoveredCars.gameId, gameId), eq(discoveredCars.carId, carId))).get();
  return row?.name;
}

export async function listDiscoveredCars(gameId?: string): Promise<DiscoveredCarRow[]> {
  if (gameId) return readDb.select().from(discoveredCars).where(eq(discoveredCars.gameId, gameId)).all();
  return readDb.select().from(discoveredCars).all();
}
