import { afterEach, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { importPortableCapture } from "@raceiq/backend-core/session-capture/portable-identity";
import { isSessionSourceMutationActive, SessionSourceMutationActiveError } from "@raceiq/backend-core/session-capture/source-mutation-activity";
import { encodeFrameLength, encodeMetaFrame, encodeSparseCaptureFormatFrame, iterateSessionCaptureRecords,
  type PortableCaptureIdentity, type PortableLapIdentity } from "@raceiq/capture-formats/session/framing";
import { updateNativeRecordDigest } from "@raceiq/capture-splitting";
import { client } from "@raceiq/db";
import { resolveRecordingGameDirectory } from "@raceiq/runtime-config/recording-directory";
import { initServerGameAdapters } from "../../../src/games/init";

const context = { gameId: "f1-2025" as const, carId: "1", trackId: "2" };
const importedSessionIds = new Set<number>();

beforeAll(() => initServerGameAdapters());
afterEach(async () => {
  for (const id of importedSessionIds) await deleteSession(id);
  importedSessionIds.clear();
});

function capture(lapCount: number): { bytes: Buffer; identity: PortableCaptureIdentity } {
  const parts = [encodeMetaFrame(), encodeSparseCaptureFormatFrame()];
  const offsets: number[] = [];
  let offset = parts.reduce((sum, part) => sum + part.length, 0);
  for (let index = 0; index < lapCount; index++) {
    const frame = Buffer.alloc(29);
    frame.writeUInt16LE(2025, 0);
    frame[6] = 255;
    const prefix = encodeFrameLength(frame.length, 1_800_000_000_000 + index);
    offsets.push(offset);
    parts.push(prefix, frame);
    offset += prefix.length + frame.length;
  }
  const bytes = Buffer.concat(parts);
  const hash = createHash("sha256");
  let sourceRecordCount = 0;
  for (const record of iterateSessionCaptureRecords(bytes, undefined, { strict: true })) {
    updateNativeRecordDigest(hash, record);
    sourceRecordCount++;
  }
  const laps = offsets.map((rawByteOffset, index): PortableLapIdentity => ({
    lapGuid: randomUUID(), lapGuidStatus: "resolved", lapNumber: index + 1, lapTime: 60, isValid: true, invalidReason: null, classification: null,
    rawByteOffset, rawFrameCount: 1, sectorTimes: null, totalTimeMs: null, sectorTimesMs: null, recordedAt: null, createdAt: "2026-10-20 00:00:00",
    driverAttribution: "Unknown", driverAttributionStints: null,
    sourceClockDomain: "native-session", sourceLapStartMs: index * 60_000, sourceLapEndMs: (index + 1) * 60_000,
  }));
  const sourceRevision = randomUUID();
  return { bytes, identity: {
    schemaVersion: 1, originalActivityId: randomUUID(), sourceRevision, ownerUserId: "portable-source-owner",
    sourceAuthorUserId: null, sourceAuthorDisplayName: null, ownership: "mine",
    representation: { coordinates: "capture-byte-v1", contentHash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, kind: "original" },
    originalSource: { coordinates: "native-record-v1", sourceRevision, originalLapGuids: laps.map((lap) => lap.lapGuid!), sourceRecordCount,
      nativeRecordHash: `sha256:${hash.digest("hex")}` },
    session: { createdAt: "2026-10-20 00:00:00", sessionType: "race", driverAttribution: "Unknown", driverAttributionStints: null }, laps,
  } };
}

async function importCapture(bytes: Buffer, identity: PortableCaptureIdentity) {
  const imported = await importPortableCapture(bytes, structuredClone(identity), context);
  for (const id of imported.sessionIds) importedSessionIds.add(id);
  return imported;
}

async function stored({ originalActivityId }: PortableCaptureIdentity) {
  const args = [originalActivityId];
  const [sessions, laps, sources, sourceLaps] = await Promise.all([
    client.execute({ sql: "SELECT * FROM sessions WHERE original_activity_id=?", args }),
    client.execute({ sql: "SELECT l.* FROM laps l JOIN sessions s ON s.id=l.session_id WHERE s.original_activity_id=? ORDER BY l.id", args }),
    client.execute({ sql: "SELECT * FROM original_activity_sources WHERE original_activity_id=?", args }),
    client.execute({ sql: "SELECT * FROM original_activity_source_laps WHERE original_activity_id=? ORDER BY lap_guid", args }),
  ]);
  return { sessions: sessions.rows, laps: laps.rows, sources: sources.rows, sourceLaps: sourceLaps.rows };
}

const recordingFiles = async () => (await readdir(resolveRecordingGameDirectory(context.gameId)).catch((): string[] => [])).sort();

test("a new import that fails after its rows were written leaves no rows and no file", async () => {
  const { bytes, identity } = capture(2);
  identity.laps[1]!.sourceLapStartMs = 30_000;
  const files = await recordingFiles();

  await expect(importCapture(bytes, identity)).rejects.toThrow("Portable representation does not match its original source");
  expect(await stored(identity)).toEqual({ sessions: [], laps: [], sources: [], sourceLaps: [] });
  expect(await recordingFiles()).toEqual(files);
});

test("importing over a local original keeps its laps, and a failure partway keeps its source", async () => {
  const { bytes, identity } = capture(2);
  identity.session.frameClock = "capture_utc";
  const first = await importCapture(bytes, identity);
  first.releaseSourceMutations();
  const sessionId = first.sessionIds[0]!;
  const before = await stored(identity);
  const files = await recordingFiles();
  expect(first.packetCount).toBe(2);
  expect(before.laps.map((lap) => [lap.lap_guid, lap.driver_attribution])).toEqual(identity.laps.map((lap) => [lap.lapGuid, "Unknown"]));

  const conflicting = structuredClone(identity);
  conflicting.session.frameClock = "unknown";
  conflicting.session.clockAnchor = { frameTimeMs: 1_000, utcTimeMs: 2_000 };
  await expect(importCapture(bytes, conflicting)).rejects.toThrow("Portable clock mapping conflicts with retained original source");
  expect(await stored(identity)).toEqual(before);
  expect(await recordingFiles()).toEqual(files);
  expect(isSessionSourceMutationActive(sessionId)).toBe(false);

  const again = await importCapture(bytes, identity);
  again.releaseSourceMutations();
  expect(again).toMatchObject({ packetCount: 0, sessionIds: [sessionId], laps: first.laps });
  const after = await stored(identity);
  expect(after.sessions).toHaveLength(1);
  expect(after.laps.map((lap) => lap.id)).toEqual(before.laps.map((lap) => lap.id));
  expect(after.sessions[0]!.raw_file).not.toBe(before.sessions[0]!.raw_file);
  expect((await stat(String(after.sessions[0]!.raw_file))).size).toBe(bytes.length);
});

test("a second import is refused until the first is released, and a repeated release does not free the next one", async () => {
  const { bytes, identity } = capture(1);
  const first = await importCapture(bytes, identity);
  const sessionId = first.sessionIds[0]!;
  const before = await stored(identity);
  const files = await recordingFiles();

  await expect(importCapture(bytes, identity)).rejects.toBeInstanceOf(SessionSourceMutationActiveError);
  expect(await stored(identity)).toEqual(before);
  expect(await recordingFiles()).toEqual(files);
  expect(isSessionSourceMutationActive(sessionId)).toBe(true);

  first.releaseSourceMutations();
  const second = await importCapture(bytes, identity);
  first.releaseSourceMutations();
  expect(isSessionSourceMutationActive(sessionId)).toBe(true);
  second.releaseSourceMutations();
  expect(isSessionSourceMutationActive(sessionId)).toBe(false);
});

test("an original without laps is imported once and reused", async () => {
  const { bytes, identity } = capture(0);
  const first = await importCapture(bytes, identity);
  first.releaseSourceMutations();
  const again = await importCapture(bytes, identity);
  again.releaseSourceMutations();
  expect(first).toMatchObject({ packetCount: 0, laps: [] });
  expect(again).toMatchObject({ packetCount: 0, laps: [], sessionIds: first.sessionIds });
  expect((await stored(identity)).sessions).toHaveLength(1);
});
