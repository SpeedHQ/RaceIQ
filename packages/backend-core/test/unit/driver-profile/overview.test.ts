import { describe, expect, test } from "bun:test";
import { formatTrailBrakeDetail, parseTrailBrakeDetail } from "@raceiq/analysis-core/racing/analysis/laps/insights/trail-brake-detail";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { buildDriverProfileOverview, type DriverOverviewInput, type OverviewLap, type OverviewLapScan } from "@raceiq/backend-core/driver-profile/overview";
import type { DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";

const NOW = new Date("2026-06-30T12:00:00.000Z");
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

function finding(id: string, severity: LapInsight["severity"] = "info", extra: Partial<LapInsight> = {}): LapInsight {
  return { id, category: "driving", severity, label: id, detail: "", frameIndices: [], occurrencePackets: [], ...extra };
}

function fixture(overrides: Partial<DriverOverviewInput> = {}) {
  const laps: OverviewLap[] = [];
  const scans = new Map<number, OverviewLapScan>();
  const add = (options: { days?: number; scan?: Partial<OverviewLapScan> | null; sessionId?: number; lapTime?: number; isValid?: boolean; createdAt?: string } = {}) => {
    const id = laps.length + 1;
    laps.push({
      id, sessionId: options.sessionId ?? id, carId: "car", trackId: "track",
      lapTime: options.lapTime ?? 100, isValid: options.isValid ?? true, classification: null,
      createdAt: options.createdAt ?? daysAgo(options.days ?? 1),
    });
    if (options.scan !== null) scans.set(id, { insights: [], unavailableDetectors: [], ...options.scan });
  };
  const build = () => buildDriverProfileOverview({
    gameId: "f1-2025", now: NOW,
    career: { laps: 0, drivenSeconds: 0, distanceMeters: null, distanceLaps: 0, circuits: 0, sessions: 0, pendingSessions: 0 },
    laps, scans, paceBests: [{ carId: "car", trackId: "track", lapTime: 100 }], races: [], supportsRacecraft: true,
    ...overrides,
  });
  const trait = (id: DriverTraitId) => build().traits.find((candidate) => candidate.id === id)!;
  return { add, build, trait };
}

describe("driver profile overview", () => {
  test("windows are half-open and count a boundary lap once", () => {
    const { add, trait, build } = fixture();
    add({ days: 90 });
    add({ days: 180 });
    add({ createdAt: daysAgo(0) });
    add({ createdAt: daysAgo(181) });
    expect([trait("braking").current.samples, trait("braking").previous.samples]).toEqual([1, 1]);
    expect(build().coverage.eligibleLaps).toBe(2);
  });

  test("zone-less SQLite timestamps are read as UTC", () => {
    const { add, trait } = fixture();
    add({ createdAt: daysAgo(90).replace("T", " ").slice(0, 19) });
    expect(trait("braking").current.samples).toBe(1);
  });

  test("a lap costs its worst finding only, and unavailable detectors are not clean", () => {
    const { add, trait } = fixture();
    for (let i = 0; i < 5; i++) add({ scan: { insights: [finding("tire-lockup-FL", "critical"), finding("driving-coasting", "info")] } });
    for (let i = 0; i < 5; i++) add();
    for (let i = 0; i < 7; i++) {
      add({ scan: { unavailableDetectors: ["tire-lockup", "driving-brake-traction-loss", "driving-late-braking-overshoot", "driving-coasting", "driving-brake-drag"] } });
    }
    const braking = trait("braking");
    expect(braking.current).toEqual({ score: 50, samples: 10 });
    expect(braking.topDetector).toEqual({ id: "tire-lockup-FL", label: "tire-lockup-FL", lapsAffected: 5, lapsChecked: 10 });
  });

  test("unmeasured reason separates analysable, thin and unsupported evidence", () => {
    const analysable = fixture({ supportsRacecraft: false });
    for (let i = 0; i < 4; i++) analysable.add();
    for (let i = 0; i < 6; i++) analysable.add({ scan: null });
    expect(analysable.trait("braking").unavailableReason).toBe("not-analysed");
    expect(analysable.trait("racecraft").unavailableReason).toBe("unsupported-by-game");

    const thin = fixture();
    for (let i = 0; i < 4; i++) thin.add();
    for (let i = 0; i < 5; i++) thin.add({ scan: null });
    expect(thin.trait("braking").unavailableReason).toBe("not-enough-evidence");
    expect(thin.trait("braking").current.score).toBeNull();
  });

  test("trail braking pools zones but can never be strength or next", () => {
    const { add, build, trait } = fixture();
    for (let i = 0; i < 10; i++) {
      add({ scan: { insights: [finding("driving-trail-brake", "info", { detail: formatTrailBrakeDetail({ trailZones: i === 0 ? 0 : 1, brakeZones: i === 0 ? 11 : 1 }) })] } });
    }
    expect(trait("trail-braking").current.score).toBe(45);
    const overview = build();
    expect([overview.strength, overview.next]).toEqual([null, null]);
  });

  test("strength and next break ties by trait order", () => {
    const { add, build } = fixture();
    for (let i = 0; i < 10; i++) add({ scan: { insights: [finding("tire-wear-imbalance", "warning")] } });
    expect([build().strength, build().next]).toEqual(["braking", "tyre-management"]);
  });

  test("consistency needs three sessions of three valid laps", () => {
    const { add, trait } = fixture();
    for (const sessionId of [1, 2, 3]) {
      add({ sessionId });
      add({ sessionId });
      add({ sessionId, isValid: sessionId !== 3 });
    }
    expect(trait("consistency").current).toEqual({ score: null, samples: 2 });
    add({ sessionId: 3 });
    expect(trait("consistency").current).toEqual({ score: 100, samples: 3 });
  });

  test("racecraft counts races held or gained and needs five", () => {
    const races = [3, 3, 3, 4, 1].map((finishingPosition) => ({ createdAt: daysAgo(1), finishingPosition, gridPosition: 3 }));
    expect(fixture({ races }).trait("racecraft").current).toEqual({ score: 80, samples: 5 });
    expect(fixture({ races: races.slice(1) }).trait("racecraft").current.score).toBeNull();
  });

  test("measured time loss outranks frequency, over checked laps only", () => {
    const { add, build } = fixture();
    add({ scan: { insights: [finding("driving-coasting", "info", { timeLossS: 0.1 }), finding("driving-brake-drag", "critical"), finding("driving-low-pedal-window")] } });
    add({ scan: { insights: [finding("driving-brake-drag", "critical"), finding("driving-trail-brake")] } });
    add({ scan: { unavailableDetectors: ["driving-coasting"] } });
    expect(build().faults).toEqual([
      { id: "driving-coasting", trait: "braking", lapsAffected: 1, lapsChecked: 2, medianTimeLossS: 0.1 },
      { id: "driving-brake-drag", trait: "braking", lapsAffected: 2, lapsChecked: 3, medianTimeLossS: null },
    ]);
  });

  test("weekly buckets cover both windows and pace direction needs ten laps each", () => {
    const { add, build } = fixture();
    add({ days: 179.9, lapTime: 102 });
    for (let i = 0; i < 9; i++) add({ days: 100, lapTime: 102 });
    for (let i = 0; i < 9; i++) add({ days: 1, lapTime: 101 });
    expect(build().pace.paceDirection).toBe("unavailable");
    add({ days: 1, lapTime: 101 });
    const { pace } = build();
    expect(pace).toMatchObject({ paceDeltaPct: -1, paceDirection: "improving" });
    expect(pace.weeks).toHaveLength(26);
    expect(pace.weeks.reduce((sum, week) => sum + week.paceLaps, 0)).toBe(20);
    expect(pace.weeks[0]!.paceLaps).toBe(1);
    expect(pace.weeks.at(-1)).toMatchObject({ from: daysAgo(7), paceLaps: 10, medianPacePct: 1 });
  });
});

describe("trail-brake detail", () => {
  test("round trips the stored text, including zero trailed zones", () => {
    expect(formatTrailBrakeDetail({ trailZones: 12, brakeZones: 18 })).toBe("12/18 brake zones (67%)");
    for (const ratio of [{ trailZones: 12, brakeZones: 18 }, { trailZones: 0, brakeZones: 4 }]) {
      expect(parseTrailBrakeDetail(formatTrailBrakeDetail(ratio))).toEqual(ratio);
    }
  });

  test("rejects unrecognised text and zero brake zones", () => {
    expect(parseTrailBrakeDetail("0/0 brake zones (0%)")).toBeNull();
    expect(parseTrailBrakeDetail("Trail braked in 3 corners")).toBeNull();
  });
});
