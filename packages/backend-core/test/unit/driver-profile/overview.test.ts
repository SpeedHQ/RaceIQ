import { describe, expect, test } from "bun:test";
import { formatTrailBrakeDetail, parseTrailBrakeDetail } from "@raceiq/analysis-core/racing/analysis/laps/insights/trail-brake-detail";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { ALL_DETECTOR_IDS } from "@raceiq/backend-core/driver-profile/detectors";
import { buildDriverProfileOverview, type DriverOverviewInput } from "@raceiq/backend-core/driver-profile/overview";
import { DRIVER_FINDING_IDS, type DriverFindingId, type DriverTraitFinding, type DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";

type OverviewLap = DriverOverviewInput["laps"][number];
interface OverviewLapScan {
  insights: readonly LapInsight[];
  unavailableDetectors: readonly string[];
}

const NOW = new Date("2026-06-30T12:00:00.000Z");
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

function finding(id: string, severity: LapInsight["severity"] = "info", extra: Partial<LapInsight> = {}): LapInsight {
  return { id, category: "driving", severity, label: id, detail: "", frameIndices: [], occurrencePackets: [], ...extra };
}

type CountFinding = Extract<DriverTraitFinding, { kind: "count" }>;

const race = (sessionId: number, days: number, finishingPosition: number, gridPosition = 3) => ({ sessionId, createdAt: daysAgo(days), finishingPosition, gridPosition });

function fixture(overrides: Partial<DriverOverviewInput> = {}) {
  const laps: OverviewLap[] = [];
  const scans = new Map<number, OverviewLapScan>();
  const add = (options: { days?: number; scan?: Partial<OverviewLapScan> | null; sessionId?: number; lapTime?: number; isValid?: boolean; createdAt?: string; lapNumber?: number; classification?: OverviewLap["classification"] } = {}) => {
    const id = laps.length + 1;
    laps.push({
      id, sessionId: options.sessionId ?? id, lapNumber: options.lapNumber ?? id, carId: "car", trackId: "track",
      lapTime: options.lapTime ?? 100, isValid: options.isValid ?? true, classification: options.classification ?? null,
      createdAt: options.createdAt ?? daysAgo(options.days ?? 1),
    });
    if (options.scan !== null) scans.set(id, { insights: [], unavailableDetectors: [], ...options.scan });
    return id;
  };
  const build = () => buildDriverProfileOverview({
    gameId: "f1-2025", now: NOW,
    career: { laps: 0, drivenSeconds: 0, distanceMeters: null, distanceLaps: 0, circuits: 0, sessions: 0, pendingSessions: 0 },
    laps, scans, paceBests: [{ carId: "car", trackId: "track", lapTime: 100 }], races: [], supportsRacecraft: true, unsupportedDetectors: [],
    ...overrides,
  });
  const trait = (id: DriverTraitId) => build().traits.find((candidate) => candidate.id === id)!;
  const counted = (id: DriverTraitId, findingId: DriverFindingId): CountFinding => {
    const match = trait(id).findings.find((candidate) => candidate.id === findingId);
    if (match?.kind !== "count") throw new Error(`${findingId} is not a count on ${id}`);
    return match;
  };
  return { add, build, trait, counted };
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
    const races = [3, 3, 3, 4, 1].map((finishingPosition, index) => race(index + 1, 1, finishingPosition));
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

describe("driver trait weeks", () => {
  const lastWeeks = (weeks: { score: number | null; samples: number }[]) => weeks.slice(-2).map(({ score, samples }) => ({ score, samples }));

  test("a lap trait scores a week from ten laps, and a border lap belongs to the later week", () => {
    const { add, trait } = fixture();
    for (let i = 0; i < 9; i++) add({ days: 8 });
    add({ days: 7, scan: { insights: [finding("driving-coasting", "critical")] } });
    for (let i = 0; i < 9; i++) add({ days: 1 });
    expect(lastWeeks(trait("braking").weeks)).toEqual([{ score: null, samples: 9 }, { score: 90, samples: 10 }]);
  });

  test("one session scores a consistency week, from that week's laps only", () => {
    const { add, trait } = fixture();
    for (let i = 0; i < 3; i++) add({ sessionId: 1, days: 8 });
    for (let i = 0; i < 2; i++) add({ sessionId: 1, days: 6 });
    expect(lastWeeks(trait("consistency").weeks)).toEqual([{ score: 100, samples: 1 }, { score: null, samples: 0 }]);
  });

  test("racecraft needs five races in a week", () => {
    const races = [
      ...[1, 2, 3, 4].map((sessionId) => race(sessionId, 8, 3)),
      ...[3, 3, 3, 3, 4].map((position, index) => race(index + 5, 1, position)),
    ];
    expect(lastWeeks(fixture({ races }).trait("racecraft").weeks)).toEqual([{ score: null, samples: 4 }, { score: 80, samples: 5 }]);
  });

  test("every trait lists the same weeks as pace", () => {
    const { add, build } = fixture({ supportsRacecraft: false });
    add({ days: 40 });
    const { pace, traits } = build();
    for (const trait of traits) expect(trait.weeks.map((week) => week.from)).toEqual(pace.weeks.map((week) => week.from));
  });
});

describe("driver trait findings", () => {
  test("wheels merge per lap, and each finding counts only the laps that measured it", () => {
    const { add, counted, trait } = fixture();
    add({ scan: { insights: [finding("tire-lockup-FL"), finding("tire-lockup-FR", "warning"), finding("driving-gone-detector")] } });
    add({ scan: { unavailableDetectors: ["tire-lockup"], insights: [finding("driving-coasting")] } });
    add();
    add({ scan: null });
    expect(counted("braking", "tire-lockup").current).toEqual({ affected: 1, checked: 2 });
    expect(counted("braking", "driving-coasting").current).toEqual({ affected: 1, checked: 3 });
    expect(trait("braking").findings).toHaveLength(2);
    expect(trait("braking").current.score).toBeNull();
  });

  test("score findings lead by severity, then laps; findings that prove no mistake come last", () => {
    const { add, trait } = fixture();
    for (let i = 0; i < 10; i++) {
      add({ scan: { insights: [
        finding("driving-abs-activation", "critical"),
        ...(i < 4 ? [finding("driving-over-slowing")] : []),
        ...(i < 3 ? [finding("driving-downshift-over-rev", "critical")] : []),
        ...(i < 2 ? [finding("driving-coasting")] : []),
        ...(i < 1 ? [finding("tire-lockup-RL", "warning"), finding("driving-brake-drag", "critical")] : []),
      ] } });
    }
    expect(trait("braking").findings.map(({ id, affectsScore, judged }) => [id, affectsScore, judged])).toEqual([
      ["driving-brake-drag", true, true],
      ["driving-coasting", true, true],
      ["tire-lockup", true, true],
      ["driving-downshift-over-rev", false, true],
      ["driving-abs-activation", false, false],
      ["driving-over-slowing", false, false],
    ]);
  });

  test("the previous period appears only when both periods have enough laps", () => {
    const { add, counted } = fixture();
    for (let i = 0; i < 9; i++) add({ days: 100 });
    for (let i = 0; i < 10; i++) add({ scan: { insights: i < 2 ? [finding("driving-coasting")] : [] } });
    expect(counted("braking", "driving-coasting").previous).toBeNull();
    add({ days: 100 });
    expect(counted("braking", "driving-coasting").previous).toEqual({ affected: 0, checked: 10 });
  });

  test("a finding the previous laps could not measure has no previous count", () => {
    const { add, counted } = fixture();
    for (let i = 0; i < 10; i++) add({ days: 100, scan: { unavailableDetectors: ["tire-lockup"] } });
    for (let i = 0; i < 10; i++) add({ scan: { insights: [finding("tire-lockup-FL")] } });
    expect(counted("braking", "tire-lockup").previous).toBeNull();
  });

  test("time loss is the median of the laps that measured it", () => {
    const { add, counted } = fixture();
    add({ days: 100, scan: { insights: [finding("driving-coasting", "info", { timeLossS: 9 })] } });
    add({ scan: { insights: [finding("driving-coasting", "info", { timeLossS: 0.1 }), finding("tire-lockup-FL")] } });
    add({ scan: { insights: [finding("driving-coasting", "info", { timeLossS: 0.3 })] } });
    add({ scan: { insights: [finding("driving-coasting")] } });
    expect(counted("braking", "driving-coasting").medianTimeLossS).toBe(0.2);
    expect(counted("braking", "tire-lockup").medianTimeLossS).toBeNull();
  });

  test("a pit stop starts a new stint and a missing lap still counts", () => {
    const stints = (count: number) => {
      const { add, counted } = fixture();
      for (let stint = 0; stint < count; stint++) {
        for (const position of [1, 2, 4, 5, 6, 7, 8]) {
          add({ sessionId: 1, lapNumber: stint * 9 + position, scan: { insights: position > 4 ? [finding("driving-coasting")] : [] } });
        }
        add({ sessionId: 1, lapNumber: stint * 9 + 9, classification: "pit_lap" });
      }
      return counted("braking", "driving-coasting").stint;
    };
    expect(stints(4)).toEqual({ early: { affected: 0, checked: 12 }, later: { affected: 16, checked: 16 } });
    expect(stints(3)).toBeNull();
  });

  test("the stint split needs a difference of six in a hundred", () => {
    const split = (laterAffected: number) => {
      const { add, counted } = fixture();
      let later = 0;
      for (let sessionId = 1; sessionId <= 25; sessionId++) {
        for (let lapNumber = 1; lapNumber <= 8; lapNumber++) {
          const affected = lapNumber > 4 && later++ < laterAffected;
          add({ sessionId, lapNumber, scan: { insights: affected ? [finding("driving-coasting")] : [] } });
        }
      }
      return counted("braking", "driving-coasting").stint;
    };
    expect(split(5)).toBeNull();
    expect(split(6)).toEqual({ early: { affected: 0, checked: 100 }, later: { affected: 6, checked: 100 } });
  });

  test("the example is the newest of the worst laps in the current period", () => {
    const { add, counted } = fixture();
    const lockup = (severity: LapInsight["severity"]) => ({ insights: [finding("tire-lockup-FL", severity)] });
    add({ days: 100, scan: lockup("critical") });
    const newestWorst = add({ days: 3, sessionId: 40, scan: lockup("warning") });
    add({ days: 5, scan: lockup("warning") });
    add({ days: 1, scan: lockup("info") });
    expect(counted("braking", "tire-lockup").example).toEqual({ sessionId: 40, lapId: newestWorst });
  });

  test("lost places and lap-time spread point to a session", () => {
    const { add, counted, trait } = fixture({ races: [race(71, 1, 4), race(72, 4, 8), race(73, 2, 1)] });
    for (const [sessionId, step] of [[81, 0], [82, 2], [83, 1]] as const) {
      for (let i = 0; i < 3; i++) add({ sessionId, lapTime: 100 + i * step });
    }
    expect(counted("racecraft", "score-racecraft")).toMatchObject({
      unit: "races", current: { affected: 2, checked: 3 }, previous: null, stint: null, example: { sessionId: 72, lapId: null },
    });
    expect(trait("consistency").findings).toEqual([{
      id: "score-consistency", affectsScore: true, judged: true, kind: "spread", currentS: 0.8165, previousS: null, example: { sessionId: 82, lapId: null },
    }]);
    for (const sessionId of [91, 92, 93]) for (let i = 0; i < 3; i++) add({ days: 100, sessionId, lapTime: 100 + i * 2 });
    expect(trait("consistency").findings[0]).toMatchObject({ currentS: 0.8165, previousS: 1.633 });
  });

  test("trail braking counts braking zones and invalid laps need no analysis", () => {
    const { add, counted } = fixture();
    add({ scan: { insights: [finding("driving-trail-brake", "info", { detail: formatTrailBrakeDetail({ trailZones: 2, brakeZones: 11 }) })] } });
    add({ isValid: false, scan: null });
    expect(counted("trail-braking", "score-trail-braking")).toMatchObject({ unit: "braking-zones", judged: false, current: { affected: 9, checked: 11 }, stint: null });
    expect(counted("consistency", "score-clean-laps").current).toEqual({ affected: 1, checked: 2 });
  });

  test("every finding belongs to exactly one trait", () => {
    const { add, build } = fixture({ races: [race(1, 1, 9)] });
    const detail = formatTrailBrakeDetail({ trailZones: 0, brakeZones: 4 });
    for (let i = 0; i < 3; i++) add({ sessionId: 1, lapTime: 100 + i });
    add({ isValid: false, scan: { insights: ALL_DETECTOR_IDS.map((id) => finding(id, "info", { detail })) } });
    const findings = build().traits.flatMap((trait) => trait.findings);
    expect(findings.map(({ id }) => id).sort()).toEqual([...DRIVER_FINDING_IDS].sort());
    expect(findings.filter(({ judged }) => !judged).map(({ id }) => id).sort()).toEqual([
      "driving-abs-activation", "driving-delayed-throttle-pickup", "driving-early-braking", "driving-over-slowing",
      "driving-traction-control-activation", "driving-unused-drs", "mech-ers-depletion", "score-trail-braking",
    ]);
  });
});

describe("why a driver trait has no score", () => {
  test("laps still to drive exclude the ones that wait for analysis", () => {
    const { add, trait } = fixture();
    for (let i = 0; i < 4; i++) add();
    for (let i = 0; i < 3; i++) add({ scan: null });
    expect(trait("braking")).toMatchObject({ unavailableReason: "not-enough-evidence", samplesNeeded: 3, minimum: { score: 10, week: 10 } });
    for (let i = 0; i < 3; i++) add({ scan: null });
    expect(trait("braking")).toMatchObject({ unavailableReason: "not-analysed", samplesNeeded: null });
    for (let i = 0; i < 6; i++) add();
    expect(trait("braking")).toMatchObject({ unavailableReason: null, samplesNeeded: null });
  });

  test("a trait the game cannot supply never asks for laps", () => {
    const unsupportedDetectors = ["tire-lockup", "driving-brake-traction-loss", "driving-late-braking-overshoot", "driving-coasting", "driving-brake-drag"];
    const { add, trait } = fixture({ unsupportedDetectors });
    const expected = { unavailableReason: "unsupported-by-game", samplesNeeded: null, current: { score: null, samples: 0 }, findings: [] };
    expect(trait("braking")).toMatchObject(expected);
    for (let i = 0; i < 12; i++) add({ scan: { unavailableDetectors: unsupportedDetectors, insights: [finding("driving-abs-activation")] } });
    expect(trait("braking")).toMatchObject(expected);
    expect(trait("throttle").current.score).toBe(100);
    const partly = fixture({ unsupportedDetectors: unsupportedDetectors.slice(1) });
    expect(partly.trait("braking").unavailableReason).toBe("not-enough-evidence");
  });

  test("no laps gives six traits with what each one needs and empty weeks", () => {
    const { traits } = fixture().build();
    expect(traits.map((trait) => [trait.id, trait.samplesNeeded, trait.minimum.week])).toEqual([
      ["braking", 10, 10], ["trail-braking", 10, 10], ["throttle", 10, 10], ["consistency", 3, 1], ["tyre-management", 10, 10], ["racecraft", 5, 5],
    ]);
    for (const trait of traits) {
      expect(trait.findings).toEqual([]);
      expect(trait.weeks).toHaveLength(26);
      expect(trait.weeks.every((week) => week.score === null && week.samples === 0)).toBe(true);
    }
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
