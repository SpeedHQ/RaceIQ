import { expect, test } from "bun:test";
import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { CornerZone } from "@raceiq/analysis-core/racing/laps/corner-loss";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { averageGap, consistencyLaps, countedLaps, sessionGaps } from "../../ui/consistency/gap-model";
import { loadSessionTraces } from "../../ui/consistency/session-traces";
import { alignedLaps, lapMeta } from "../support/review-page";

const ZONES: CornerZone[] = [
  { index: 0, label: "T1", distanceStart: 0.1, distanceEnd: 0.3 },
  { index: 1, label: "T2", distanceStart: 0.4, distanceEnd: 0.6 },
  { index: 2, label: "T3", distanceStart: 0.7, distanceEnd: 0.9 },
];
const BEST_TIME = 91;

/** A lap that loses these seconds in T1, T2 and T3 to a lap of 91 s. */
interface DrivenLap { meta: LapMeta; losses: [number, number, number]; unrecorded?: number }
function driven(id: number, losses: DrivenLap["losses"], { unrecorded = 0, ...extra }: Partial<LapMeta> & { unrecorded?: number } = {}): DrivenLap {
  return { losses, unrecorded, meta: lapMeta(id, { lapTime: BEST_TIME + losses[0] + losses[1] + losses[2] + unrecorded, ...extra }) };
}

const fetchFrom = (laps: readonly DrivenLap[]) => async (...ids: number[]): Promise<AlignedLapSet> => {
  const chosen = ids.map((id) => laps.find(({ meta }) => meta.id === id)!);
  const set = alignedLaps(chosen.map(({ meta }) => meta));
  return { ...set, laps: set.laps.map((lap, i) => {
    const [t1, t2, t3] = chosen[i]!.losses;
    return { ...lap, elapsedTimeS: lap.elapsedTimeS.map((_, index) => (index * BEST_TIME) / 10 + (index >= 2 ? t1 : 0) + (index >= 5 ? t2 : 0) + (index >= 9 ? t3 : 0)) };
  }) };
};

async function load(laps: readonly DrivenLap[]) {
  const metas = laps.map(({ meta }) => meta);
  const { valid, paceIds } = consistencyLaps(metas, metas[0]!);
  const traces = await loadSessionTraces(valid, fetchFrom(laps));
  return { traces, counted: countedLaps(traces, paceIds) };
}

const rounded = (values: readonly number[]) => values.map((value) => Number(value.toFixed(2)) + 0);
const LAPS = [driven(101, [0, 0, 0]), driven(102, [-0.2, 0.8, 0.4]), driven(103, [0.2, -0.1, 1.9])];

test("the corner gaps of a lap add up to its official lap time gap, against either reference", async () => {
  const { traces, counted } = await load(LAPS);
  for (const against of ["best", "theoretical"] as const) {
    const { reference, laps } = sessionGaps({ traces, counted, zones: ZONES, against });
    for (const { trace, loss } of laps) expect(loss.corners.reduce((sum, { lossS }) => sum + lossS, 0)).toBeCloseTo(trace.lapTime - reference.lapTime, 3);
  }
});

test("a gap to the official time under half a second is spread over the lap, a larger one stays apart", async () => {
  const { traces, counted } = await load([driven(101, [0, 0, 0]), driven(102, [0, 1, 0], { unrecorded: 0.1 }), driven(103, [0, 1, 0], { unrecorded: 2 })]);
  const { laps } = sessionGaps({ traces, counted, zones: ZONES, against: "best" });
  expect(rounded(laps.map(({ loss }) => loss.gapS))).toEqual([1.1, 1]);
  expect(rounded(laps.map(({ loss }) => loss.unrecordedS))).toEqual([0, 2]);
});

test("the theoretical best takes every corner from the lap that was fastest there", async () => {
  const { traces, counted } = await load(LAPS);
  const { reference, setBy, laps } = sessionGaps({ traces, counted, zones: ZONES, against: "theoretical" });
  expect(setBy.map(({ lapId }) => lapId)).toEqual([102, 103, 101]);
  expect(reference.lapTime).toBeCloseTo(BEST_TIME - 0.3, 3);
  expect(laps.map(({ trace, loss }) => [trace.lapId, ...rounded(loss.corners.map(({ lossS }) => lossS))])).toEqual([[101, 0.2, 0.1, 0], [102, 0, 0.9, 0.4], [103, 0.4, 0, 1.9]]);
});

test("a lap with unrecorded time sets no corner of the theoretical best", async () => {
  const { traces, counted } = await load([driven(101, [0, 0, 0]), driven(102, [-3, 0, 0], { unrecorded: 4 }), driven(103, [0.1, 0.1, 0.1])]);
  expect(sessionGaps({ traces, counted, zones: ZONES, against: "theoretical" }).reference.lapTime).toBeCloseTo(BEST_TIME, 3);
});

test("the average leaves out the best lap, laps over 107% and pit laps, which can still be chosen", async () => {
  const { traces, counted } = await load([...LAPS, driven(104, [3, 3, 3]), driven(105, [0, 0, 3], { classification: "out_lap" })]);
  const gaps = sessionGaps({ traces, counted, zones: ZONES, against: "best" });
  expect(gaps.laps.map(({ trace }) => trace.lapId)).toEqual([102, 103, 104, 105]);
  expect(gaps.averaged.map(({ trace }) => trace.lapId)).toEqual([102, 103]);
  const { trace, loss } = averageGap(traces, gaps, ZONES);
  expect(trace.lapTime).toBeCloseTo(BEST_TIME + 1.5, 3);
  expect(rounded(loss.corners.map(({ lossS }) => lossS))).toEqual([0, 0.35, 1.15]);
});

test("invalid laps and laps of another route are not compared", () => {
  const route = (routeId: string) => ({ freeRoamRun: { routeId } as LapMeta["freeRoamRun"] });
  const laps = [lapMeta(101, { isValid: false, ...route("a") }), lapMeta(102, route("b")), lapMeta(103, route("a")), lapMeta(104, route("a"))];
  expect(consistencyLaps(laps, laps[3]!).valid.map(({ id }) => id)).toEqual([103, 104]);
});

test("without corners a lap still has its gap over the whole lap", async () => {
  const { traces, counted } = await load(LAPS);
  const { laps } = sessionGaps({ traces, counted, zones: [], against: "best" });
  expect(laps.map(({ loss }) => [loss.corners.length, ...rounded([loss.gapS])])).toEqual([[0, 1], [0, 2]]);
});

test("a broken recording costs that lap only, and the next lap becomes the reference when the best one is broken", async () => {
  const metas = LAPS.map(({ meta }) => meta);
  const broken = (brokenId: number) => async (...ids: [number, number]) => {
    if (ids.includes(brokenId)) throw Object.assign(new Error("gone"), { status: 404 });
    return fetchFrom(LAPS)(...ids);
  };
  expect((await loadSessionTraces(metas, broken(102))).laps.map(({ lapId }) => lapId)).toEqual([101, 103]);
  expect((await loadSessionTraces(metas, broken(101))).laps.map(({ lapId }) => lapId)).toEqual([102, 103]);
});
