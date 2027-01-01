/**
 * persistLapMetrics writes precomputed fuel/tyre onto the lap at save time, so
 * /lap-metrics is a pure column read for laps recorded going forward (no
 * first-open telemetry decode). Verifies derivation, and that a lap with no
 * usable channel is still marked as derived.
 */
import { describe, test, expect } from "bun:test";
import { deriveTyreCompound, persistLapMetrics } from "@raceiq/game-sdk/lap-analysis/lap-fuel-tyre";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";


function mkPackets(opts: { fuelPerLap?: number; tyreWear?: number[]; fuel?: [number, number] }): TelemetryPacket[] {
  const base = (i: number) => ({ DistanceTraveled: i * 5, Speed: 50 } as unknown as TelemetryPacket);
  const a = base(0);
  const b = base(1);
  if (opts.fuel) { (a as any).Fuel = opts.fuel[0]; (b as any).Fuel = opts.fuel[1]; }
  if (opts.fuelPerLap != null) (b as any).acc = { fuelPerLap: opts.fuelPerLap };
  if (opts.tyreWear) {
    const [fl, fr, rl, rr] = opts.tyreWear;
    (b as any).TireWearFL = fl; (b as any).TireWearFR = fr; (b as any).TireWearRL = rl; (b as any).TireWearRR = rr;
  }
  return [a, b];
}

describe("persistLapMetrics", () => {
  test("persists game-reported fuelPerLap + worst-tyre wear", async () => {
    const db = new CapturingDbAdapter();
    await persistLapMetrics(db, 42, mkPackets({ fuelPerLap: 2.7, tyreWear: [0.1, 0.12, 0.2, 0.18] }));
    expect(db.lapMetrics).toHaveLength(1);
    expect(db.lapMetrics[0]).toEqual({ lapId: 42, fuelPerLap: 2.7, tyreWear: 20, tyreCompound: "" });
  });

  test("falls back to fuel delta when no per-lap field", async () => {
    const db = new CapturingDbAdapter();
    await persistLapMetrics(db, 7, mkPackets({ fuel: [50, 47.5] }));
    expect(db.lapMetrics[0]).toEqual({ lapId: 7, fuelPerLap: 2.5, tyreWear: null, tyreCompound: "" });
  });

  test("marks a lap with no usable channel as derived, with no compound", async () => {
    const db = new CapturingDbAdapter();
    await persistLapMetrics(db, 9, mkPackets({}));
    expect(db.lapMetrics).toEqual([{ lapId: 9, fuelPerLap: null, tyreWear: null, tyreCompound: "" }]);
  });

  test("persists the compound of the first frame that reports one", async () => {
    const db = new CapturingDbAdapter();
    const frames = [{ f1: { tyreCompound: "unknown" } }, { f1: { tyreCompound: "soft" } }, { f1: { tyreCompound: "hard" } }] as unknown as TelemetryPacket[];
    await persistLapMetrics(db, 3, frames);
    expect(db.lapMetrics[0].tyreCompound).toBe("soft");
  });
});

describe("deriveTyreCompound", () => {
  const derive = (frame: object) => deriveTyreCompound([frame as TelemetryPacket]);

  test("a lap keeps the compound it started on when Forza's screen shows another one in the pits", () => {
    const frames = [{}, { screenTireCompound: "medium" }, { screenTireCompound: "wet" }] as TelemetryPacket[];
    expect(deriveTyreCompound(frames)).toBe("medium");
  });

  test("keeps the source's own compound string", () => {
    expect(derive({ acc: { tireCompound: "wet_compound" } })).toBe("wet_compound");
    expect(derive({ lmu: { frontTireCompound: "Medium", rearTireCompound: "Medium" } })).toBe("Medium");
  });

  test("reports both axles when they differ", () => {
    expect(derive({ lmu: { frontTireCompound: "Soft", rearTireCompound: "Medium" } })).toBe("Soft / Medium");
  });

  test("is undefined when the source has no compound channel", () => {
    expect(derive({ Speed: 50 })).toBeUndefined();
  });
});
