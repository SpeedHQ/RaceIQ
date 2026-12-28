import { readFileSync } from "node:fs";
import { describe, expect, it } from "bun:test";
import { gt7TrackName, identifyGT7Track } from "@raceiq/game-gt7-metadata/tracks";
import { gt7Adapter } from "@raceiq/game-gt7-metadata/index";
import { decryptGT7Datagram, gt7Parser } from "../../src/parser";
import signatures from "@raceiq/game-gt7-metadata/track-signatures.json";

const packetFixture = readFileSync(new URL("../fixtures/gt7-format-c-packet.udp", import.meta.url));

function makePacket(update: (raw: Buffer) => void, fixture: Buffer = packetFixture): Buffer {
  const encrypted = Buffer.from(fixture);
  const raw = decryptGT7Datagram(encrypted);
  if (!raw) throw new Error("Invalid GT7 test fixture");
  const stream = Buffer.alloc(encrypted.length);
  for (let index = 0; index < encrypted.length; index++) stream[index] = encrypted[index]! ^ raw[index]!;
  update(raw);
  if (!raw.subarray(0x40, 0x44).equals(decryptGT7Datagram(fixture)!.subarray(0x40, 0x44))) {
    throw new Error("Test packet update must preserve the cleartext nonce source");
  }
  const output = Buffer.alloc(raw.length);
  for (let index = 0; index < raw.length; index++) output[index] = raw[index]! ^ stream[index]!;
  return output;
}

function advancePose(packet: Buffer, meters: number): Buffer {
  return makePacket(raw => raw.writeFloatLE(raw.readFloatLE(0x04) + meters, 0x04), packet);
}

