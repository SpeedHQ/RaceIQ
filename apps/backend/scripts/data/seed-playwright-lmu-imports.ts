import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inArray } from "drizzle-orm";
import { db } from "@raceiq/backend-core/db/index";
import { sessions } from "@raceiq/backend-core/db/schema";
import { ROOT_DIR } from "@raceiq/backend-core/runtime/config/paths";
import { importSessionBin } from "@raceiq/backend-core/session-capture/import-capture";
import { makeLmuOpponentCapture } from "@raceiq/game-lmu/test-support/opponents";
import {
  LMU_SEED_IMPORT_KEYS,
  lmuSeedImportNote,
  SEEDED_PAGINATION_NOTE,
  SEEDED_PAGINATION_SESSION_COUNT,
  type LmuSeedImportKey,
} from "@raceiq/tooling-data/data/seed-lmu-playwright";

const REAL_CAPTURE_DIR = resolve(ROOT_DIR, "packages/game-lmu/test/fixtures/sessions");

/** One capture per Playwright variant; the spec that reads it asserts on the variant's own behavior. */
const CAPTURES: Record<LmuSeedImportKey, () => Buffer> = {
  "real-grid": () => readFileSync(resolve(REAL_CAPTURE_DIR, "lmu-real-opponents-grid-2026-10-22.bin.gz")),
  energy: () => makeLmuOpponentCapture({
    identity: "seed-energy",
    opponents: false,
    playerEnergy: { batteryChargeFraction: 0, stateOfCharge: 50, virtualEnergy: 0.875 },
  }),
  cadence: () => makeLmuOpponentCapture({
    identity: "seed-cadence",
    frequencyHz: 20,
    opponentScoringHz: 5,
    raceLineBoundaryFixture: true,
  }),
  boundary: () => makeLmuOpponentCapture({ identity: "seed-boundary", raceLineBoundaryFixture: true }),
  filter: () => makeLmuOpponentCapture({ identity: "seed-filter", timingOnlyOpponent: true }),
  unavailable: () => makeLmuOpponentCapture({ identity: "seed-unavailable", opponentMode: "unavailable" }),
};

async function importLabeled(bytes: Buffer, note: string, opponentRetention?: "removed"): Promise<number> {
  // The same call the /api/laps/import route makes, minus the background driver-profile work seeds opt out of.
  const { packetCount, laps } = await importSessionBin(bytes, "lmu", { ownership: "mine", notifyDriverProfile: false, opponentRetention });
  const sessionIds = [...new Set(laps.map((lap) => lap.sessionId))];
  if (packetCount === 0 || sessionIds.length !== 1) {
    throw new Error(`LMU seed import "${note}" created ${sessionIds.length} sessions from ${packetCount} packets`);
  }
  await db.update(sessions).set({ notes: note }).where(inArray(sessions.id, sessionIds)).run();
  return sessionIds[0]!;
}

/**
 * Imports the LMU sessions that read-only Playwright specs share. Run before the demo fixtures are
 * published: the dashboard's recent sessions list is the 10 newest rows and must keep the demo sessions.
 */
export async function seedPlaywrightLmuImports(): Promise<{ sessions: number }> {
  for (const key of LMU_SEED_IMPORT_KEYS) {
    await importLabeled(CAPTURES[key](), lmuSeedImportNote(key));
  }
  // These sessions only fill the list; dropping their opponent companion keeps each one under 1 MB instead of ~28 MB.
  const paginationCapture = makeLmuOpponentCapture({ identity: "seed-pagination", opponents: false });
  for (let index = 0; index < SEEDED_PAGINATION_SESSION_COUNT; index++) {
    await importLabeled(paginationCapture, SEEDED_PAGINATION_NOTE, "removed");
  }
  return { sessions: LMU_SEED_IMPORT_KEYS.length + SEEDED_PAGINATION_SESSION_COUNT };
}
