import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { loadSettings, saveSettings } from "@raceiq/backend-core/runtime/config/settings";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { parseRawLapFrames } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { startRecordingDirectoryMove, getRecordingDirectoryMoveStatus } from "@raceiq/backend-core/session-capture/relocate-recordings";
import "../support/setup-app";
import { parseLd, findChannel } from "@raceiq/game-sdk/motec/ld";
import { parseLdxBeacons } from "@raceiq/backend-core/motec/ldx";
import { db } from "@raceiq/backend-core/db/index";
import { sessions } from "@raceiq/backend-core/db/schema";
import { eq } from "drizzle-orm";
import { importMotec } from "@raceiq/backend-core/motec/import";
import { resolveMotecTarget } from "@raceiq/backend-core/motec/targets";
import { getGame } from "@raceiq/shared/games/registry";
import { normalizeTelemetryPacket } from "@raceiq/telemetry-core/telemetry/normalization";
import { MOTEC_STEER_LOCK_DEG, MOTEC_SYNTH_HZ } from "@raceiq/game-kunos/motec-synthesis";
import { getTrackOutlineByOrdinal } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";

const FIXTURE = "packages/test-fixtures/artifacts/motec/acc-barcelona-porsche-992.zip";

type AccFixture = { ld: Buffer; ldx: Buffer };

function loadAccFixture(): AccFixture {
  const members = unzipSync(readFileSync(FIXTURE));
  const ldNames = Object.keys(members).filter((name) => name.endsWith(".ld"));
  const ldxNames = Object.keys(members).filter((name) => name.endsWith(".ldx"));
  if (ldNames.length !== 1 || ldxNames.length !== 1) {
    throw new Error(`Expected exactly one .ld and one .ldx in ${FIXTURE}`);
  }
  return {
    ld: Buffer.from(members[ldNames[0]!]!),
    ldx: Buffer.from(members[ldxNames[0]!]!),
  };
}


async function waitForRecordingMove(): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const status = getRecordingDirectoryMoveStatus();
    if (status.state === "complete") return;
    if (status.state === "error") throw new Error(status.error ?? "Recording-directory move failed");
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Recording-directory move did not finish");
}

