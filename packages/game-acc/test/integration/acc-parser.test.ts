import { registerGame } from "@raceiq/shared/games/registry";
import { accServerAdapter } from "../../src/index";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { describe, test, expect, afterAll } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { parseRawLapFramesFromBuffer } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline"
import { getAccTrackName } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc"
import { getAccCarName } from "@raceiq/game-acc-metadata/racing/cars/acc"
import { ACC_PACKED_MAGIC, packTriplet, unpackTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { makePhysicsBuf, makeGraphicsBuf, makeStaticBuf } from "../support/acc-buffers";

registerGame(accServerAdapter);
registerServerGame(accServerAdapter);

afterAll(() => stopMaintenanceTasks());

function frameAccTriplet(overrides: {
  currentLapMs: number;
  lastLapMs: number;
  completedLaps?: number;
}): Buffer {
  const triplet = packTriplet(
    ACC_PACKED_MAGIC,
    0,
    0,
    makePhysicsBuf({}),
    makeGraphicsBuf({
      iCurrentTime: overrides.currentLapMs,
      iLastTime: overrides.lastLapMs,
      completedLaps: overrides.completedLaps ?? 3,
    }),
    makeStaticBuf(),
  );
  const frame = Buffer.alloc(4 + triplet.length);
  frame.writeUInt32LE(triplet.length, 0);
  triplet.copy(frame, 4);
  return frame;
}

describe("parseRawLapFrames — delayed ACC finish", () => {
  test("does not append stale LastLap from boundary frame", () => {
    const raw = Buffer.concat([
      frameAccTriplet({ currentLapMs: 89522, lastLapMs: 97200 }),
      frameAccTriplet({ currentLapMs: 2, lastLapMs: 97200 }),
    ]);

    const packets = parseRawLapFramesFromBuffer(raw, 0, 1, "acc");

    expect(packets).toHaveLength(1);
    expect(packets[0]!.CurrentLap).toBeCloseTo(89.522);
  });

  test("appends fresh LastLap from boundary frame even when faster", () => {
    const raw = Buffer.concat([
      frameAccTriplet({ currentLapMs: 89522, lastLapMs: 97200 }),
      frameAccTriplet({ currentLapMs: 2, lastLapMs: 89540 }),
    ]);

    const packets = parseRawLapFramesFromBuffer(raw, 0, 1, "acc");

    expect(packets).toHaveLength(2);
    expect(packets[1]!.CurrentLap).toBeCloseTo(89.54);
  });

  test("appends tied LastLap when boundary advances the lap number", () => {
    const raw = Buffer.concat([
      frameAccTriplet({ currentLapMs: 89522, lastLapMs: 89540, completedLaps: 3 }),
      frameAccTriplet({ currentLapMs: 2, lastLapMs: 89540, completedLaps: 4 }),
    ]);

    const packets = parseRawLapFramesFromBuffer(raw, 0, 1, "acc");

    expect(packets).toHaveLength(2);
    expect(packets[1]!.CurrentLap).toBeCloseTo(89.54);
  });
});

const ACC_SESSION_BIN = "packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz";

describe("parseRawLapFrames — ACC track coordinates", () => {
  test("keeps native X/Z and converts physics heading to world yaw", async () => {
    const raw = Buffer.from(gunzipSync(readFileSync(ACC_SESSION_BIN)));
    const startOffset = 8 + raw.readUInt32LE(4); // skip meta frame

    const serverGame = getServerGame("acc");
    const rawPackets: ReturnType<typeof serverGame.tryParse>[] = [];
    let off = startOffset;
    const N = 20;
    while (rawPackets.length < N && off + 4 <= raw.length) {
      const frameLen = raw.readUInt32LE(off);
      off += 4;
      if (off + frameLen > raw.length) break;
      const pkt = serverGame.tryParse(raw.subarray(off, off + frameLen), null);
      off += frameLen;
      if (pkt) rawPackets.push(pkt);
    }
    expect(rawPackets.length).toBe(N);

    const normalized = parseRawLapFramesFromBuffer(raw, startOffset, N, "acc", ACC_SESSION_BIN);
    expect(normalized.length).toBe(N);

    for (let i = 0; i < N; i++) {
      const r = rawPackets[i]!;
      const n = normalized[i];
      expect(n.PositionX).toBeCloseTo(r.PositionX, 4);
      expect(n.VelocityX).toBeCloseTo(r.VelocityX, 4);
      expect(n.AccelerationX).toBeCloseTo(r.AccelerationX, 4);
      expect(n.Yaw).toBeCloseTo(-r.Yaw, 4);
      expect(n.PositionY).toBeCloseTo(r.PositionY, 4);
      expect(n.PositionZ).toBeCloseTo(r.PositionZ, 4);
    }
  }, { timeout: 30000 });

  test("ACC recording resolves track/car from the embedded static struct, not a stale packed header", async () => {
    const raw = Buffer.from(gunzipSync(readFileSync(ACC_SESSION_BIN)));
    const startOffset = 8 + raw.readUInt32LE(4);

    const serverGame = getServerGame("acc");
    const off = startOffset;
    const frameLen = raw.readUInt32LE(off);
    const frame = raw.subarray(off + 4, off + 4 + frameLen);
    const packet = serverGame.tryParse(frame, null);

    expect(packet).not.toBeNull();
    // This fixture predates static-data resolution and has carOrdinal=0/
    // trackOrdinal=0 baked into its packed header on every frame (the old
    // "unresolved" sentinel collides with Monza/car#0's real ids — see
    // triplet-pipeline.ts). Its embedded static struct is genuinely
    // "brands_hatch"/"mclaren_720s_gt3_evo" though, so tryParse must
    // re-derive from the static struct rather than trust the header,
    // otherwise every re-import of an old recording mislabels the session.
    expect(getAccTrackName(Number(packet!.trackId))).toBe("Brands Hatch - GP");
    expect(getAccCarName(Number(packet!.carId))).toBe("McLaren 720S GT3 Evo 2023");

    const rawHeader = unpackTriplet(frame);
    expect(rawHeader?.trackOrdinal).toBe(0);
    expect(rawHeader?.carOrdinal).toBe(0);
  });
test("ACC remains without a parser checkpoint codec", () => {
  expect("captureParserCheckpoint" in accServerAdapter).toBe(false);
  expect("restoreParserCheckpoint" in accServerAdapter).toBe(false);
});
});
