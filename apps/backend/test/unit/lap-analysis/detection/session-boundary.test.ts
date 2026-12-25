import { describe, test, expect } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { detectSessionBoundary, type SessionSnapshot } from "@raceiq/telemetry-core/processor/boundaries";
import { F1_2025_LAP_DETECTOR_POLICY } from "@raceiq/game-f1-2025/lap-policy";

function pkt(overrides: Partial<TelemetryPacket> = {}): TelemetryPacket {
  return {
    gameId: "fm-2023",
    IsRaceOn: 1,
    TimestampMS: 1000,
    LapNumber: 1,
    CurrentLap: 30,
    LastLap: 0,
    BestLap: 0,
    DistanceTraveled: 2000,
    Speed: 50,
    PositionX: 0,
    PositionZ: 0,
    carId: "native-car",
    trackId: "native-track",
    ...overrides,
  } as TelemetryPacket;
}


const SESSION: SessionSnapshot = { carId: "native-car", trackId: "native-track" };
const NOW = 10_000_000; // large enough that NOW - 6min > 0

// ── detectSessionBoundary ─────────────────────────────────────────────────────

describe("detectSessionBoundary", () => {
  test("null session → no-session", () => {
    expect(detectSessionBoundary(null, 1, null, 0, pkt(), NOW)).toBe("no-session");
  });

  test("same car/track, no triggers → null (continue)", () => {
    expect(detectSessionBoundary(SESSION, 1, 2000, NOW, pkt(), NOW)).toBeNull();
  });

  test("car changed", () => {
    expect(detectSessionBoundary(SESSION, 1, 2000, NOW, pkt({ carId: "changed-car" }), NOW)).toBe("car-changed");
  });

  test("track changed", () => {
    expect(detectSessionBoundary(SESSION, 1, 2000, NOW, pkt({ trackId: "changed-track" }), NOW)).toBe("track-changed");
  });



  test("lap number reset from lap 5 → 1", () => {
    expect(
      detectSessionBoundary(SESSION, 5, 2000, NOW, pkt({ LapNumber: 1 }), NOW)
    ).toBe("lap-number-reset");
  });

  test("lap number reset not triggered when still on lap 1", () => {
    // currentLapNumber must be > 1
    expect(
      detectSessionBoundary(SESSION, 1, 2000, NOW, pkt({ LapNumber: 1 }), NOW)
    ).toBeNull();
  });

  test("distance reset (>1000m → <500m) without sessionUID", () => {
    // LapNumber matches currentLapNumber so lap-number-reset doesn't fire first
    expect(
      detectSessionBoundary(SESSION, 2, 1500, NOW, pkt({ LapNumber: 2, DistanceTraveled: 100 }), NOW)
    ).toBe("distance-reset");
  });

  test("distance reset ignored when session has UID (F1)", () => {
    const f1Session: SessionSnapshot = { ...SESSION, sessionUID: "abc123" };
    expect(
      detectSessionBoundary(f1Session, 2, 1500, NOW, pkt({ LapNumber: 2, DistanceTraveled: 100 }), NOW)
    ).toBeNull();
  });

  test("silence timeout after 5 minutes", () => {
    const lastPacketTime = NOW - 6 * 60_000;
    expect(
      detectSessionBoundary(SESSION, 1, 2000, lastPacketTime, pkt(), NOW)
    ).toBe("silence-timeout");
  });

  test("silence timeout not triggered within 5 minutes", () => {
    const lastPacketTime = NOW - 2 * 60_000;
    expect(
      detectSessionBoundary(SESSION, 1, 2000, lastPacketTime, pkt(), NOW)
    ).toBeNull();
  });

  test("silence timeout not triggered for F1 (has sessionUID)", () => {
    const f1Session: SessionSnapshot = { ...SESSION, sessionUID: "abc" };
    const lastPacketTime = NOW - 10 * 60_000;
    expect(
      detectSessionBoundary(f1Session, 1, 2000, lastPacketTime, pkt(), NOW)
    ).toBeNull();
  });

  test("F1 sessionUID changed", () => {
    const f1Session: SessionSnapshot = { ...SESSION, sessionUID: "old" };
    expect(
      detectSessionBoundary(f1Session, 1, 2000, NOW, pkt({ sessionUID: "new" }), NOW)
    ).toBe("session-uid-changed");
  });
});

describe("detectSessionBoundary — LMU string identity", () => {
  test("LMU string car/track identity detects changes", () => {
    const lmu: SessionSnapshot = { carId: "Ferrari 499P", trackId: "LeMansWEC" };
    const lmuPkt = (carId: string, trackId: string) => pkt({ gameId: "lmu", carId, trackId });
    expect(detectSessionBoundary(lmu, 1, 2000, NOW, lmuPkt("Ferrari 499P", "LeMansWEC"), NOW)).toBeNull();
    expect(detectSessionBoundary(lmu, 1, 2000, NOW, lmuPkt("Peugeot 9x8", "LeMansWEC"), NOW)).toBe("car-changed");
    expect(detectSessionBoundary(lmu, 1, 2000, NOW, lmuPkt("Ferrari 499P", "SpaWEC"), NOW)).toBe("track-changed");
  });
});

describe("detectSessionBoundary — F1 lap number reset", () => {
  const session: SessionSnapshot = { ...SESSION, sessionUID: "abc" };
  const back = (values: Partial<TelemetryPacket> = {}) => pkt({ gameId: "f1-2025", sessionUID: "abc", LapNumber: 1, ...values });
  const detect = (snapshot: SessionSnapshot, packet: TelemetryPacket) =>
    detectSessionBoundary(snapshot, 5, 2000, NOW, packet, NOW, F1_2025_LAP_DETECTOR_POLICY);

  test("same sessionUID continues the session", () => {
    expect(detect(session, back())).toBeNull();
  });

  test("same sessionUID still reports car and track changes", () => {
    expect(detect(session, back({ carId: "changed-car" }))).toBe("car-changed");
    expect(detect(session, back({ trackId: "changed-track" }))).toBe("track-changed");
  });

  test("zero or missing sessionUID is a lap-number reset", () => {
    expect(detect({ ...SESSION, sessionUID: "0" }, back({ sessionUID: "0" }))).toBe("lap-number-reset");
    expect(detect(SESSION, back({ sessionUID: undefined }))).toBe("lap-number-reset");
  });

  test("same sessionUID without the F1 policy is a lap-number reset", () => {
    expect(detectSessionBoundary(session, 5, 2000, NOW, back(), NOW)).toBe("lap-number-reset");
  });
});
