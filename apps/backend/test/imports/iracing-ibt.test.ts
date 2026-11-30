import {
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { and, eq } from "drizzle-orm";
import {
  existsSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { basename } from "node:path";
import { db } from "@raceiq/backend-core/db/index";
import { getDiscoveredCarName } from "@raceiq/backend-core/db/discovered-cars";
import { getDiscoveredTrackName } from "@raceiq/backend-core/db/discovered-tracks";
import { resolveRecordingGameDirectory } from "@raceiq/backend-core/runtime/config/recording-directory";
import { discoveredCars, discoveredTracks, sessions } from "@raceiq/backend-core/db/schema";
import { IRacingIbtReader } from "@raceiq/game-iracing/ibt-reader";
import { IRacingTelemetrySource } from "@raceiq/game-iracing/source";
import { importedNativeValuesFor } from "@raceiq/backend-core/session-capture/source-loader";
import { getLapById, getLapsRaw } from "@raceiq/backend-core/db/lap-read-queries";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { cancelStagedIbt, commitStagedIbt, stageIbtUpload } from "../../src/imports/iracing-ibt";
import { previewIbtFile } from "@raceiq/game-iracing/ibt-preview";
import { initServerGameAdapters } from "../../src/games/init";
import { iracingAdapter } from "@raceiq/game-iracing-metadata/index";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import {
  createRecording,
  drivenRows,
  syntheticSessionInfo,
} from "@raceiq/game-iracing/test-support/games/iracing-ibt";
import type { SyntheticIdentity } from "@raceiq/game-iracing/test-support/games/iracing-ibt";

initGameAdapters();
initServerGameAdapters();
registerDriverProfileLapNotifier(() => {});

describe("IRacingIbt import workflow", () => {
  test("previews a driven recording without writing it to the database", async () => {
    const recording = createRecording("driven.ibt", drivenRows());
    try {
      const preview = await previewIbtFile(recording.path);
      expect(preview).toMatchObject({
        gameId: "iracing",
        trackName: "Road America",
        carName: "GT3 Test Car",
        drivingFrames: 6,
        lapTransitions: 2,
        candidateLapCount: 1,
        canImport: true,
        reason: null,
      });
      expect(preview.maxSpeedMph).toBeGreaterThan(100);
    } finally {
      recording.cleanup();
    }
  });

  test("commits a staged IBT through the normal pipeline and stores original source", async () => {
    const importedIdentity: SyntheticIdentity = {
      trackId: 910_099,
      trackName: "Imported Raceway",
      carId: 910_042,
      carName: "Imported GT3",
    };
    const rows = drivenRows();
    const prefix = Array.from({ length: 600 }, (_, index) => ({ ...rows[0]!, sessionTime: index / 60, sessionTick: index }));
    const recording = createRecording("driven.ibt", [...prefix, ...rows.slice(1)], importedIdentity);
    try {
      const path = recording.path;
      const bytes = readFileSync(path);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });

      let sessionId: number | null = null;
      let rawFile: string | null = null;
      let filesBeforeImport: Set<string> | null = null;
      try {
        const staged = await stageIbtUpload(
          body,
          "driven.ibt",
          bytes.byteLength,
        );
        const recordingDirectory = resolveRecordingGameDirectory("iracing");
        filesBeforeImport = new Set(existsSync(recordingDirectory) ? readdirSync(recordingDirectory) : []);
        expect(staged.preview.candidateLapCount).toBe(1);

        const readLatest = IRacingIbtReader.prototype.readLatest;
        let readCount = 0;
        let progressAtLiveDispatch = 0;
        let livePoll: Promise<boolean> | undefined;
        const live = new IRacingTelemetrySource({
          reader: { start() {}, async stop() {}, readLatest: () => ({ tick: 1, sessionInfoUpdate: 1, sessionInfo: syntheticSessionInfo(importedIdentity), values: { SessionNum: 0 } }) },
          dispatchRawFrame: async () => { progressAtLiveDispatch = readCount; },
        });
        const reader = spyOn(IRacingIbtReader.prototype, "readLatest").mockImplementation(function (this: IRacingIbtReader) {
          if (++readCount === 1) setTimeout(() => { livePoll = live.pollOnce(); }, 0);
          return readLatest.call(this);
        });
        const imported = await commitStagedIbt(staged.token!).finally(() => reader.mockRestore());
        expect(await livePoll).toBe(true);
        expect(progressAtLiveDispatch).toBeGreaterThan(0);
        expect(progressAtLiveDispatch).toBeLessThan(prefix.length);
        expect(imported.packetCount).toBe(prefix.length + rows.length - 1);
        expect(imported.laps).toHaveLength(1);
        expect(imported.laps[0]).toMatchObject({
          lapNumber: 2,
          carId: String(importedIdentity.carId),
          trackId: String(importedIdentity.trackId),
        });
        expect(
          await getDiscoveredCarName("iracing", String(importedIdentity.carId)),
        ).toBe(importedIdentity.carName);
        expect(
          await getDiscoveredTrackName("iracing", String(importedIdentity.trackId)),
        ).toBe(importedIdentity.trackName);
        expect(iracingAdapter.getCarName(String(importedIdentity.carId))).toBe(
          importedIdentity.carName,
        );
        expect(iracingAdapter.getTrackName(String(importedIdentity.trackId))).toBe(
          importedIdentity.trackName,
        );

        sessionId = imported.laps[0].sessionId;
        const replay = await getLapById(imported.laps[0].lapId);
        expect(replay?.telemetry.map(packet => importedNativeValuesFor(packet)?.SessionTick)).toContain(6300);
        const [stored] = await getLapsRaw([imported.laps[0].lapId]);
        rawFile = stored?.rawFile ?? null;
        expect(rawFile).toEndWith(".ibt");
        expect(rawFile ? existsSync(rawFile) : false).toBe(true);
        expect(rawFile ? readFileSync(rawFile).equals(bytes) : false).toBe(true);
        const newFiles = readdirSync(resolveRecordingGameDirectory("iracing")).filter((file) => !filesBeforeImport?.has(file));
        expect(newFiles).toContain(basename(rawFile!));
        expect(newFiles.some((file) => file.endsWith(".bin"))).toBe(false);
        const [session] = await db.select({ source: sessions.source }).from(sessions).where(eq(sessions.id, sessionId!)).all();
        expect(session?.source).toBe("ibt");
      } finally {
        if (sessionId !== null) await deleteSession(sessionId);
        expect(rawFile ? existsSync(rawFile) : false).toBe(false);
        await db
          .delete(discoveredCars)
          .where(
            and(
              eq(discoveredCars.gameId, "iracing"),
              eq(discoveredCars.carId, String(importedIdentity.carId)),
            ),
          )
          .run();
        await db
          .delete(discoveredTracks)
          .where(
            and(
              eq(discoveredTracks.gameId, "iracing"),
              eq(discoveredTracks.trackId, String(importedIdentity.trackId)),
            ),
          )
          .run();
      }
    } finally {
      recording.cleanup();
    }
  });

  test("rejects an IBT preview containing only an initial partial lap", async () => {
    const recording = createRecording();
    try {
      const preview = await previewIbtFile(recording.path);

      expect(preview.canImport).toBe(false);
      expect(preview.candidateLapCount).toBe(0);
      expect(preview.reason).toContain("No complete laps");
    } finally {
      recording.cleanup();
    }
  });
  test("cancel removes staged IBT and prevents commit", async () => {
    const recording = createRecording("cancel.ibt", drivenRows());
    try {
      const bytes = readFileSync(recording.path);
      const staged = await stageIbtUpload(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }), "cancel.ibt", bytes.byteLength);
      expect(staged.token).not.toBeNull();
      cancelStagedIbt(staged.token!);
      await expect(commitStagedIbt(staged.token!)).rejects.toThrow("expired or was already used");
    } finally {
      recording.cleanup();
    }
  });
});
