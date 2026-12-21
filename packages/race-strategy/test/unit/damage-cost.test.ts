import { describe, expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { advanceDamageTrack, damageChannelsFromPacket, hasDamage, lapDamage, repairAdvice, toDamageState, type DamageLap, type DamageTrack } from "@raceiq/race-strategy-core/server/damage-cost";

const accPacket = (front: number): TelemetryPacket => ({ gameId: "acc", acc: { carDamage: { front, rear: 0, left: 0, right: 0, centre: 0 } } } as unknown as TelemetryPacket);
const ZERO = { "carDamage.front": 0, "carDamage.rear": 0, "carDamage.left": 0, "carDamage.right": 0, "carDamage.centre": 0 };
const hit = (front: number) => ({ ...ZERO, "carDamage.front": front });

function lap(lapNumber: number, channels: DamageLap["channels"], extra: Partial<DamageLap> = {}): DamageLap {
  return { lapNumber, channels, lapSeconds: 90, expectedLapSeconds: 90, valid: true, classification: "pace", ...extra };
}

function run(laps: DamageLap[]): DamageTrack | null {
  let track: DamageTrack | null = null;
  for (const next of laps) track = advanceDamageTrack(track, next);
  return track;
}

describe("C20 damage cost", () => {
  test("C20 Forza and iRacing report no damage channels so damage stays null", () => {
    const f1Shaped = { f1: { frontLeftWingDamage: 40, frontRightWingDamage: 0, rearWingDamage: 0, floorDamage: 0, diffuserDamage: 0, sidepodDamage: 0 } } as unknown as TelemetryPacket;
    for (const gameId of ["fm-2023", "iracing"] as const) {
      expect(damageChannelsFromPacket(f1Shaped, gameId)).toBeNull();
      expect(lapDamage([f1Shaped, accPacket(5)], gameId)).toEqual({ end: null, anyDamage: false });
    }
    expect(advanceDamageTrack(null, lap(5, null, { lapSeconds: 120 }))).toBeNull();
    expect(toDamageState(null, { remainingLaps: 10, repairSeconds: 30, advice: null })).toBeNull();
  });

  test("C20 channels keep the names the sim gives them", () => {
    const f1 = { f1: { frontLeftWingDamage: 10, frontRightWingDamage: 0, rearWingDamage: 20, floorDamage: 0, diffuserDamage: 0, sidepodDamage: 5 } } as unknown as TelemetryPacket;
    expect(damageChannelsFromPacket(f1, "f1-2025")).toEqual({ frontLeftWingDamage: 10, frontRightWingDamage: 0, rearWingDamage: 20, floorDamage: 0, diffuserDamage: 0, sidepodDamage: 5 });
    expect(damageChannelsFromPacket(accPacket(3), "acc")).toEqual(hit(3));
    expect(damageChannelsFromPacket(accPacket(3), "ac-evo")).toEqual(hit(3));
    expect(damageChannelsFromPacket(accPacket(3), "f1-2025")).toBeNull();
  });

  test("C20 AMS2 damage channels decode and flag damage", () => {
    const ams2 = (aero: number) => ({ gameId: "ams2", ams2: { aeroDamage: aero, engineDamage: 0, suspensionDamage: [0, 0, 0.25, 0], brakeDamage: [0, 0, 0, 0] } }) as unknown as TelemetryPacket;
    const clean = damageChannelsFromPacket({ gameId: "ams2", ams2: { aeroDamage: 0, engineDamage: 0, suspensionDamage: [0, 0, 0, 0], brakeDamage: [0, 0, 0, 0] } } as unknown as TelemetryPacket, "ams2");
    expect(hasDamage(clean!)).toBe(false);
    const hurt = damageChannelsFromPacket(ams2(0.5), "ams2");
    expect(hurt).toEqual({ aeroDamage: 0.5, engineDamage: 0, "suspensionDamage.0": 0, "suspensionDamage.1": 0, "suspensionDamage.2": 0.25, "suspensionDamage.3": 0, "brakeDamage.0": 0, "brakeDamage.1": 0, "brakeDamage.2": 0, "brakeDamage.3": 0 });
    expect(hasDamage(hurt!)).toBe(true);
    expect(damageChannelsFromPacket({ gameId: "ams2" } as unknown as TelemetryPacket, "ams2")).toBeNull();
  });

  test("C20 LMU dents and detached wheels become channels", () => {
    const lmu = { gameId: "lmu", lmu: { dentSeverity: [0, 0, 1, 0, 0, 0, 0, 0], wheelDetached: [0, 0, 0, 1] } } as unknown as TelemetryPacket;
    const channels = damageChannelsFromPacket(lmu, "lmu");
    expect(channels).toEqual({ "dentSeverity.0": 0, "dentSeverity.1": 0, "dentSeverity.2": 1, "dentSeverity.3": 0, "dentSeverity.4": 0, "dentSeverity.5": 0, "dentSeverity.6": 0, "dentSeverity.7": 0, "detached.0": 0, "detached.1": 0, "detached.2": 0, "detached.3": 1 });
    expect(hasDamage(channels!)).toBe(true);
    expect(hasDamage(damageChannelsFromPacket({ gameId: "lmu", lmu: { dentSeverity: new Array(8).fill(0), wheelDetached: [0, 0, 0, 0] } } as unknown as TelemetryPacket, "lmu")!)).toBe(false);
    expect(damageChannelsFromPacket({ gameId: "lmu" } as unknown as TelemetryPacket, "lmu")).toBeNull();
  });

  test("C20 status stays measuring with no cost until 2 clean laps, then cost is the median residual", () => {
    const first = run([lap(7, hit(5))]);
    expect(toDamageState(first, { remainingLaps: 50, repairSeconds: null, advice: null })).toMatchObject({ damaged: true, sinceLap: 7, status: "measuring", costSecondsPerLap: null, costStandardError: null, lapsMeasured: 0, costToFlagSeconds: null });

    const one = run([lap(7, hit(5)), lap(8, hit(5), { lapSeconds: 91 })]);
    expect(toDamageState(one, { remainingLaps: 50, repairSeconds: null, advice: null })).toMatchObject({ status: "measuring", costSecondsPerLap: null, lapsMeasured: 1 });

    const measured = run([lap(7, hit(5)), lap(8, hit(5), { lapSeconds: 91 }), lap(9, hit(5), { lapSeconds: 92 }), lap(10, hit(5), { lapSeconds: 99 })]);
    const state = toDamageState(measured, { remainingLaps: 40, repairSeconds: null, advice: null })!;
    expect(state).toMatchObject({ status: "measured", costSecondsPerLap: 2, lapsMeasured: 3, costToFlagSeconds: 80, repairSeconds: null, repairSource: null, advice: null });
    expect(state.costStandardError).toBeCloseTo(Math.sqrt(19 / 3), 6);
  });

  test("C20 laps that are invalid, pit laps or without a pace-model lap add no sample", () => {
    const track = run([
      lap(7, hit(5)),
      lap(8, hit(5), { lapSeconds: 95, valid: false }),
      lap(9, hit(5), { lapSeconds: 95, classification: "in_lap" }),
      lap(10, hit(5), { lapSeconds: 95, expectedLapSeconds: null }),
      lap(11, hit(5), { lapSeconds: 91 }),
    ]);
    expect(track?.samples).toEqual([1]);
  });

  test("C20 a change in any damage channel restarts the measurement", () => {
    const track = run([lap(7, hit(5)), lap(8, hit(5), { lapSeconds: 91 }), lap(9, hit(5), { lapSeconds: 91 }), lap(10, { ...hit(5), "carDamage.rear": 1 })]);
    expect(toDamageState(track, { remainingLaps: 50, repairSeconds: null, advice: null })).toMatchObject({ status: "measuring", sinceLap: 10, lapsMeasured: 0, costSecondsPerLap: null });
  });

  test("C20 a repair that returns every channel to zero clears the damage", () => {
    const track = run([lap(7, hit(5)), lap(8, hit(5), { lapSeconds: 91 }), lap(9, hit(5), { lapSeconds: 91 }), lap(10, ZERO)]);
    expect(toDamageState(track, { remainingLaps: 50, repairSeconds: 30, advice: "carry" })).toEqual({
      damaged: false, sinceLap: null, channels: ZERO, status: "none", costSecondsPerLap: null, costStandardError: null, lapsMeasured: 0, costToFlagSeconds: null, repairSeconds: null, repairSource: null, advice: null,
    });
  });

  test("V2 repair advice is null without a measured cost or a repair time, otherwise carry, repair-at-next-stop or box-to-repair", () => {
    const measured = (repairSeconds: number | null) => toDamageState(run([lap(7, hit(5)), lap(8, hit(5), { lapSeconds: 93 }), lap(9, hit(5), { lapSeconds: 93 })]), { remainingLaps: 40, repairSeconds, advice: null });
    expect(measured(null)?.repairSource).toBeNull();
    expect(repairAdvice({ damage: measured(null), totalLaps: 60, nextStopLap: 20, boxToRepair: false })).toBeNull();
    expect(repairAdvice({ damage: toDamageState(run([lap(7, hit(5))]), { remainingLaps: 40, repairSeconds: 30, advice: null }), totalLaps: 60, nextStopLap: 20, boxToRepair: false })).toBeNull();
    expect(measured(30)?.repairSource).toBe("settings");
    expect(repairAdvice({ damage: measured(30), totalLaps: 60, nextStopLap: 20, boxToRepair: false })).toBe("repair-at-next-stop");
    expect(repairAdvice({ damage: measured(30), totalLaps: 60, nextStopLap: 50, boxToRepair: false })).toBe("carry");
    expect(repairAdvice({ damage: measured(30), totalLaps: 60, nextStopLap: null, boxToRepair: false })).toBe("carry");
    expect(repairAdvice({ damage: measured(30), totalLaps: 60, nextStopLap: 20, boxToRepair: true })).toBe("box-to-repair");
  });
});