describe("MoTeC real recording", () => {
  const fixture = loadAccFixture();
  const log = parseLd(fixture.ld);
  const beacons = parseLdxBeacons(fixture.ldx.toString("utf8"));

  test("parses approved archive metadata and channel rates", () => {
    expect(log.venue).toBe("Barcelona");
    expect(log.duration).toBeCloseTo(102.74, 2);
    expect(log.channels).toHaveLength(55);
    expect(findChannel(log, "SPEED")?.effectiveFreq).toBe(60);
    expect(findChannel(log, "THROTTLE")?.effectiveFreq).toBe(60);
    expect(findChannel(log, "BRAKE")?.effectiveFreq).toBe(60);
    expect(findChannel(log, "STEERANGLE")?.effectiveFreq).toBe(60);
    expect(findChannel(log, "RPMS")?.effectiveFreq).toBe(60);
    expect(findChannel(log, "G_LAT")?.effectiveFreq).toBe(20);
    expect(findChannel(log, "G_LON")?.effectiveFreq).toBe(20);
    expect(findChannel(log, "ROTY")?.effectiveFreq).toBe(20);
    expect(findChannel(log, "GEAR")?.effectiveFreq).toBe(20);
    expect(findChannel(log, "SUS_TRAVEL_LF")?.effectiveFreq).toBe(200);
    expect(findChannel(log, "SPEED")?.unit).toBe("m/s");
    expect(findChannel(log, "THROTTLE")?.unit).toBe("%");
    expect(findChannel(log, "STEERANGLE")?.unit).toBe("deg");
    expect(findChannel(log, "ROTY")?.unit).toBe("rad/s");
    expect(findChannel(log, "SUS_TRAVEL_LF")?.unit).toBe("mm");
  });

  test("round-trips real samples through the game adapter", () => {
    const carTrack = resolveMotecTarget("acc").resolveCarTrack(log, { carId: "33", trackId: "8" });
    const capture = resolveMotecTarget("acc").convert(log, beacons, carTrack);
    expect(capture.frameCount).toBe(6164);
    expect(capture.lapCount).toBe(1);
    expect(capture.missingChannels).toEqual([]);
    expect(capture.yawFromLateralG).toBe(false);
    const packets = capture.packets;
    expect(packets).toHaveLength(6164);
    expect(packets[0]!.acc?.tireRadius).toEqual([0, 0, 0, 0]);
    expect(packets[0]!.acc?.absVibrations).toBe(0);
    const normalizedPackets = packets.map((packet) => ({ ...packet }));
    // Production applies the adapter's own coordinate system: ACC is "acc", so only the yaw negation runs, not the standard-xyz X flip.
    for (const packet of normalizedPackets) normalizeTelemetryPacket(packet, getGame("acc").coordSystem === "standard-xyz");
    const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
    let yawSamples = 0;
    let maxAbsYaw = 0;
    for (let i = 0; i < normalizedPackets.length; i++) {
      const packet = normalizedPackets[i]!;
      maxAbsYaw = Math.max(maxAbsYaw, Math.abs(packet.Yaw));
      if (i === 0) continue;
      const previous = normalizedPackets[i - 1]!;
      if (packet.LapNumber !== previous.LapNumber) continue;
      const expectedYawDelta = packet.AngularVelocityY / MOTEC_SYNTH_HZ; // normalization negates ACC Yaw, raw delta is -AngularVelocityY/hz
      const actualYawDelta = wrap(packet.Yaw - previous.Yaw);
      expect(Math.abs(wrap(actualYawDelta - expectedYawDelta))).toBeLessThanOrEqual(0.01001);
      const horizontalSpeed = Math.hypot(packet.VelocityX, packet.VelocityZ);
      if (horizontalSpeed <= 1) continue;
      const velocityDirection = Math.atan2(packet.VelocityX, packet.VelocityZ);
      expect(Math.abs(wrap(packet.Yaw - velocityDirection))).toBeLessThan(0.1);
      expect(Math.abs(wrap(packet.Yaw - velocityDirection))).toBeLessThan(0.1);
      yawSamples++;
    }
    expect(yawSamples).toBeGreaterThan(0);
    expect(maxAbsYaw).toBeGreaterThan(0.1);
    for (const packet of packets) {
      expect(packet.gameId).toBe("acc");
      expect(packet.carId).toBe("33");
      expect(packet.trackId).toBe("8");
    }
    for (const frameIndex of [0, 1500, 3000, 6000]) {
      const packet = packets[frameIndex]!;
      const sourceIndex = Math.round(frameIndex / 60 * findChannel(log, "SPEED")!.effectiveFreq);
      expect(packet.Speed).toBeCloseTo(findChannel(log, "SPEED")!.samples[sourceIndex]!, 3);
      const throttle = findChannel(log, "THROTTLE")!.samples[Math.round(frameIndex / 60 * findChannel(log, "THROTTLE")!.effectiveFreq)]!;
      const brake = findChannel(log, "BRAKE")!.samples[Math.round(frameIndex / 60 * findChannel(log, "BRAKE")!.effectiveFreq)]!;
      expect(packet.Accel).toBe(Math.round(throttle * 2.55));
      expect(packet.Brake).toBe(Math.round(brake * 2.55));
      expect(packet.CurrentEngineRpm).toBe(Math.round(findChannel(log, "RPMS")!.samples[Math.round(frameIndex / 60 * findChannel(log, "RPMS")!.effectiveFreq)]!));
      expect(packet.Gear).toBe(Math.round(findChannel(log, "GEAR")!.samples[Math.round(frameIndex / 60 * findChannel(log, "GEAR")!.effectiveFreq)]!));
      const steer = findChannel(log, "STEERANGLE")!.samples[Math.round(frameIndex / 60 * findChannel(log, "STEERANGLE")!.effectiveFreq)]!;
      const expectedSteer = Math.round(Math.max(-1, Math.min(1, -steer / MOTEC_STEER_LOCK_DEG)) * 127) || 0;
      expect(packet.Steer).toBeCloseTo(expectedSteer, 10);
      const suspension = findChannel(log, "SUS_TRAVEL_LF")!.samples[Math.round(frameIndex / 60 * findChannel(log, "SUS_TRAVEL_LF")!.effectiveFreq)]!;
      expect(packet.SuspensionTravelMFL).toBeCloseTo(suspension / 1000, 5);
    }

    const outline = getTrackOutlineByOrdinal(8, "acc");
    expect(outline).not.toBeNull();
    const nearestStartDistance = Math.min(...outline!.map((point) => Math.hypot(
      packets[0]!.PositionX - point.x,
      packets[0]!.PositionZ - point.z,
    )));
    expect(nearestStartDistance).toBeLessThan(30);

    let pathLengthM = 0;
    for (let i = 1; i < packets.length; i++) {
      pathLengthM += Math.hypot(
        packets[i]!.PositionX - packets[i - 1]!.PositionX,
        packets[i]!.PositionZ - packets[i - 1]!.PositionZ,
      );
    }
    expect(pathLengthM).toBeGreaterThan(4_000);

    const deviations: number[] = [];
    for (let i = 0; i < packets.length; i += 10) {
      let nearest = Infinity;
      for (const point of outline!) {
        nearest = Math.min(nearest, Math.hypot(
          packets[i]!.PositionX - point.x,
          packets[i]!.PositionZ - point.z,
        ));
      }
      deviations.push(nearest);
    }
    const meanDeviationM = deviations.reduce((sum, deviation) => sum + deviation, 0) / deviations.length;
    expect(meanDeviationM).toBeLessThan(10);
    expect(Math.max(...deviations)).toBeLessThan(30);
  });

  test("imports, relocates, and replays MoTeC data from the selected recording folder", async () => {
    const originalDirectory = loadSettings().recordingDirectory;
    const importDirectory = await mkdtemp(join(tmpdir(), "raceiq-motec-storage-import-"));
    const destinationDirectory = await mkdtemp(join(tmpdir(), "raceiq-motec-storage-destination-"));
    let sessionId: number | undefined;
    saveSettings({ ...loadSettings(), recordingDirectory: importDirectory });
    try {
      const result = await importMotec(fixture.ld, fixture.ldx, {
        gameId: "acc",
        carId: "33",
        trackId: "8",
      });
      sessionId = result.laps[0]!.sessionId;
      expect(result.gameId).toBe("acc");
      expect(result.packetCount).toBe(6164);
      expect(result.laps).toHaveLength(1);
      expect(result.laps[0]?.lapTime).toBeGreaterThan(100);
      expect(result.laps[0]?.lapTime).toBeLessThan(104);
      const [imported] = await db.select().from(sessions).where(eq(sessions.id, sessionId));
      expect(imported?.gameId).toBe("acc");
      expect(imported?.source).toBe("motec");
      expect(imported?.rawFile).toStartWith(`${join(importDirectory, "acc", "own")}${sep}`);
      expect(imported?.rawFile).toEndWith(".motec.zip");

      await startRecordingDirectoryMove(destinationDirectory);
      await waitForRecordingMove();
      const [moved] = await db.select().from(sessions).where(eq(sessions.id, sessionId));
      const expectedArchive = join(await realpath(destinationDirectory), "acc", "own", basename(imported!.rawFile!));
      expect(moved?.rawFile).toBe(expectedArchive);
      expect(await readdir(join(await realpath(destinationDirectory), "acc", "own"))).toEqual([basename(expectedArchive)]);
      const replayed = await parseRawLapFrames({
        rawFile: expectedArchive,
        source: "motec",
        gameId: "acc",
        carId: "33",
        trackId: "8",
      }, 0, result.packetCount);
      expect(replayed).toHaveLength(result.packetCount);
    } finally {
      try {
        if (sessionId !== undefined) await deleteSession(sessionId);
      } finally {
        saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
        await rm(importDirectory, { recursive: true, force: true });
        await rm(destinationDirectory, { recursive: true, force: true });
      }
    }
  });

  test("rejects MoTeC imports without the signal sidecar", async () => {
    await expect(importMotec(fixture.ld, undefined, {
      gameId: "acc",
      carId: "33",
      trackId: "8",
    })).rejects.toThrow("MoTeC .ldx signal file is required");
  });

});
