import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions, dashboardSummaryState } from "@raceiq/db/schema";
import { deleteSession, insertSession, updateSession, updateSessionRawFile } from "@raceiq/backend-core/db/session-queries";
import { getSessionResult } from "@raceiq/db/session-result-queries";
import { reconcileSessionResult } from "@raceiq/backend-core/race-results/reconcile";
import { encodeFrameLength, encodeMetaFrame, encodeSparseCaptureFormatFrame } from "@raceiq/capture-formats/session/framing";
import { F1_HEADER_SIZE, F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { initServerGameAdapters } from "../../src/games/init";


initServerGameAdapters();

function nativeFrame(packetId: number, body: Buffer, sessionUid = 1n): Buffer {
  const frame = Buffer.alloc(F1_HEADER_SIZE + body.length);
  frame.writeUInt16LE(2025, 0);
  frame.writeUInt8(25, 2);
  frame.writeUInt8(1, 3);
  frame.writeUInt8(1, 5);
  frame.writeUInt8(packetId, 6);
  frame.writeBigUInt64LE(sessionUid, 7);
  frame.writeUInt8(255, 28);
  body.copy(frame, F1_HEADER_SIZE);
  return frame;
}

test("race reconciliation ignores qualifying packets appended after final classification", async () => {
  const directory = await mkdtemp(join(tmpdir(), "f1-result-tail-"));
  const sessionId = await insertSession("0", "0", "f1-2025", "race");
  try {
    const path = join(directory, "session.bin");
    const sessionFrame = (code: number, uid: bigint) => {
      const body = Buffer.alloc(125);
      body.writeUInt8(code, 6);
      return nativeFrame(F1_PACKET_IDS.SESSION, body, uid);
    };
    const final = Buffer.alloc(47);
    final[0] = 1; // Classified cars
    final[1] = 22; // Position
    final[3] = 17; // Grid
    final[6] = 3; // Finished
    const frames = [
      sessionFrame(15, 1n),
      nativeFrame(F1_PACKET_IDS.MOTION, Buffer.alloc(60)),
      nativeFrame(F1_PACKET_IDS.LAP_DATA, Buffer.alloc(57)),
      nativeFrame(F1_PACKET_IDS.CAR_TELEMETRY, Buffer.alloc(60)),
      nativeFrame(F1_PACKET_IDS.FINAL_CLASSIFICATION, final),
      sessionFrame(8, 2n),
      nativeFrame(F1_PACKET_IDS.MOTION, Buffer.alloc(60), 2n),
      nativeFrame(F1_PACKET_IDS.LAP_DATA, Buffer.alloc(57), 2n),
      nativeFrame(F1_PACKET_IDS.CAR_TELEMETRY, Buffer.alloc(60), 2n),
    ];
    await Bun.write(path, Buffer.concat([encodeMetaFrame(), encodeSparseCaptureFormatFrame(), ...frames.flatMap((frame) => [encodeFrameLength(frame.length), frame])]));
    await updateSessionRawFile(sessionId, path, "test");

    await reconcileSessionResult(sessionId, "f1-2025");
    expect(await getSessionResult(sessionId, "f1-2025")).toMatchObject({
      sessionType: "race", finishingPosition: 22, gridPosition: 17, outcomeStatus: "confirmed",
      evidence: { conflicts: [] },
    });
  } finally {
    await deleteSession(sessionId);
    await rm(directory, { recursive: true, force: true });
  }
});

async function capture(path: string, sessionCodes: number[]): Promise<void> {
  const frames = [
    nativeFrame(F1_PACKET_IDS.MOTION, Buffer.alloc(60)),
    nativeFrame(F1_PACKET_IDS.LAP_DATA, Buffer.alloc(57)),
    nativeFrame(F1_PACKET_IDS.CAR_TELEMETRY, Buffer.alloc(60)),
    ...sessionCodes.map((code) => {
      const session = Buffer.alloc(125);
      session.writeUInt8(code, 6);
      return nativeFrame(F1_PACKET_IDS.SESSION, session);
    }),
  ];
  await Bun.write(path, Buffer.concat([encodeMetaFrame(), encodeSparseCaptureFormatFrame(), ...frames.flatMap((frame) => [encodeFrameLength(frame.length), frame])]));
}

for (const savedType of ["unknown", "qualifying-1"]) {
  test(`reprocessing repairs ${savedType} from native Race evidence without replacing laps`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "f1-type-repair-"));
    const sessionId = await insertSession("0", "0", "f1-2025", savedType);
    try {
      const path = join(directory, "session.bin");
      await capture(path, [15]);
      await updateSessionRawFile(sessionId, path, "test");
      await db.insert(laps).values({ sessionId, lapNumber: 2, lapTime: 81.5, isValid: true, classification: "pace", notes: "Keep my note", isFavorite: true });
      const before = await db.select().from(laps).where(eq(laps.sessionId, sessionId)).all();
      expect((await reconcileSessionResult(sessionId, "f1-2025")).status).not.toBe("error");
      expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.sessionType).toBe("race");
      expect((await getSessionResult(sessionId, "f1-2025"))?.sessionType).toBe("race");
      expect(await db.select().from(laps).where(eq(laps.sessionId, sessionId)).all()).toEqual(before);
      expect((await reconcileSessionResult(sessionId, "f1-2025")).status).toBe("unchanged");
      // Even an otherwise unchanged result must repair stale row metadata and invalidate its projection.
      await updateSession(sessionId, { sessionType: savedType });
      await db.update(dashboardSummaryState).set({ metadataDirty: 0 }).where(eq(dashboardSummaryState.sessionId, sessionId));
      expect((await reconcileSessionResult(sessionId, "f1-2025")).status).toBe("unchanged");
      expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.sessionType).toBe("race");
      expect((await db.select().from(dashboardSummaryState).where(eq(dashboardSummaryState.sessionId, sessionId)).get())?.metadataDirty).toBe(1);
      expect(await db.select().from(laps).where(eq(laps.sessionId, sessionId)).all()).toEqual(before);
    } finally {
      await deleteSession(sessionId);
      await rm(directory, { recursive: true, force: true });
    }
  });
}

for (const codes of [[15, 5], [19]]) {
  test(`reprocessing preserves saved type for ${codes.length > 1 ? "mixed" : "unrecognized"} native session evidence`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "f1-type-preserve-"));
    const sessionId = await insertSession("0", "0", "f1-2025", "practice-1");
    try {
      const path = join(directory, "session.bin");
      await capture(path, codes);
      await updateSessionRawFile(sessionId, path, "test");
      await reconcileSessionResult(sessionId, "f1-2025");
      expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.sessionType).toBe("practice-1");
      if (codes.length > 1) {
        expect((await getSessionResult(sessionId, "f1-2025"))?.evidence.conflicts.some((conflict) => conflict.startsWith("session-type:"))).toBe(true);
      }
    } finally {
      await deleteSession(sessionId);
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test("reprocessing preserves saved session type when raw capture is unavailable", async () => {
  const sessionId = await insertSession("0", "0", "f1-2025", "qualifying-1");
  try {
    await reconcileSessionResult(sessionId, "f1-2025");
    expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.sessionType).toBe("qualifying-1");
    expect((await getSessionResult(sessionId, "f1-2025"))?.sessionType).toBe("qualifying");
  } finally {
    await deleteSession(sessionId);
  }
});