describe("GT7 packet foundation", () => {
  it("decrypts and normalizes a supported format C packet", () => {
    const state = gt7Parser.createParserState();
    const packet = gt7Parser.tryParse(packetFixture, state, 1_000);

    expect(decryptGT7Datagram(packetFixture)?.readUInt32LE(0)).toBe(0x47375330);
    expect(packet).toMatchObject({
      gameId: "gt7",
      carId: "2184",
      trackId: "unknown",
      IsRaceOn: 1,
      LapNumber: 1,
      CurrentLap: 12.345,
      LastLap: 87,
      BestLap: 90,
      Fuel: 42,
      FuelCapacity: 100,
      Speed: 15.5,
      PositionX: -10.5,
      PositionY: 1.25,
      PositionZ: 20.75,
      Gear: 2,
      gt7: { sessionType: "time-trial", suggestedGear: 1 },
    });
  });

  it("preserves the scheduled race lap count and omits unscheduled lengths", () => {
    const race = makePacket(raw => { raw.writeInt16LE(5, 0x76); raw.writeInt16LE(2, 0x74); raw.writeInt16LE(16, 0x86); });
    expect(gt7Parser.tryParse(race, gt7Parser.createParserState(), 1_000)?.gt7)
      .toMatchObject({ sessionType: "race", totalLaps: 5, fieldSize: 16 });
    expect(gt7Parser.tryParse(packetFixture, gt7Parser.createParserState(), 1_000)?.gt7?.totalLaps).toBeUndefined();
  });

  it("preserves format C category and resumes parser state from a checkpoint", () => {
    const state = gt7Parser.createParserState();
    const packet = makePacket((raw) => raw.write("GR3\0", 0x16c, "ascii"));
    expect(gt7Parser.tryParse(packet, state, 1_000)?.gt7?.carCategory).toBe("GR3");
    const checkpoint = gt7Parser.captureParserCheckpoint(state)!;
    const restored = gt7Parser.restoreParserCheckpoint(null, checkpoint)!;
    expect(gt7Parser.tryParse(packet, restored, 2_000)).toEqual(gt7Parser.tryParse(packet, state, 2_000));
    expect(restored).toEqual(state);
    expect(gt7Parser.restoreParserCheckpoint(null, checkpoint.subarray(0, 6))).toBeNull();
    expect(gt7Parser.tryParse(Buffer.concat([packet, Buffer.alloc(1)]), state)).toBeNull();
  });

  it("rejects malformed session and identity state when saving a checkpoint", () => {
    const state = gt7Parser.createParserState();
    expect(gt7Parser.captureParserCheckpoint({ ...state, trackId: 10 } as unknown as typeof state)).toBeNull();
    expect(gt7Parser.captureParserCheckpoint({ ...state, sessionType: "invalid" } as unknown as typeof state)).toBeNull();
  });

  it("decodes the aid flags and avoids sampling the first frame of a new lap", () => {
    const state = gt7Parser.createParserState();
    const first = makePacket(raw => {
      raw.writeUInt16LE(1 | (1 << 11) | (1 << 10) | (1 << 6) | (1 << 5), 0x8e);
      raw.writeInt32LE(100, 0x15c);
    });
    expect(gt7Parser.tryParse(first, state, 1_000)).toMatchObject({ HandBrake: 255, gt7: { driverAids: 15 } });
    gt7Parser.tryParse(first, state, 1_500);
    expect(state.lapDistanceM).toBeGreaterThan(0);
    const next = makePacket(raw => raw.writeUInt16LE(2, 0x74));
    gt7Parser.tryParse(next, state, 1_750);
    expect(state.lapDistanceM).toBe(0);
    expect(state.lapPositions).toHaveLength(1);
  });

  it("marks the native Format C timer starting within the same lap, including after checkpoint restore", () => {
    const state = gt7Parser.createParserState();
    const untimed = makePacket(raw => raw.writeInt32LE(0, 0x15c));
    const timed = makePacket(raw => raw.writeInt32LE(17, 0x15c));
    expect(gt7Parser.tryParse(untimed, state, 1_000)?.gt7?.nativeLapStarted).toBeUndefined();
    const restored = gt7Parser.restoreParserCheckpoint(null, gt7Parser.captureParserCheckpoint(state)!)!;
    const start = gt7Parser.tryParse(timed, state, 1_017);
    expect(start).toMatchObject({ LapNumber: 1, CurrentLap: 0.017, gt7: { nativeLapStarted: true } });
    expect(gt7Parser.tryParse(timed, restored, 1_017)).toEqual(start);
    expect(gt7Parser.tryParse(timed, state, 1_034)?.gt7?.nativeLapStarted).toBeUndefined();
  });

  it("ignores moving replay and menu frames, then starts fresh at the driving seat", () => {
    const replay = makePacket(raw => {
      raw.writeUInt16LE(0x38, 0x8e);
      raw.writeUInt16LE(4, 0x74);
      raw.writeInt32LE(52_828, 0x7c);
      raw.writeInt32LE(1_230, 0x15c);
      raw.writeFloatLE(50, 0x4c);
      raw.writeUInt8(222, 0x91);
    });
    const state = gt7Parser.createParserState();
    expect(gt7Parser.tryParse(replay, state, 1_000)).toBeNull();
    expect(state).toEqual(gt7Parser.createParserState());
    const drive = makePacket(raw => { raw.writeUInt16LE(0x19, 0x8e); raw.writeInt32LE(0, 0x15c); });
    expect(gt7Parser.tryParse(drive, state, 1_017)?.gt7?.sessionRestarted).toBeUndefined();
    gt7Parser.tryParse(advancePose(drive, 1), state, 1_034);
    gt7Parser.tryParse(advancePose(drive, 2), state, 1_051);
    expect(state.distanceM).toBeGreaterThan(0);
    for (let n = 0; n < 60; n++) expect(gt7Parser.tryParse(replay, state, 2_000 + n * 17)).toBeNull();
    expect(state.lapNumber).toBeNull();
    expect(state.distanceM).toBe(0);
    expect(state.lapPositions).toHaveLength(0);
    const restored = gt7Parser.restoreParserCheckpoint(null, gt7Parser.captureParserCheckpoint(state)!)!;
    expect(gt7Parser.tryParse(drive, restored, 4_000)).toMatchObject({ IsRaceOn: 1, DistanceTraveled: 0, CurrentLap: 0, gt7: { provisionalDrivingSeat: true } });
    for (const target of [restored, state]) {
      if (target === state) gt7Parser.tryParse(drive, target, 4_000);
      expect(gt7Parser.tryParse(advancePose(drive, 1), target, 4_017)?.gt7?.provisionalDrivingSeat).toBe(true);
      expect(gt7Parser.tryParse(advancePose(drive, 2), target, 4_034)?.gt7?.sessionRestarted).toBe(true);
    }
    const timed = makePacket(raw => { raw.writeUInt16LE(0x19, 0x8e); raw.writeInt32LE(17, 0x15c); });
    expect(gt7Parser.tryParse(timed, state, 4_051)?.gt7).toMatchObject({ nativeLapStarted: true });
  });

  it("does not confirm a frozen driving snapshot briefly resurfacing during replay exit", () => {
    const state = gt7Parser.createParserState();
    const frame = (flags: number, timer: number, x: number, lap = 5) => makePacket(raw => {
      raw.writeUInt16LE(flags, 0x8e);
      raw.writeInt16LE(lap, 0x74);
      raw.writeInt32LE(timer, 0x15c);
      raw.writeFloatLE(54.05, 0x4c);
      raw.writeFloatLE(x, 0x04);
    });
    for (let i = 0; i < 3; i++) gt7Parser.tryParse(frame(25, 1479 + i * 17, -67.542 + i), state, 1_000 + 17 * i);
    // The native pause flag briefly disappears but speed and pose are frozen.
    const paused = frame(27, 1496, -67.542);
    expect(gt7Parser.tryParse(paused, state, 1_051)?.gt7?.paused).toBe(true);
    const before = state.distanceM;
    const stale = frame(25, 1496, -67.542);
    expect(gt7Parser.tryParse(stale, state, 1_068)?.gt7?.paused).toBe(true);
    expect(gt7Parser.tryParse(stale, state, 32_000)?.gt7?.paused).toBe(true);
    expect(state.distanceM).toBe(before);
    expect(gt7Parser.tryParse(frame(24, 0, -138, 0), state, 32_017)).toBeNull();
    const restored = gt7Parser.restoreParserCheckpoint(null, gt7Parser.captureParserCheckpoint(state)!)!;
    for (let i = 0; i < 6; i++) {
      const packet = gt7Parser.tryParse(stale, restored, 100_000 + i * 80);
      expect(packet?.gt7?.provisionalDrivingSeat).toBe(true);
      expect(packet?.gt7?.sessionRestarted).toBeUndefined();
    }
    expect(gt7Parser.tryParse(frame(24, 0, -138, 0), restored, 101_000)).toBeNull();
    expect(gt7Parser.tryParse(frame(25, 17, -170, 1), restored, 102_000)?.gt7?.provisionalDrivingSeat).toBe(true);
    expect(gt7Parser.tryParse(frame(25, 34, -169, 1), restored, 102_017)?.gt7?.provisionalDrivingSeat).toBe(true);
    expect(gt7Parser.tryParse(frame(25, 51, -168, 1), restored, 102_034)?.gt7?.sessionRestarted).toBe(true);
  });

  it("does not confirm a two-frame driving-seat lead-in interrupted by loading", () => {
    const state = gt7Parser.createParserState();
    const drive = makePacket(raw => { raw.writeUInt16LE(0x09, 0x8e); raw.writeInt32LE(0, 0x15c); });
    const loading = makePacket(raw => raw.writeUInt16LE(0x0d, 0x8e));
    expect(gt7Parser.tryParse(drive, state, 1_000)?.gt7?.provisionalDrivingSeat).toBe(true);
    expect(gt7Parser.tryParse(advancePose(drive, 1), state, 1_017)?.gt7?.provisionalDrivingSeat).toBe(true);
    expect(gt7Parser.tryParse(loading, state, 1_034)).toBeNull();
    expect(gt7Parser.tryParse(drive, state, 1_100)?.gt7?.provisionalDrivingSeat).toBe(true);
    expect(gt7Parser.tryParse(advancePose(drive, 1), state, 1_117)?.gt7?.provisionalDrivingSeat).toBe(true);
    const confirmed = gt7Parser.tryParse(advancePose(drive, 2), state, 1_134);
    expect(confirmed?.gt7?.provisionalDrivingSeat).toBeUndefined();
    expect(confirmed?.gt7?.sessionRestarted).toBeUndefined();
  });

  it("keeps a confirmed scheduled race across transient loading with a continuous native lap clock", () => {
    const state = gt7Parser.createParserState();
    const frame = (flags: number, timer: number, x: number) => makePacket(raw => {
      raw.writeUInt16LE(flags, 0x8e);
      raw.writeInt16LE(4, 0x74);
      raw.writeInt16LE(8, 0x76);
      raw.writeInt32LE(timer, 0x15c);
      raw.writeFloatLE(x, 0x04);
    });
    for (let i = 0; i < 3; i++) gt7Parser.tryParse(frame(9, 147_500 + i * 17, -250 + i), state, 1_000 + i * 17);
    const distance = state.distanceM;
    expect(gt7Parser.tryParse(frame(5, 147_551, -282), state, 1_051)).toBeNull();
    const restored = gt7Parser.restoreParserCheckpoint(null, gt7Parser.captureParserCheckpoint(state)!)!;
    const resumed = gt7Parser.tryParse(frame(9, 147_568, -282), restored, 1_068);
    expect(resumed).toMatchObject({ LapNumber: 4, DistanceTraveled: distance, gt7: { transientLoadingRecovered: true } });
    expect(resumed?.gt7?.sessionRestarted).toBeUndefined();
    expect(gt7Parser.tryParse(frame(9, 147_585, -281), restored, 1_085)?.gt7?.transientLoadingRecovered).toBeUndefined();
    expect(gt7Parser.tryParse(frame(9, 148_000, -280), state, 1_500)?.gt7?.provisionalDrivingSeat).toBe(true);
    expect(gt7Parser.tryParse(frame(9, 148_017, -279), state, 1_517)?.gt7?.provisionalDrivingSeat).toBe(true);
    expect(gt7Parser.tryParse(frame(9, 148_034, -278), state, 1_534)?.gt7?.sessionRestarted).toBe(true);
  });

  it("never confirms the stationary pre-race grid before a loading interruption", () => {
    const state = gt7Parser.createParserState();
    const grid = makePacket(raw => { raw.writeUInt16LE(0, 0x74); raw.writeUInt16LE(5, 0x76); raw.writeUInt16LE(145, 0x8e); raw.writeInt32LE(0, 0x15c); raw.writeFloatLE(0, 0x4c); });
    const loading = makePacket(raw => { raw.writeUInt16LE(149, 0x8e); });
    for (let i = 0; i < 60; i++) expect(gt7Parser.tryParse(grid, state, 1_000 + i * 17)?.gt7?.provisionalDrivingSeat).toBe(true);
    expect(gt7Parser.tryParse(loading, state, 2_020)).toBeNull();
    const drive = makePacket(raw => { raw.writeUInt16LE(1, 0x74); raw.writeUInt16LE(5, 0x76); raw.writeUInt16LE(153, 0x8e); raw.writeFloatLE(15, 0x4c); });
    expect(gt7Parser.tryParse(drive, state, 2_100)?.gt7?.provisionalDrivingSeat).toBe(true);
    expect(gt7Parser.tryParse(advancePose(drive, 1), state, 2_117)?.gt7?.provisionalDrivingSeat).toBe(true);
    expect(gt7Parser.tryParse(advancePose(drive, 2), state, 2_134)?.gt7?.provisionalDrivingSeat).toBeUndefined();
  });

  it("preserves the final race lap but ignores the post-race mode flicker and stationary menu", () => {
    const state = gt7Parser.createParserState();
    const frame = (lap: number, total: number, flags: number, speed: number, timer: number, throttle = 0) => makePacket(raw => {
      raw.writeUInt16LE(lap, 0x74); raw.writeUInt16LE(total, 0x76); raw.writeUInt16LE(flags, 0x8e);
      raw.writeFloatLE(speed, 0x4c); raw.writeInt32LE(timer, 0x15c); raw.writeUInt8(throttle, 0x91); raw.writeUInt8(0, 0x92);
    });
    const race = frame(5, 5, 153, 45, 104_500, 255);
    for (let i = 0; i < 3; i++) gt7Parser.tryParse(advancePose(race, i), state, 1_000 + 17 * i);
    expect(gt7Parser.tryParse(frame(6, 5, 153, 49, 104_520, 255), state, 1_051)).toMatchObject({ LapNumber: 6, gt7: { sessionType: "race", raceCompleted: true } });
    const restored = gt7Parser.restoreParserCheckpoint(null, gt7Parser.captureParserCheckpoint(state)!)!;
    for (const target of [state, restored]) {
      expect(gt7Parser.tryParse(frame(6, 5, 153, 22, 104_520, 110), target, 1_068)).toBeNull();
      expect(gt7Parser.tryParse(frame(6, 0, 153, 22, 104_520, 110), target, 1_085)).toBeNull();
      expect(gt7Parser.tryParse(frame(0, 0, 213, 0, 0), target, 1_102)).toBeNull();
      for (let i = 0; i < 30; i++) expect(gt7Parser.tryParse(frame(0, 0, 209, 0, 0), target, 1_119 + 17 * i)).toBeNull();
      const preview = frame(0, 0, 153, 9, 0, 255);
      for (let i = 0; i < 5; i++) expect(gt7Parser.tryParse(preview, target, 2_000 + 17 * i)?.gt7?.provisionalDrivingSeat).toBe(true);
      const moving = frame(1, 0, 153, 9, 0, 255);
      expect(gt7Parser.tryParse(moving, target, 2_100)?.gt7?.provisionalDrivingSeat).toBe(true);
      expect(gt7Parser.tryParse(advancePose(moving, 1), target, 2_117)?.gt7?.provisionalDrivingSeat).toBe(true);
      expect(gt7Parser.tryParse(advancePose(moving, 2), target, 2_134)?.gt7).toMatchObject({ sessionType: "time-trial", sessionRestarted: true });
    }
  });

  it("keeps paused driving-seat identity and samples frozen, even through checkpoint", () => {
    const state = gt7Parser.createParserState();
    const drive = makePacket(raw => { raw.writeUInt16LE(0x19, 0x8e); raw.writeInt32LE(500, 0x15c); });
    gt7Parser.tryParse(drive, state, 1_000);
    gt7Parser.tryParse(advancePose(drive, 1), state, 1_017);
    const before = structuredClone(state);
    const paused = makePacket(raw => { raw.writeUInt16LE(0x1b, 0x8e); raw.writeUInt16LE(99, 0x74); raw.writeFloatLE(50, 0x4c); });
    expect(gt7Parser.tryParse(paused, state, 1_034)).toMatchObject({ IsRaceOn: 0, LapNumber: before.lapNumber, gt7: { paused: true } });
    expect(gt7Parser.tryParse(paused, state, 21_000)?.gt7?.paused).toBe(true);
    expect(state.distanceM).toBe(before.distanceM);
    expect(state.lapPositions).toEqual(before.lapPositions);
    expect(state.lapTimerActive).toBe(before.lapTimerActive);
    const restored = gt7Parser.restoreParserCheckpoint(null, gt7Parser.captureParserCheckpoint(state)!)!;
    const resumed = gt7Parser.tryParse(drive, restored, 21_017);
    expect(resumed).toMatchObject({ IsRaceOn: 1, LapNumber: before.lapNumber, DistanceTraveled: before.distanceM });
    expect(resumed?.gt7?.sessionRestarted).toBeUndefined();
    expect(resumed?.gt7?.paused).toBeUndefined();
    expect(gt7Parser.tryParse(paused, gt7Parser.createParserState(), 1_000)).toBeNull();
  });

  it("projects the quaternion's local nose onto the world heading", () => {
    const state = gt7Parser.createParserState();
    const north = makePacket(raw => {
      raw.writeFloatLE(0, 0x1c);
      raw.writeFloatLE(0, 0x20);
      raw.writeFloatLE(0, 0x24);
      raw.writeFloatLE(1, 0x28);
    });
    expect(Math.abs(gt7Parser.tryParse(north, state)!.Yaw)).toBeCloseTo(Math.PI);
    const turned = makePacket(raw => {
      raw.writeFloatLE(0, 0x1c);
      raw.writeFloatLE(Math.SQRT1_2, 0x20);
      raw.writeFloatLE(0, 0x24);
      raw.writeFloatLE(Math.SQRT1_2, 0x28);
    });
    expect(gt7Parser.tryParse(turned, state)!.Yaw).toBeCloseTo(-Math.PI / 2);
  });

  it("rejects datagrams without valid GT7 packet magic", () => {
    const invalid = Buffer.from(packetFixture);
    invalid[0]! ^= 0xff;

    expect(decryptGT7Datagram(invalid)).toBeNull();
    expect(gt7Parser.canHandle(invalid)).toBe(false);
  });

  it("normalizes GT7's no-lap sentinel to lap zero", () => {
    const state = gt7Parser.createParserState();
    const packet = gt7Parser.tryParse(makePacket((raw) => raw.writeUInt16LE(0xffff, 0x74)), state, 1_000);

    expect(packet?.LapNumber).toBe(0);
    const checkpoint = gt7Parser.captureParserCheckpoint(state);
    expect(checkpoint).not.toBeNull();
    expect(gt7Parser.restoreParserCheckpoint(state, checkpoint!)?.lapNumber).toBe(0);
  });

  it("falls back to elapsed time when the native lap time is outside its valid range", () => {
    const state = gt7Parser.createParserState();
    gt7Parser.tryParse(packetFixture, state, 1_000);
    const packet = gt7Parser.tryParse(makePacket((raw) => raw.writeInt32LE(3_600_001, 0x15c)), state, 3_000);

    expect(packet?.CurrentLap).toBe(2);
  });
});

