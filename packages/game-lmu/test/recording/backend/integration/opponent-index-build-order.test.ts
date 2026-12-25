import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { MessageChannel } from "node:worker_threads";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { getLapReplaySource } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { importSessionBin } from "@raceiq/backend-core/session-capture/import-capture";
import {
  getLmuOpponentIndexStatus,
  prioritizeLmuOpponentIndex,
  reconcileLmuOpponentIndexes,
  setLmuOpponentIndexTestPortForTest,
  startLmuOpponentIndexRuntime,
  stopLmuOpponentIndexRuntime,
} from "@raceiq/backend-core/session-capture/lmu-opponent-index-runtime";
import type { SessionCaptureSource } from "@raceiq/backend-core/session-capture/source-loader";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { lmuServerAdapter } from "@raceiq/game-lmu";
import { makeLmuOpponentCapture } from "@raceiq/game-lmu/test-support/opponents";

async function captureSource(lapId: number): Promise<SessionCaptureSource> {
  const source = await getLapReplaySource(lapId);
  const rawFile = source?.captureManifestFile ?? source?.rawFile;
  if (!source || !rawFile) throw new Error(`Missing capture source for lap ${lapId}`);
  return {
    rawFile: realpathSync(rawFile),
    source: source.source,
    gameId: "lmu",
    carId: source.carId ?? "",
    trackId: source.trackId ?? "",
    captureFormatVersion: source.captureFormatVersion,
  };
}

test("background indexing builds a prioritized source first, then the newest session first", async () => {
  initGameAdapters();
  registerServerGame(lmuServerAdapter);
  const channel = new MessageChannel();
  const releaseTestPort = setLmuOpponentIndexTestPortForTest(channel.port1);
  const sources: SessionCaptureSource[] = [];
  const sessionIds: number[] = [];
  const admitted: string[] = [];
  const allAdmitted = Promise.withResolvers<void>();
  const allEnqueued = Promise.withResolvers<void>();
  let enqueued = 0;
  let prioritized = false;
  let oldestPath = "";
  try {
    channel.port2.on("message", (event: { type?: string; name?: string; id?: string; sourcePath?: string }) => {
      if (event.type === "scheduler-enqueue" && ++enqueued === 3) allEnqueued.resolve();
      if (event.type !== "barrier") return;
      const release = () => channel.port2.postMessage({ type: "release", id: event.id });
      if (event.name === "admission-granted" && sources.some((source) => source.rawFile === event.sourcePath) &&
          admitted.push(event.sourcePath!) === sources.length) allAdmitted.resolve();
      if (event.name === "source-discovery-complete" && oldestPath && !prioritized) {
        // Opening the oldest session while discovery is underway must move it to the front.
        prioritized = true;
        void prioritizeLmuOpponentIndex(oldestPath).then(release);
        return;
      }
      release();
    });
    channel.port2.start();
    for (const name of ["oldest", "middle", "newest"]) {
      const imported = await importSessionBin(makeLmuOpponentCapture({ identity: `order-${name}-${crypto.randomUUID()}` }), "lmu", { notifyDriverProfile: false });
      sessionIds.push(...new Set(imported.laps.map(({ sessionId }) => sessionId)));
      sources.push(await captureSource(imported.laps[0]!.lapId));
    }
    const [oldest, middle, newest] = sources as [SessionCaptureSource, SessionCaptureSource, SessionCaptureSource];
    // Imports prioritize their own sources; stopping clears that so only the explicit priority below remains.
    await allEnqueued.promise;
    await stopLmuOpponentIndexRuntime();
    oldestPath = oldest.rawFile;
    startLmuOpponentIndexRuntime();
    await allAdmitted.promise;
    // Every source is admitted, so waiting on them cannot change the order already recorded.
    expect(await reconcileLmuOpponentIndexes({ awaitPreparation: true })).toBe("ready");
    for (const source of sources) expect((await getLmuOpponentIndexStatus(source)).indexState).toBe("ready");
    expect(admitted).toEqual([oldest.rawFile, newest.rawFile, middle.rawFile]);
  } finally {
    releaseTestPort();
    channel.port2.close();
    await stopLmuOpponentIndexRuntime();
    for (const sessionId of sessionIds) await deleteSession(sessionId).catch(() => {});
    // A stopped runtime ignores every later index request in this process.
    startLmuOpponentIndexRuntime();
  }
}, 600_000);
