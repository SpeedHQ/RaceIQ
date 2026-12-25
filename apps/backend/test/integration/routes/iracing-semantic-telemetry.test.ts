import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { lapWorkerJobs } from "@raceiq/lap-replay/server/lap-worker-jobs";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { lapRoutes } from "../../../src/routes/laps/index";
import { initServerGameAdapters } from "../../../src/games/init";
import { createIRacingIncidentFixture, type IRacingIncidentFixtureRecord } from "../../support/iracing-incident-fixture";

initGameAdapters();
initServerGameAdapters();
beforeAll(() => runWorkerJobsInline(lapWorkerJobs));
afterAll(() => runWorkerJobsInline(null));

const sessionIds: number[] = [];
const tempDirs: string[] = [];
afterEach(async () => {
  for (const sessionId of sessionIds.splice(0)) {
    await db.delete(laps).where(eq(laps.sessionId, sessionId)).run();
    await db.delete(sessions).where(eq(sessions.id, sessionId)).run();
  }
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

interface ReplayValue { semanticId: string; value: unknown; state?: string; freshness?: string }
interface Replay { envelopes: Array<{ values: ReplayValue[] }> }

async function seedNativeLap(records: IRacingIncidentFixtureRecord[]) {
  const fixture = createIRacingIncidentFixture({ records });
  const dir = await mkdtemp(join(tmpdir(), "raceiq-iracing-semantic-"));
  tempDirs.push(dir);
  const rawFile = join(dir, "capture.bin");
  await writeFile(rawFile, fixture.bytes);
  const session = await db.insert(sessions).values({ gameId: "iracing", carId: "semantic-fixture-car", trackId: "semantic-fixture-track", rawFile })
    .returning({ id: sessions.id }).get();
  sessionIds.push(session!.id);
  const window = fixture.windows[0]!;
  const lap = await db.insert(laps).values({ sessionId: session!.id, lapNumber: 1, lapTime: 4, isValid: true, rawByteOffset: window.rawByteOffset, rawFrameCount: window.rawFrameCount })
    .returning({ id: laps.id }).get();
  return lap!.id;
}

describe("GET /api/laps/:id/semantic-telemetry for iRacing", () => {
  test("keeps world position unavailable while measured GPS stays available", async () => {
    const records: IRacingIncidentFixtureRecord[] = [];
    for (let i = 0; i < 6; i++) {
      records.push({ kind: "sample", sample: { lapId: 1, values: {
        SessionTime: 50 + i * 0.05, SessionTick: 1000 + i, Lap: 1, LapCurrentLapTime: i * 0.05, PlayerCarIdx: 0, PlayerTrackSurface: 3,
        Speed: 30 + i, Lat: 38.7 + i * 1e-5, Lon: -1.6 + i * 1e-5, LapDistPct: i / 100,
      } } });
    }
    const lapId = await seedNativeLap(records);

    const response = await lapRoutes.request(`/api/laps/${lapId}/semantic-telemetry`, { headers: { "X-Game-Id": "iracing" } });
    expect(response.status).toBe(200);
    const body = await response.json() as Replay;
    expect(body.envelopes).toHaveLength(6);

    const usable = (entry: ReplayValue | undefined) => entry !== undefined && typeof entry.value === "number" && Number.isFinite(entry.value)
      && (entry.state == null || entry.state === "ok") && (entry.freshness == null || entry.freshness === "fresh");
    for (const frame of body.envelopes) {
      for (const id of ["motion.position-x", "motion.position-z"]) {
        expect(usable(frame.values.find((entry) => entry.semanticId === id)), `iRacing replay keeps unsupported ${id} unavailable`).toBe(false);
      }
    }
    const measured = body.envelopes.filter((frame) => usable(frame.values.find((entry) => entry.semanticId === "motion.latitude"))
      && usable(frame.values.find((entry) => entry.semanticId === "motion.longitude")));
    expect(measured.length, "measured GPS frames remain usable").toBeGreaterThan(2);
  });
});