describe("GT7 track matching", () => {
  it("recognizes all five Autumn Ring layouts in both directions and resolves the new Prelude", () => {
    const autumn = signatures.signatures.filter(signature => signature.name.startsWith("Autumn Ring"));
    expect(autumn).toHaveLength(5);
    for (const track of autumn) {
      if (!track.path || !track.reverseId || !track.reverseName) throw new Error(`Incomplete Autumn Ring signature: ${track.id}`);
      const points = track.path.map(([x, z]) => [x!, z!] as const);
      const lap = { ...track, points };
      expect(identifyGT7Track(lap)).toBe(track.id);
      expect(identifyGT7Track({ ...lap, points: [...points].reverse() })).toBe(track.reverseId);
      expect(gt7TrackName(track.id)).toBe(track.name);
      expect(gt7TrackName(track.reverseId)).toBe(track.reverseName);
    }
    expect(gt7Adapter.getCarName("3657")).toBe("HRC Prelude Gr.3");
  });

  it("recognizes full Red Bull Ring while keeping its short layout a distinct catalog entry", () => {
    const track = signatures.signatures.find(signature => signature.id === "f3f7f9");
    if (!track?.path) throw new Error("Missing Red Bull Ring signature");
    expect(gt7TrackName("f3f7f9")).toBe("Red Bull Ring");
    expect(gt7TrackName("c7e77c")).toBe("Red Bull Ring Short Track");
    expect(identifyGT7Track({ ...track, points: track.path.map(([x, z]) => [x!, z!] as const) })).toBe("f3f7f9");
  });

  it("uses signature names when a matched layout is missing from the display catalog", () => {
    expect(gt7TrackName("c272b2")).toBe("24 Heures du Mans Racing Circuit");
  });

  it("attributes a completed lap and retains the result across checkpoint restore", () => {
    const track = signatures.signatures.find(signature => signature.name === "Deep Forest Raceway");
    if (!track?.path) throw new Error("Deep Forest reference signature missing");
    const state = gt7Parser.createParserState();
    state.lapNumber = 1;
    state.carId = "2184";
    state.sessionType = "time-trial";
    state.lapBounds = [track.minX, track.maxX, track.minZ, track.maxZ];
    state.lapDistanceM = track.lengthM;
    state.lapPositions = track.path.map(([x, z]) => [x!, z!]);
    const nextLap = makePacket(raw => raw.writeUInt16LE(2, 0x74));
    expect(gt7Parser.tryParse(nextLap, state, 1000)?.trackId).toBe(track.id);
    const checkpoint = gt7Parser.captureParserCheckpoint(state)!;
    expect(gt7Parser.restoreParserCheckpoint(null, checkpoint)?.trackId).toBe(track.id);
  });

  it("keeps a high-confidence spatial match when integrated lap distance is skewed", () => {
    const track = signatures.signatures.find((signature) => signature.name === "Deep Forest Raceway");
    if (!track?.path) throw new Error("Deep Forest reference signature missing");

    expect(identifyGT7Track({
      lengthM: track.lengthM * 1.08,
      minX: track.minX,
      maxX: track.maxX,
      minZ: track.minZ,
      maxZ: track.maxZ,
      points: track.path.slice(0, 80).map(([x, z]) => [x, z] as const),
    })).toBe(track.id);
  });
});
