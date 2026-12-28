import { readFileSync } from "node:fs";
import { db } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { sessions } from "@raceiq/db/schema";
import { eq } from "drizzle-orm";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";

export async function loadSessionCapture(sessionId: number) {
  initGameAdapters();
  initServerGameAdapters();
  // DB setup is no longer implicit in the import — it must be awaited explicitly.
  await initDb();

  const sess = await db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!sess?.rawFile) { console.log("no rawFile"); process.exit(1); }
  return { sess, buf: readFileSync(sess.rawFile) };
}
