import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { ACC_PACKED_MAGIC, ACEVO_PACKED_MAGIC, packTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { iterateSessionCaptureRecords, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { compressNativeOnlineRecording, encodeNativeOnlineRecording } from "@raceiq/backend-core/session-capture/online-recording-codec";
import { MAX_ONLINE_UPLOAD_BYTES } from "@raceiq/online/server/payload";

const nativeFrame = (value: number, magic = ACEVO_PACKED_MAGIC) => packTriplet(magic, 1, 2, Buffer.alloc(16, value), Buffer.alloc(16, value), Buffer.alloc(16, value));
async function* records(...frames: { frame: Buffer; frameTimeMs?: number }[]): AsyncGenerator<SessionCaptureRecord> {
  for (const item of frames) yield { kind: "frame", ...item, offset: 0, endOffset: 0 };
}

describe("AC EVO recording sent to the leaderboard", () => {
  test("native frames and their source clocks survive encoding and compression", async () => {
    const frames = [{ frame: nativeFrame(1), frameTimeMs: 20_000 }, { frame: nativeFrame(2), frameTimeMs: 20_017 }];
    const sent = await compressNativeOnlineRecording(await encodeNativeOnlineRecording(records(...frames)));
    const kept = [...iterateSessionCaptureRecords(gunzipSync(sent), 0, { strict: true })].filter((record) => record.kind === "frame");
    expect(kept.map(({ frame, frameTimeMs }) => ({ frame: Buffer.from(frame), frameTimeMs }))).toEqual(frames.map((item) => ({ ...item, frame: Buffer.from(item.frame) })));
  });

  test("frames of another game, cut frames and frames with extra bytes are refused", async () => {
    for (const frame of [nativeFrame(1, ACC_PACKED_MAGIC), nativeFrame(1).subarray(0, -1), Buffer.concat([nativeFrame(1), Buffer.alloc(1)]), Buffer.alloc(64)]) {
      await expect(encodeNativeOnlineRecording(records({ frame }))).rejects.toMatchObject({ code: "unsupported_recording_format" });
    }
  });

  test("a recording without frames, or with a clock anchor after its first frame or a second one, is refused", async () => {
    const anchor: SessionCaptureRecord = { kind: "clock-anchor", offset: 0, endOffset: 0, frameTimeMs: 20_000, utcTimeMs: 20_000 };
    const frame: SessionCaptureRecord = { kind: "frame", offset: 0, endOffset: 0, frame: nativeFrame(1), frameTimeMs: 20_000 };
    const encode = (...items: SessionCaptureRecord[]) => encodeNativeOnlineRecording((async function* () { yield* items; })());
    const kept = [...iterateSessionCaptureRecords(await encode(anchor, frame), 0, { strict: true })];
    expect(kept.map(({ kind }) => kind)).toEqual(["clock-anchor", "frame"]);
    for (const items of [[], [anchor], [frame, anchor], [anchor, anchor, frame]]) {
      await expect(encode(...items)).rejects.toMatchObject({ code: "unsupported_recording_format" });
    }
  });

  test("compression stops at the size the leaderboard accepts", async () => {
    await expect(compressNativeOnlineRecording(randomBytes(MAX_ONLINE_UPLOAD_BYTES + 1))).rejects.toMatchObject({ code: "recording_too_large" });
  }, 30_000);
});
