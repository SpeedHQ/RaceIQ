import { describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { ReplaySession, SpectateLap, SpectateSample, SpectateSegment } from "@raceiq/lap-replay-contracts";
import { analyticsWindows } from "../../ui/spectate-analytics";
import { availableAnalyticsWidgets, availableDockWidgets, dockPresetsForGame, dockWidgetPanelId } from "../../ui/dock-widgets/catalog";
import { evenEdges, plotPoints, segmentOffset, segmentSamples, timeHistogram } from "../../ui/dock-widgets/segment-data";
import { buildLapReadings, liveReading, runningWindowStats } from "../../ui/dock-widgets/readings";

initGameAdapters();
const G = 9.80665;

function speedAt(i: number) {
  if (i < 30) return 50;
  if (i < 60) return 50 - (i - 30);
  if (i < 70) return 20;
  return 20 + (i - 69) * 0.5;
}

function sample(i: number): SpectateSample {
  const brake = i >= 30 && i < 40 ? 230 : i >= 40 && i < 60 ? 230 * (1 - (i - 40) / 20) : 0;
  const throttle = i < 30 ? 255 : i < 70 ? 0 : i < 90 ? 128 : 255;
  const gear = i < 50 ? 4 : i < 80 ? 3 : i < 120 ? 4 : 5;
  const deployed = i < 90 ? 0 : i < 100 ? (i - 89) * 1000 : (i - 99) * 1000;
  return {
    time: i * 0.1 + (i >= 200 ? 5 : 0),
    distance: i,
    run: i >= 200 ? 1 : 0,
    values: {
      "motion.speed": speedAt(i),
      "inputs.brake": brake,
      "inputs.accel": throttle,
      "inputs.gear": gear,
      "engine.current-engine-rpm": i === 79 ? 6000 : i === 119 ? 7900 : 5000,
      "engine.engine-max-rpm": 8000,
      "motion.acceleration-x": i >= 60 && i < 70 ? -1.5 * G : 0,
      "motion.acceleration-z": i >= 30 && i < 60 ? -G : 0,
      "motion.angular-velocity-y": 0,
      "tires.tire-slip-ratio": i >= 32 && i <= 34 ? [-0.2, 0, 0, 0] : i >= 90 && i <= 91 ? [0, 0, 0.3, 0.3] : [0, 0, 0, 0],
      "brakes.brake-bias": 56,
      "fuel.ers-deployed": deployed,
      "tire.temperature.surface.representative": [90, 90, 80, 80],
      "tire.temperature.surface.inner": [95, 95, 85, 85],
      "tire.temperature.surface.outer": [85, 85, 75, 75],
    },
  };
}

const samples = Array.from({ length: 300 }, (_, i) => sample(i));
const lap = { samples, duration: samples.at(-1)!.time, distance: 300, trackLengthM: 300, hasProgress: true, replay: {} } as unknown as SpectateLap;
const segments: SpectateSegment[] = [
  { name: "T1", type: "corner", startFrac: 0, endFrac: 0.5 },
  { name: "Straight", type: "straight", startFrac: 0.5, endFrac: 1 },
];

describe("dock widget readings", () => {
  const analytics = buildLapReadings(lap, analyticsWindows(300, segments), "ams2");

  test("running stats at the section end equal section stats and grow with the cursor", () => {
    expect(runningWindowStats(analytics, 0, 149.9)).toEqual(analytics.stats[0]!);
    const at = (d: number) => runningWindowStats(analytics, 0, d)!;
    expect(at(20).braking).toBeNull();
    expect(at(45).braking!.point).toBe(30);
    expect(at(45).braking!.peak).toBeCloseTo(230 / 255);
    let shifts = 0, peakG = 0, time = 0;
    for (let d = 0; d < 150; d += 5) {
      const stats = at(d);
      expect(stats.shifts?.count ?? 0).toBeGreaterThanOrEqual(shifts);
      expect(stats.grip?.peakG ?? 0).toBeGreaterThanOrEqual(peakG);
      expect(stats.time ?? 0).toBeGreaterThanOrEqual(time);
      shifts = stats.shifts?.count ?? 0; peakG = stats.grip?.peakG ?? 0; time = stats.time ?? 0;
    }
    expect(at(65).time).not.toBeCloseTo(analytics.stats[0]!.time!);
    expect(at(65).apex).toEqual({ speed: 20, at: 60 });
    expect(at(45)).toBe(at(45));
  });

  test("running stats follow wrapping sections from their start", () => {
    const wrapping = buildLapReadings(lap, analyticsWindows(300, [{ name: "Final", type: "corner", startFrac: 0.9, endFrac: 0.05 }]), "ams2");
    expect(runningWindowStats(wrapping, 0, 14.9)!.time).toBeCloseTo(wrapping.stats[0]!.time! - 0.1 * 0, 1);
    expect(runningWindowStats(wrapping, 0, 275)!.time).toBeLessThan(wrapping.stats[0]!.time!);
  });

  test("undefined outside a section", () => {
    expect(runningWindowStats(analytics, -1, 10)).toBeUndefined();
  });

  test("live reading takes the nearest sample's values", () => {
    const reading = liveReading(analytics, 0, 35.2);
    expect(reading.brake).toBeCloseTo(230 / 255);
    expect(reading.throttle).toBe(0);
    expect(reading.gear).toBe(4);
    expect(reading.speed).toBe(speedAt(35));
    expect(reading.rpmFraction).toBeCloseTo(5000 / 8000);
    expect(reading.combinedG).toBeCloseTo(1);
    expect(liveReading(analytics, 0, 33).slip).toEqual([-0.2, 0, 0, 0]);
    expect(reading.tireFront).toBe(90);
    expect(reading.tireRear).toBe(80);
    expect(liveReading(analytics, 0, 10).coasting).toBe(false);
    expect(liveReading(analytics, 0, 65).balance).toBe("understeer");
    expect(liveReading(analytics, 0, 20).phase).toBe("entry");
    expect(liveReading(analytics, 0, 65).phase).toBe("mid");
    expect(liveReading(analytics, 0, 140).phase).toBe("exit");
    expect(liveReading(analytics, 0, 95).ersMode).toBe("deploy");
    expect(liveReading(analytics, 0, 20).ersMode).toBe("idle");
  });

  test("distance to brake point and apex flips sign once passed", () => {
    expect(liveReading(analytics, 0, 20).toBrakePoint).toBe(10);
    expect(liveReading(analytics, 0, 40).toBrakePoint).toBe(-10);
    expect(liveReading(analytics, 0, 50).toApex).toBe(10);
    expect(liveReading(analytics, 0, 70).toApex).toBe(-10);
    expect(liveReading(analytics, -1, 200).phase).toBeNull();
  });

  test("missing channels and missing distance are null", () => {
    const bare = { ...lap, samples: samples.map((s) => ({ ...s, values: { "motion.speed": s.values["motion.speed"] } })) } as SpectateLap;
    const reading = liveReading(buildLapReadings(bare, analyticsWindows(300, segments), "ams2"), 0, 35);
    expect(reading.speed).toBe(speedAt(35));
    expect({ ...reading, speed: null, phase: null, toApex: null }).toEqual({ ...liveReading(analytics, 0, null), speed: null, phase: null, toApex: null });
    expect(Object.values(liveReading(analytics, 0, null)).every((value) => value === null)).toBe(true);
  });
});

describe("availableAnalyticsWidgets", () => {
  const without = (...channels: string[]): SpectateLap => ({
    ...lap,
    samples: samples.map((s) => ({ ...s, values: Object.fromEntries(Object.entries(s.values).filter(([key]) => !channels.includes(key))) })),
  });
  const pair = (a: SpectateLap, b: SpectateLap | null = null): ReplaySession => ({
    gameId: "ams2",
    a,
    b,
    comparison: {
      lapA: { id: 1 },
      lapB: b ? { id: 2 } : null,
      ...(b ? { traces: { distance: [0, 1] }, timeDelta: [0, 0.1] } : {}),
    },
  } as unknown as ReplaySession);

  test("single lap with every channel offers everything but delta", () => {
    const widgets = availableAnalyticsWidgets(pair(lap));
    expect(widgets.has("delta")).toBe(false);
    expect(["grip", "braking", "throttle", "phases", "apex", "coasting", "shifts", "slip", "ers", "tires"].filter((w) => !widgets.has(w as never))).toEqual([]);
  });
  test("a pair with time delta offers delta", () => {
    expect(availableAnalyticsWidgets(pair(lap, lap)).has("delta")).toBe(true);
  });
  test("lap without ERS channels hides ers only", () => {
    const widgets = availableAnalyticsWidgets(pair(without("fuel.ers-deployed")));
    expect(widgets.has("ers")).toBe(false);
    expect(widgets.has("slip")).toBe(true);
  });
  test("lap without slip hides slip", () => {
    expect(availableAnalyticsWidgets(pair(without("tires.tire-slip-ratio"))).has("slip")).toBe(false);
  });
  test("a channel recorded on lap B alone counts", () => {
    const a = without("fuel.ers-deployed");
    expect(availableAnalyticsWidgets(pair(a, lap)).has("ers")).toBe(true);
  });
  test("missing brake hides braking, phases and coasting", () => {
    const widgets = availableAnalyticsWidgets(pair(without("inputs.brake")));
    for (const hidden of ["braking", "phases", "coasting"] as const) expect(widgets.has(hidden)).toBe(false);
    expect(widgets.has("throttle")).toBe(true);
  });

  test("dock widgets follow recorded channels; plots need both axes", () => {
    const widgets = availableDockWidgets(pair(lap));
    for (const shown of ["live:chassis", "live:g-circle", "live:inputs", "live:engine", "live:tires", "live:wheel-slip", "plots:gg", "plots:rpm-speed", "plots:brake-longitudinal", "traces:traces", "traces:histograms", "stats:braking"] as const) expect(widgets.has(shown)).toBe(true);
    for (const hidden of ["live:suspension", "plots:steer-lateral", "plots:slip-lateral", "stats:delta"] as const) expect(widgets.has(hidden)).toBe(false);
    const flat = availableDockWidgets(pair(without("motion.acceleration-x")));
    for (const hidden of ["live:g-circle", "plots:gg"] as const) expect(flat.has(hidden)).toBe(false);
    expect(flat.has("plots:brake-longitudinal")).toBe(true);
  });
});

describe("dock pages and ids", () => {
  test("every game opens on Basics; F1 adds Hybrid", () => {
    expect(dockPresetsForGame("ams2").map((preset) => preset.id)).toEqual(["basics", "current", "segment", "corners", "car", "braking", "traction"]);
    expect(dockPresetsForGame("f1-2025").map((preset) => preset.id)).toEqual(["basics", "current", "segment", "corners", "car", "braking", "traction", "hybrid"]);
  });
  test("section stats keep their saved panel ids", () => {
    expect(dockWidgetPanelId("spectate", "stats:braking")).toBe("spectate-analytics-braking");
    expect(dockWidgetPanelId("replay", "live:g-circle")).toBe("replay-live-g-circle");
    expect(dockWidgetPanelId("spectate", "plots:gg")).toBe("spectate-segment-gg");
  });
});

describe("segment data", () => {
  const windows = analyticsWindows(300, segments);
  const [t1, straight] = segmentSamples(lap, windows);

  test("each segment holds only its own samples", () => {
    expect(t1!.map((s) => s.distance)).toEqual(Array.from({ length: 150 }, (_, i) => i));
    expect(straight![0]!.distance).toBe(150);
    expect(plotPoints(t1!, "gg").length).toBe(150);
    expect(plotPoints(t1!, "gg")).toBe(plotPoints(t1!, "gg"));
  });

  test("histogram weights samples by time spent", () => {
    const shares = timeHistogram(t1!, (values) => values["inputs.accel"] as number, evenEdges(0, 255, 10));
    expect(shares[9]).toBeCloseTo(90 / 150);
    expect(shares[0]).toBeCloseTo(40 / 150);
    expect(shares[5]).toBeCloseTo(20 / 150);
    expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1);
  });

  test("a recording gap adds no time", () => {
    expect(timeHistogram(samples.slice(199, 201), () => 1, [0, 2])).toEqual([0]);
    expect(timeHistogram(samples.slice(195, 205), () => 1, [0, 2])).toEqual([1]);
  });

  test("offsets wrap across the lap line", () => {
    const wrapping = { name: "S/F", start: 280, end: 20, length: 300 };
    expect(segmentOffset(wrapping, 0, 290)).toBe(10);
    expect(segmentOffset(wrapping, 0, 5)).toBe(25);
  });
});
