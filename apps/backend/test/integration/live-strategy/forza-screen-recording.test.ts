import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asc, eq, gt, inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { getSessionResult } from "@raceiq/db/session-result-queries";
import { iterateSessionTelemetry } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { resetParserState } from "@raceiq/backend-core/games/packet-dispatch";
import { setMirroredRunningGame } from "@raceiq/backend-core/games/running-game";
import { liveScreenStandings } from "@raceiq/backend-core/live-strategy/screen-standings/live";
import { reconcileSessionResult } from "@raceiq/backend-core/race-results/reconcile";
import { reprocessSession } from "@raceiq/backend-core/session-capture/reprocess";
import { flushSessionRecorder, processPacket } from "@raceiq/backend-core/telemetry/live-pipeline";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { SparseSessionRecorder } from "@raceiq/capture-formats/session/sparse-recorder";
import { parseForzaPacket } from "@raceiq/game-fm-2023/parser";
import { withScreenReading } from "@raceiq/game-fm-2023/screen-reading";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { raceLap } from "@raceiq/shared/racing/live/race-time-left";
import type { ScreenRow } from "@raceiq/shared/telemetry/live/screen-standings";
import { readUdpDump } from "@raceiq/test-support/recordings/udp";
import { buildLapsZip, importLapsZip } from "../../../src/laps/archive";
import { UdpReceiver } from "../../../src/runtime/udp-receiver";
import { latestSessionId, startLiveWorkerHarness } from "../../support/runtime/live-worker-harness";
import { bindFreeUdpPort, LOOPBACK, startUdpSender } from "../../support/runtime/live-worker-udp-replay";

const BATCH = 100;
/** One finished lap, and the start of the next. */
const RACE = [3_200, 9_000] as const;
const PENALTY = { kind: "distance", value: 0.5, unit: "mi" };

let harness: Awaited<ReturnType<typeof startLiveWorkerHarness>>;
let datagrams: Buffer[];
let sequence = 0;

beforeAll(async () => {
  harness = await startLiveWorkerHarness("fm-2023");
  datagrams = readUdpDump("packages/test-fixtures/artifacts/sessions/fm-2023-with-pitting.bin.gz", RACE[1]).slice(...RACE);
});
afterAll(() => {
  setMirroredRunningGame(null);
  harness.close();
});

const text = (value: string) => ({ text: value, confidence: 0.95 });

/** What the shell reads while `datagram` is the newest frame. */
function readScreen(datagram: Buffer, tire: string, penalty: boolean): void {
  const packet = parseForzaPacket(datagram);
  if (!packet) return;
  const row: ScreenRow = {
    position: text(String(packet.RacePosition)), name: text("Me"), gap: text("--"), penalty: penalty ? text("0.500 MI") : null,
    carNumber: null, pitStops: null, gapColor: null, offLap: null, inPit: null, isPlayer: true,
  };
  for (let reads = 0; reads < 2; reads++) {
    liveScreenStandings.read({ version: 1, gameId: "fm-2023", sequence: sequence++, capturedAgoMs: 0, rows: [row], lapCount: text(`${raceLap(packet)}/13`), tire: text(tire) });
  }
}

async function record(enabled: boolean) {
  const region = { x: 0.02, y: 0.1, width: 0.2, height: 0.3 };
  const settings = loadSettings();
  await saveSettings({ ...settings, screenStandings: { ...settings.screenStandings, "fm-2023": { enabled, region } } });
  const since = await latestSessionId();
  resetParserState("fm-2023");
  setMirroredRunningGame("fm-2023");
  const processed: Promise<void>[] = [];
  const receiver = new UdpReceiver({
    ingest: processPacket,
    schedule: (_datagram, _frameTimeMs, process) => { processed.push(process()); },
  });
  const sender = startUdpSender();
  try {
    const port = await bindFreeUdpPort((candidate) => receiver.start(candidate, LOOPBACK));
    for (let sent = 0; sent < datagrams.length; sent += BATCH) {
      const batch = datagrams.slice(sent, sent + BATCH);
      await sender.send(port, [batch]);
      await harness.until(() => receiver.counters.totalPackets >= sent + batch.length);
      await Promise.all(processed.splice(0));
      // The tires change near the end of the first lap, as they do when it ends in the pits.
      readScreen(batch.at(-1)!, sent < 5_000 ? "M" : "W", sent >= 1_000);
    }
    await flushSessionRecorder();
  } finally {
    await receiver.stop();
    await sender.close();
  }
  const session = await db.select({ id: sessions.id }).from(sessions).where(gt(sessions.id, since)).orderBy(asc(sessions.id)).get();
  return session!.id;
}

