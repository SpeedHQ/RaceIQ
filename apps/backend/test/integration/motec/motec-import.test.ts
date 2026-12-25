import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readZip } from "@raceiq/backend-core/archive/bounded-unzip";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { initServerGameAdapters } from "../../../src/games/init";
import { importMotec, MOTEC_SESSION_SOURCE } from "@raceiq/backend-core/motec/import";
import { buildLapsZip, importLapsZip, LAPS_ZIP_VERSION } from "../../../src/laps/archive";
import { initMotecTargets } from "../../../src/games/motec-init";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { transferRoutes } from "../../../src/routes/laps/transfer-routes";
import { db } from "@raceiq/db";
import { laps as lapsTable, sessions, tunes } from "@raceiq/db/schema";
import { eq } from "drizzle-orm";
import { getAcEvoTrackByName } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { buildLd, buildLdx, syntheticStint } from "@raceiq/test-support/motec/ld";

const MOTEC_ARCHIVE = "packages/test-fixtures/artifacts/motec/acc-barcelona-porsche-992.zip";

initGameAdapters();

initServerGameAdapters();

initMotecTargets();

registerDriverProfileLapNotifier(() => {});

describe("importMotec end to end", () => {
  test("lands laps in the DB and marks the session as MoTeC-sourced", async () => {
    const { spec, beacons } = syntheticStint({ laps: 3, lapSeconds: 120, hz: 60 });
    const result = await importMotec(buildLd(spec), Buffer.from(buildLdx(beacons)), { gameId: "ac-evo" });

    // Three windows, but the last is still open when the log ends, so the
    // detector completes the two that closed at a beacon.
    expect(result.laps.length).toBeGreaterThanOrEqual(2);
    expect(result.packetCount).toBeGreaterThan(0);
    expect(result.meta.venue).toBe("spa");
    expect(result.unavailableFeatures).toEqual(expect.arrayContaining([
      { feature: "balance", missingSemanticIds: ["tires.tire-slip-angle"] },
      { feature: "brakeBias", missingSemanticIds: ["brakes.brake-bias"] },
    ]));
    expect(result.capabilities.length).toBeLessThan(TELEMETRY_CATALOG.variables.length);
    expect(result.capabilities).toEqual(expect.arrayContaining([
      { semanticId: "inputs.accel", label: "Accel", group: "Driver inputs", available: true },
      { semanticId: "inputs.brake", label: "Brake", group: "Driver inputs", available: true },
      { semanticId: "inputs.steer", label: "Steer", group: "Driver inputs", available: true },
      { semanticId: "inputs.gear", label: "Gear", group: "Driver inputs", available: true },
      { semanticId: "motion.speed", label: "Speed", group: "Vehicle motion", available: true },
      { semanticId: "engine.current-engine-rpm", label: "Current Engine RPM", group: "Engine", available: true },
      { semanticId: "brakes.brake-bias", label: "Front brake bias", group: "Brakes", available: false },
    ]));
    expect(result.capabilities).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ semanticId: "weather.air-temp" }),
      expect.objectContaining({ semanticId: "setup.tires.starting-pressure" }),
    ]));

    for (const lap of result.laps) {
      expect(lap.lapTime).toBeGreaterThan(115);
      expect(lap.lapTime).toBeLessThan(125);
    }

    const sessionIds = [...new Set(result.laps.map((l) => l.sessionId))];
    for (const id of sessionIds) {
      const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
      expect(row?.source).toBe(MOTEC_SESSION_SOURCE);
    }
  }, 30_000);

  test("exports and imports complete MoTeC source session", async () => {
    const { spec, beacons } = syntheticStint({ laps: 3, lapSeconds: 120, hz: 60 });
    const imported = await importMotec(buildLd(spec), Buffer.from(buildLdx(beacons)), {
      gameId: "ac-evo",
    });
    const sourceSessionId = imported.laps[0]!.sessionId;
    const sourceSession = await db.select().from(sessions).where(eq(sessions.id, sourceSessionId)).get();
    const sourceRows = await db.select().from(lapsTable).where(eq(lapsTable.sessionId, sourceSessionId)).all();
    const sourceArchive = readFileSync(sourceSession!.rawFile!);

    const exported = await buildLapsZip([sourceRows[0]!.id]);
    expect(exported.manifest.version).toBe(LAPS_ZIP_VERSION);
    expect(exported.manifest.entries).toHaveLength(1);
    expect(exported.manifest.entries[0]!.file).toEndWith(".motec.zip");
    expect(exported.manifest.entries[0]!.laps).toHaveLength(sourceRows.length);
    const outer = await readZip(exported.bytes);
    expect([...outer[exported.manifest.entries[0]!.file]!]).toEqual([...sourceArchive]);

    const roundTrip = await importLapsZip(exported.bytes);
    expect(roundTrip.errors).toEqual([]);
    expect(roundTrip.skipped).toBe(0);
    expect(roundTrip.imported).toBe(sourceRows.length);
    expect(new Set(roundTrip.laps.map((lap) => lap.sessionId)).size).toBe(1);
    const roundTripSession = await db.select().from(sessions).where(eq(sessions.id, roundTrip.laps[0]!.sessionId)).get();
    expect(roundTripSession?.gameId).toBe("ac-evo");
  }, 60_000);

  test("files laps under the user's chosen track, not the header's", async () => {
    const { spec, beacons } = syntheticStint({ laps: 3, lapSeconds: 120, hz: 60 });
    // Header says spa (see syntheticStint); import it as Monza instead.
    const monza = getAcEvoTrackByName("Monza", "GP")!;
    const result = await importMotec(buildLd(spec), Buffer.from(buildLdx(beacons)), {
      gameId: "ac-evo",
      carId: "",
      trackId: monza.id,
    });

    expect(result.carTrack.trackId).toBe(monza.id);
    for (const lap of result.laps) expect(lap.trackId).toBe(monza.id);
  }, 30_000);

  test("an optional setup is stamped on every imported lap", async () => {
    const { spec, beacons } = syntheticStint({ laps: 3, lapSeconds: 120, hz: 60 });
    const [tune] = await db
      .insert(tunes)
      .values({
        gameId: "ac-evo",
        name: "MoTeC import test setup",
        author: "test",
        carId: "",
        category: "race",
        settings: "{}",
      })
      .returning({ id: tunes.id });
    const tuneId = tune!.id;
    const result = await importMotec(buildLd(spec), Buffer.from(buildLdx(beacons)), {
      gameId: "ac-evo",
      carId: "",
      trackId: getAcEvoTrackByName("Monza", "GP")!.id,
      tuneId,
    });

    expect(result.laps.length).toBeGreaterThan(0);
    for (const lap of result.laps) {
      const [row] = await db.select().from(lapsTable).where(eq(lapsTable.id, lap.lapId));
      expect(row?.tuneId).toBe(tuneId);
    }
  }, 30_000);

  test("omitting the setup leaves laps unassigned rather than guessing one", async () => {
    const { spec, beacons } = syntheticStint({ laps: 3, lapSeconds: 120, hz: 60 });
    const result = await importMotec(buildLd(spec), Buffer.from(buildLdx(beacons)), {
      gameId: "ac-evo",
      carId: "",
      trackId: getAcEvoTrackByName("Monza", "GP")!.id,
    });

    for (const lap of result.laps) {
      const [row] = await db.select().from(lapsTable).where(eq(lapsTable.id, lap.lapId));
      expect(row?.tuneId).toBeNull();
    }
  }, 30_000);
  test("stages and imports a MoTeC archive through shared transfer route", async () => {
    const stageForm = new FormData();
    stageForm.append("file", new File([readFileSync(MOTEC_ARCHIVE)], "Barcelona-992-MoTeC.zip"));
    const stagedResponse = await transferRoutes.request("/api/laps/stage-motec", { method: "POST", body: stageForm });
    expect(stagedResponse.status).toBe(200);
    const staged = await stagedResponse.json() as { token: string; ldName: string; ldxName: string };
    expect(staged.ldName).toBe("Barcelona-porsche_992_gt3_r-4-2024.12.06-14.54.26.ld");
    expect(staged.ldxName).toBe("Barcelona-porsche_992_gt3_r-4-2024.12.06-14.54.26.ldx");

    const form = new FormData();
    form.append("motecToken", staged.token);
    form.append("gameId", "acc");
    form.append("carId", "33");
    form.append("trackId", "8");
    form.append("ownership", "mine");
    const response = await transferRoutes.request("/api/laps/import-motec", { method: "POST", body: form });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, gameId: "acc", imported: 1, packetCount: 6164 });
    const replay = await transferRoutes.request("/api/laps/import-motec", { method: "POST", body: form });
    expect(replay.status).toBe(410);
  });
});
