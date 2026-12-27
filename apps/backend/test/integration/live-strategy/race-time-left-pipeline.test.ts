import { afterAll, describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { CapturingDbAdapter, CapturingWsAdapter, NullSessionRecorderAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { readAcEvoPackets } from "@raceiq/game-ac-evo/test-support/recordings";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

afterAll(() => stopMaintenanceTasks());

const FIXTURE = "packages/test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz";
const LAP_SECONDS = 90;

let template: TelemetryPacket | null = null;
function templatePacket(): TelemetryPacket {
  template ??= readAcEvoPackets(FIXTURE).packets.find((packet) => packet.acc?.acEvo != null) ?? null;
  if (!template) throw new Error("AC Evo fixture has no packet with AC Evo data");
  return template;
}

interface Scenario {
  laps: number;
  startFuel: number;
  clockSeconds: number | null;
  totalLaps?: number;
}

type PitSamples = Map<string, LivePitData>;

const key = (lapNumber: number, currentLap: number) => `${lapNumber}:${currentLap}`;

async function drive(scenario: Scenario): Promise<PitSamples> {
  const base = templatePacket();
  const ws = new CapturingWsAdapter();
  const pipeline = new LiveTelemetryPipeline(new CapturingDbAdapter(), ws, { bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, recorder: new NullSessionRecorderAdapter() });
  for (let lap = 1; lap <= scenario.laps; lap++) {
    for (const currentLap of [0, LAP_SECONDS / 2, LAP_SECONDS]) {
      const elapsed = (lap - 1) * LAP_SECONDS + currentLap;
      const packet = structuredClone(base);
      packet.IsRaceOn = 1;
      packet.LapNumber = lap;
      packet.CurrentLap = currentLap;
      packet.LastLap = lap > 1 ? LAP_SECONDS : 0;
      packet.CurrentRaceTime = elapsed;
      packet.DistanceTraveled = elapsed * 50;
      packet.Fuel = scenario.startFuel - elapsed / LAP_SECONDS;
      packet.TireWearFL = packet.TireWearFR = packet.TireWearRL = packet.TireWearRR = 0.01 * (elapsed / LAP_SECONDS);
      const remainingMs = scenario.clockSeconds == null ? undefined : Math.round((scenario.clockSeconds - elapsed) * 1000);
      packet.acc = {
        ...packet.acc!,
        sessionTimeLeftMs: undefined,
        acEvo: { ...packet.acc!.acEvo!, sessionTimeLeftMs: remainingMs as number, sessionTotalLaps: scenario.totalLaps ?? 0 },
      };
      await pipeline.processPacket(packet);
    }
  }
  const samples: PitSamples = new Map();
  for (const entry of ws.broadcastedPackets) {
    if (entry.pit) samples.set(key(entry.packet.LapNumber, entry.packet.CurrentLap), entry.pit);
  }
  return samples;
}

function at(samples: PitSamples, lap: number, currentLap = 0): LivePitData {
  const pit = samples.get(key(lap, currentLap));
  if (!pit) throw new Error(`no pit data for lap ${lap} at ${currentLap}s`);
  return pit;
}

describe("race time left through the live pipeline (AC Evo)", () => {
  test("a timed race counts laps from the clock and reports fuel to finish", async () => {
    const samples = await drive({ laps: 5, startFuel: 20, clockSeconds: 900 });
    const early = at(samples, 2);
    expect(early.raceTimeLeftSeconds).toBe(810);
    expect(early.raceLapsRemaining).toBeNull();
    expect(early.raceLapsRemainingSource).toBeNull();
    expect(early.fuelToFinish).toBeNull();
    expect(early.pitRequired).toBeNull();

    const pit = at(samples, 4);
    expect(pit.raceTimeLeftSeconds).toBe(630);
    expect(pit.raceLapsRemaining).toBe(7);
    expect(pit.raceLapsRemainingSource).toBe("time");
    expect(pit.fuelPerLap).toBeCloseTo(1, 5);
    expect(pit.fuelToFinish).toBeCloseTo(7, 5);
    expect(pit.fuelToAdd).toBe(0);
    expect(pit.pitRequired).toBe(false);
    expect(pit.pitInLaps).toBeNull();
    expect(pit.limitedBy).toBeNull();

    const midLap = at(samples, 4, LAP_SECONDS / 2);
    expect(midLap.raceLapsRemaining).toBe(7);
    expect(midLap.fuelToFinish).toBeCloseTo(7 - 0.5, 5);
  });

  test("a stop is required and fuel to add is reported when the tank cannot reach the finish", async () => {
    const samples = await drive({ laps: 5, startFuel: 6, clockSeconds: 900 });
    const pit = at(samples, 4);
    expect(pit.raceLapsRemaining).toBe(7);
    expect(pit.fuelToFinish).toBeCloseTo(7, 5);
    expect(pit.fuelToAdd).toBeCloseTo(4, 5);
    expect(pit.pitRequired).toBe(true);
    expect(pit.limitedBy).toBe("fuel");
    expect(pit.pitInLaps).not.toBeNull();
  });

  test("the clock reaching zero makes the time source unavailable", async () => {
    const samples = await drive({ laps: 5, startFuel: 20, clockSeconds: 360 });
    expect(at(samples, 4).raceTimeLeftSeconds).toBe(90);
    const expired = at(samples, 4, LAP_SECONDS);
    expect(expired.raceTimeLeftSeconds).toBeNull();
    expect(expired.raceLapsRemaining).toBeNull();
    expect(expired.raceLapsRemainingSource).toBeNull();
    expect(expired.pitRequired).toBeNull();
  });

  test("a missing clock yields no time readout or lap estimate", async () => {
    const samples = await drive({ laps: 5, startFuel: 20, clockSeconds: null });
    const pit = at(samples, 4);
    expect(pit.raceTimeLeftSeconds).toBeNull();
    expect(pit.raceLapsRemaining).toBeNull();
    expect(pit.raceLapsRemainingSource).toBeNull();
    expect(pit.fuelToFinish).toBeNull();
    expect(pit.pitRequired).toBeNull();
  });

  test("a lap-limited session uses the lap limit when it is smaller than the time limit", async () => {
    const samples = await drive({ laps: 5, startFuel: 20, clockSeconds: 900, totalLaps: 5 });
    const pit = at(samples, 4);
    expect(pit.raceLapsRemaining).toBe(2);
    expect(pit.raceLapsRemainingSource).toBe("laps");
    expect(pit.fuelToFinish).toBeCloseTo(2, 5);
    expect(pit.pitRequired).toBe(false);
    expect(at(samples, 2).raceLapsRemaining).toBe(4);
    expect(at(samples, 2).raceLapsRemainingSource).toBe("laps");
  });
});