async function stored(sessionId: number) {
  await reconcileSessionResult(sessionId, "fm-2023");
  const readings = new Set<string>();
  let frames = 0;
  for await (const packet of iterateSessionTelemetry(sessionId, "fm-2023")) {
    frames++;
    readings.add(JSON.stringify([packet.screenTotalLaps ?? null, packet.screenTireCompound ?? null, packet.screenPenalty === undefined ? "unknown" : packet.screenPenalty]));
  }
  const rows = await db.select().from(laps).where(eq(laps.sessionId, sessionId)).orderBy(asc(laps.id)).all();
  const result = await getSessionResult(sessionId, "fm-2023");
  return {
    frames,
    readings: [...readings],
    compounds: rows.filter((lap) => lap.lapTime > 0).map((lap) => lap.tyreCompound),
    tyreStrategy: result?.tyreStrategy ?? null,
    penalties: result?.events.filter((event) => event.eventType === "penalty").map((event) => event.source) ?? [],
  };
}

test("laps, compound and own penalty are recorded in the frames and survive reprocessing and export", async () => {
  const sessionId = await record(true);
  const live = await stored(sessionId);
  expect(live.readings).toContain(JSON.stringify([null, null, "unknown"]));
  expect(live.readings).toContain(JSON.stringify([13, "medium", null]));
  expect(live.readings).toContain(JSON.stringify([13, "wet", PENALTY]));
  expect(live.compounds[0]).toBe("medium");
  expect(live.tyreStrategy).toBe("medium");
  expect(live.penalties).toEqual([expect.objectContaining({ channel: "screen.penalty", penalty: PENALTY })]);

  await reprocessSession(sessionId);
  expect(await stored(sessionId)).toEqual(live);

  const lapIds = (await db.select({ id: laps.id }).from(laps).where(eq(laps.sessionId, sessionId)).all()).map(({ id }) => id);
  const { bytes } = await buildLapsZip(lapIds);
  await db.delete(laps).where(inArray(laps.id, lapIds));
  const imported = await importLapsZip(bytes);
  expect(imported.errors).toEqual([]);
  const copy = await stored(await latestSessionId());
  expect({ compounds: copy.compounds, tyreStrategy: copy.tyreStrategy, penalties: copy.penalties }).toEqual({ compounds: live.compounds, tyreStrategy: live.tyreStrategy, penalties: live.penalties });
  expect(copy.readings).toContain(JSON.stringify([13, "wet", PENALTY]));
}, 120_000);

test("a race recorded with screen reading off holds no reading", async () => {
  const off = await stored(await record(false));
  expect(off).toMatchObject({ readings: [JSON.stringify([null, null, "unknown"])], tyreStrategy: null, penalties: [] });
  expect(new Set(off.compounds)).toEqual(new Set([""]));
}, 120_000);

test("a recording that a crash cut off inside a frame keeps every frame before it", async () => {
  const path = join(resolveDataDir(), "cut-screen-recording.bin");
  const recorder = new SparseSessionRecorder("fm-2023");
  recorder.start(path);
  recorder.writeMetaFrame();
  const withLaps = (frame: Buffer) => withScreenReading(frame, () => ({ totalLaps: 13, tireCompound: "medium", penalty: null }));
  const frames = datagrams.slice(0, 6).map((frame, index) => index < 3 ? frame : withLaps(frame));
  for (const frame of frames) recorder.writeRecord(frame);
  await recorder.stop();
  const records = [...iterateSessionCaptureRecords(readFileSync(path).subarray(0, -5), undefined, { strict: false })];
  expect(records.flatMap((entry) => entry.kind === "frame" ? [entry.frame] : [])).toEqual(frames.slice(0, 5));
});
