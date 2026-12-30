import { expect, test } from "bun:test";
import { db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { and, eq, gt } from "drizzle-orm";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { drainSessionRecorderWrites } from "@raceiq/backend-core/telemetry/live-pipeline";
import { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import { ACEVO_STATUS, GRAPHICS_EVO, PHYSICS, STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import type { Triplet } from "@raceiq/game-kunos/triplet-pipeline";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";
import { isLiveTelemetryFrameMessageV1, isLiveTelemetrySchemaMessageV1, type LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { initServerGameAdapters } from "../../../src/games/init";
import { startHttpServer } from "../../../src/runtime/http-server";
import { createHttpAccess } from "../../../src/runtime/http-access";
import app from "../../../src/routes/index";

const FIXTURE = "packages/test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz";
registerDriverProfileLapNotifier(() => {});

/** Real circuit frames re-labelled with the static identity AC Evo 0.10 reports in Free Roam. */
function asFreeRoam(frame: Triplet): Triplet {
  const staticData = Buffer.from(frame.staticData);
  for (const [field, value] of [[STATIC_EVO.track, "Eifel"], [STATIC_EVO.track_configuration, "Freeroam"]] as const) {
    staticData.fill(0, field.offset, field.offset + field.size);
    staticData.write(value, field.offset, "latin1");
  }
  return { ...frame, staticData };
}

async function replay(frames: readonly Triplet[]): Promise<void> {
  const memoryReader = new ReplayedKunosMemoryReader(frames);
  const source = new AcEvoSharedMemoryReader({ ports: backendGameHostPorts, memoryReader, enableMetrics: false });
  try {
    source.start();
    await memoryReader.exhausted;
  } finally {
    await source.stop();
  }
  await drainSessionRecorderWrites();
}

async function evoSessionsAfter(id: number) {
  return db.select().from(sessions).where(and(eq(sessions.gameId, "ac-evo"), gt(sessions.id, id))).all();
}

test("AC Evo Free Roam publishes live telemetry without creating or recording a session", async () => {
  initServerGameAdapters();
  const live = readKunosFrames("ac-evo", FIXTURE).filter(frame => frame.graphics.readInt32LE(GRAPHICS_EVO.status.offset) === ACEVO_STATUS.AC_LIVE);
  const circuit = live.slice(0, 40);
  const freeRoam = live.slice(40, 80).map(asFreeRoam);
  const expectedRpm = freeRoam.at(-1)!.physics.readInt32LE(PHYSICS.rpms.offset);
  const baseline = Math.max(0, ...(await db.select({ id: sessions.id }).from(sessions).all()).map(row => row.id));

  const server = startHttpServer({ app, port: 0, staticDir: null, devPublicDir: null, access: await createHttpAccess({ NODE_ENV: "production" }) });
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
  const opened = Promise.withResolvers<void>();
  const displayed = Promise.withResolvers<void>();
  let schema: LiveTelemetrySchemaMessageV1 | undefined;
  socket.onopen = () => opened.resolve();
  socket.onerror = () => opened.reject(new Error("Free Roam WebSocket connection failed"));
  socket.onmessage = ({ data }) => {
    const message: unknown = JSON.parse(String(data));
    if (isLiveTelemetrySchemaMessageV1(message)) schema = message;
    if (schema?.simulator === "ac-evo" && isLiveTelemetryFrameMessageV1(message, schema)) {
      const rpm = message.values[schema.definitions.findIndex(definition => definition.semanticId === "engine.current-engine-rpm")];
      if (rpm === expectedRpm && message.sessionId === null) displayed.resolve();
    }
  };

  try {
    await opened.promise;

    // Free Roam alone: dashboard receives frames, nothing is persisted.
    await replay(freeRoam);
    await displayed.promise;
    expect(await evoSessionsAfter(baseline)).toHaveLength(0);

    // Circuit → Free Roam → circuit: the circuit session ends on entering Free Roam,
    // Free Roam adds no session, and returning to a circuit records a fresh one.
    await replay(circuit);
    const first = await evoSessionsAfter(baseline);
    expect(first).toHaveLength(1);
    await replay(freeRoam);
    expect(await evoSessionsAfter(baseline)).toHaveLength(1);
    await replay(circuit);
    const after = await evoSessionsAfter(baseline);
    expect(after).toHaveLength(2);
    expect(after.every(session => session.trackId === first[0]!.trackId)).toBe(true);
  } finally {
    await backendGameHostPorts.ingest.finalizeActiveSession("ac-evo");
    for (const session of await evoSessionsAfter(baseline)) await deleteSession(session.id);
    socket.close();
    server.stop(true);
  }
}, 60_000);
