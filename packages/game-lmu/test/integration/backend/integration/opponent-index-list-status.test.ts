import { afterEach, expect, spyOn, test } from "bun:test";
import { realpathSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MessageChannel } from "node:worker_threads";
import { getLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { deleteSession, getSessions } from "@raceiq/backend-core/db/session-queries";
import { getLapReplaySource } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { validateLmuOpponentIndex } from "@raceiq/backend-core/lap-analysis/lmu-opponent-index";
import { importSessionBin } from "@raceiq/backend-core/session-capture/import-capture";
import {
  enqueueLmuOpponentIndex,
  getLmuOpponentIndexStatus,
  getLmuOpponentProcessingBySource,
  reconcileLmuOpponentIndexes,
  setLmuOpponentIndexTestPortForTest,
  startLmuOpponentIndexRuntime,
  stopLmuOpponentIndexRuntime,
} from "@raceiq/backend-core/session-capture/lmu-opponent-index-runtime";
import { registerActiveSessionQuery } from "@raceiq/backend-core/session-capture/session-activity";
import type { SessionCaptureSource } from "@raceiq/backend-core/session-capture/source-loader";
import { isSessionActive } from "@raceiq/backend-core/telemetry/live-pipeline";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { lmuServerAdapter } from "@raceiq/game-lmu";
import { makeLmuOpponentCapture } from "@raceiq/game-lmu/test-support/opponents";

const sessionIds: number[] = [];

afterEach(async () => {
  registerActiveSessionQuery(() => isSessionActive());
  await stopLmuOpponentIndexRuntime();
  for (const sessionId of sessionIds.splice(0)) await deleteSession(sessionId).catch(() => {});
  startLmuOpponentIndexRuntime();
});

async function importSource(identity: string): Promise<SessionCaptureSource> {
  const imported = await importSessionBin(
    makeLmuOpponentCapture({ identity: `${identity}-${crypto.randomUUID()}` }), "lmu", { notifyDriverProfile: false },
  );
  const { lapId } = imported.laps[0]!;
  sessionIds.push(...new Set(imported.laps.map((lap) => lap.sessionId)));
  const replay = await getLapReplaySource(lapId);
  const rawFile = replay?.captureManifestFile ?? replay?.rawFile;
  if (!replay || !rawFile) throw new Error(`Missing capture source for lap ${lapId}`);
  return {
    rawFile: realpathSync(rawFile), source: replay.source, gameId: "lmu", carId: replay.carId ?? "",
    trackId: replay.trackId ?? "", captureFormatVersion: replay.captureFormatVersion,
  };
}

async function countIndexParses(run: () => Promise<unknown>): Promise<number> {
  const parse = spyOn(JSON, "parse");
  try {
    await run();
    return parse.mock.calls.filter(([text]) => typeof text === "string" && text.includes('"algorithmVersion"')).length;
  } finally {
    parse.mockRestore();
  }
}

test("lists parse an unchanged opponent index once and notice a replaced index or dependency", async () => {
  initGameAdapters();
  registerServerGame(lmuServerAdapter);
  const first = await importSource("list-first");
  const second = await importSource("list-second");
  expect(await reconcileLmuOpponentIndexes({ awaitPreparation: true })).toBe("ready");
  await stopLmuOpponentIndexRuntime();
  const status = await getLmuOpponentIndexStatus(first);
  const publicationPath = status.publicationPath!;

  const processing = () => getLmuOpponentProcessingBySource([first.rawFile, second.rawFile]);
  const ready = { state: "ready", stage: null, error: null } as const;
  await getSessions("lmu");

  const later = new Date(statSync(publicationPath).mtimeMs + 5_000);
  utimesSync(publicationPath, later, later);
  expect(await countIndexParses(async () => { await getSessions("lmu"); await getSessions("lmu"); await getLaps("lmu"); })).toBe(1);
  const listed = await processing();
  for (const { rawFile } of [first, second]) {
    expect(listed.get(rawFile)).toEqual(ready);
    expect((await getLmuOpponentProcessingBySource([rawFile])).get(rawFile)).toEqual(ready);
  }

  const original = readFileSync(publicationPath);
  writeFileSync(publicationPath, Buffer.alloc(original.length, " "));
  const corrupted = await processing();
  expect(corrupted.get(first.rawFile)).toEqual({ state: "queued", stage: "opponent-index", error: null });
  expect(corrupted.get(second.rawFile)).toEqual(ready);
  writeFileSync(publicationPath, original);

  const { sourceRevision } = JSON.parse(original.toString("utf8")) as { sourceRevision: string };
  const expected = { sourceRevision, sourceDependencies: status.sourceDependencies };
  await validateLmuOpponentIndex(publicationPath, expected);
  const dependency = status.sourceDependencies[0]!.path;
  const changed = new Date(statSync(dependency).mtimeMs + 5_000);
  utimesSync(dependency, changed, changed);
  expect(await validateLmuOpponentIndex(publicationPath, expected).catch((error) => error.code)).toBe("SOURCE_CHANGED");
}, 120_000);

test("source discovery waits for recording to end and keeps requested sources", async () => {
  await stopLmuOpponentIndexRuntime();
  let recording = true;
  registerActiveSessionQuery(() => recording);
  const channel = new MessageChannel();
  const restorePort = setLmuOpponentIndexTestPortForTest(channel.port1);
  const requested = join(import.meta.dir, `missing-${crypto.randomUUID()}.bin`);
  const enqueued = Promise.withResolvers<void>();
  const discovered = Promise.withResolvers<void>();
  let discoveries = 0;
  try {
    channel.port2.on("message", (event: { type?: string; name?: string; id?: string; sourcePath?: string }) => {
      if (event.type === "barrier") {
        if (event.name === "source-discovery-complete") discoveries++;
        channel.port2.postMessage({ type: "release", id: event.id });
      }
      if (event.sourcePath !== requested) return;
      if (event.type === "scheduler-enqueue") enqueued.resolve();
      if (event.type === "scheduler-request") {
        discoveries++;
        discovered.resolve();
      }
    });
    channel.port2.start();
    startLmuOpponentIndexRuntime();
    enqueueLmuOpponentIndex(requested);
    await enqueued.promise;
    await Bun.sleep(250);
    expect(discoveries).toBe(0);
    recording = false;
    await discovered.promise;
  } finally {
    restorePort();
    channel.port2.close();
  }
}, 15_000);
