import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { TREE_KINDS } from "@raceiq/backend-core/ai/tune-cause-catalog";
import { _telemetryCacheForTest } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { db } from "@raceiq/db";
import { laps } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { LapCauseTrees, SymptomCauseTree } from "@raceiq/shared/racing/tuning/causes";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import { installWorkerPool, runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { lapCausesJob } from "../../../src/ai/lap-causes-analysis";
import { initServerGameAdapters } from "../../../src/games/init";
import { tuneChatRoutes } from "../../../src/routes/tune-chat-routes";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { multiplySlicedLaps } from "../../support/session-capture/multiply-sliced-laps";
import { prepareCapture } from "../../support/session-capture/prepared-captures";
import type { RecordedCapture } from "../../support/session-capture/record-capture";

type Causes = Extract<LapCauseTrees, { available: true }>;

const MINUTES = 60_000;

let capture: RecordedCapture;
let recorded: number;
/** Five laps of one stint, so the first and last can be compared. */
let stint: number[];

async function getJson<Body>(path: string): Promise<Body> {
  const response = await tuneChatRoutes.request(path);
  expect(response.status).toBe(200);
  return await response.json() as Body;
}

async function causesOf(lapId: number): Promise<Causes> {
  const causes = await getJson<LapCauseTrees>(`/api/laps/${lapId}/causes`);
  if (!causes.available) throw new Error(`Lap ${lapId} has too little telemetry`);
  return causes;
}

const measured = (trees: readonly SymptomCauseTree[]) => new Set(trees.flatMap(({ causes }) => causes.flatMap(({ evidence }) => evidence.map(({ id }) => id))));
const skipped = (trees: readonly SymptomCauseTree[]) => trees.flatMap(({ undecidedBy }) => undecidedBy);

function expectSoundTree({ causes, verdict, undecidedBy }: SymptomCauseTree): void {
  expect(causes.length).toBeGreaterThan(0);
  const [best, next] = causes;
  if (verdict === "ranked") {
    expect(best!.score - next!.score).toBeGreaterThanOrEqual(2);
    expect(causes.map(({ score }) => score)).toEqual(causes.map(({ score }) => score).toSorted((a, b) => b - a));
  } else {
    expect(undecidedBy.length).toBeGreaterThan(0);
  }
  for (const { category, change, evidence, score } of causes) {
    const count = (wanted: string) => evidence.filter(({ effect }) => effect === wanted).length;
    expect(score).toBe(2 * (count("supports") - count("contradicts")));
    for (const { value } of evidence.flatMap(({ values }) => values)) expect(Number.isFinite(value)).toBe(true);
    if (category === "driver") {
      expect(change).toBeUndefined();
      continue;
    }
    expect(change!.intent === null).toBe(change!.noIntentReason !== null);
    if (change!.component !== null) expect(change!.sideEffects.length).toBeGreaterThan(0);
  }
}

beforeAll(async () => {
  initGameAdapters();
  initServerGameAdapters();
  capture = await prepareCapture("acc-2026-04-23T16-42-16-158Z");
  const slicingPool = createBackendWorkerPool({ size: 2 });
  installWorkerPool(slicingPool);
  try {
    await runUserCompressionNow();
  } finally {
    installWorkerPool(null);
    await slicingPool.close();
  }
  runWorkerJobsInline([lapCausesJob]);
  const ids = capture.laps.map(({ lapId }) => lapId);
  const rows = await db.select({ id: laps.id, isValid: laps.isValid }).from(laps).where(inArray(laps.id, ids)).all();
  recorded = (rows.find(({ isValid }) => isValid) ?? rows[0]!).id;
  // The recording has fewer than five laps, so copies of one lap make up the stint, after a pit lap that starts it.
  const [pitLap, ...copies] = await multiplySlicedLaps(capture, [recorded], 6);
  stint = copies;
  await db.update(laps).set({ isValid: true, classification: "pace", invalidReason: null }).where(inArray(laps.id, copies)).run();
  await db.update(laps).set({ isValid: false, invalidReason: "outlap" }).where(eq(laps.id, pitLap!)).run();
}, 5 * MINUTES);

afterAll(async () => {
  runWorkerJobsInline(null);
  _telemetryCacheForTest.clear();
  await capture?.dispose();
}, MINUTES);

describe("cause trees of a recorded lap", () => {
  test("explain the lap's own issues, each in one tree", async () => {
    const focus = stint.at(-1)!;
    const issues = await getJson<TuneIssue[]>(`/api/laps/${focus}/issues`);
    const causes = await causesOf(focus);

    expect(causes).toMatchObject({ gameId: "acc", lapId: focus, stintLapIds: stint });
    expect(causes.trees.length).toBeGreaterThan(0);
    expect(new Set(causes.trees.map(({ id }) => id)).size).toBe(causes.trees.length);
    const explained = causes.trees.flatMap(({ symptomIds }) => symptomIds);
    expect(new Set(explained).size).toBe(explained.length);
    const issueIds = new Set(issues.map(({ symptomId }) => symptomId));
    for (const id of explained) expect(issueIds.has(id)).toBe(true);
    // Rear-only lockups and low pressures are issues without a tree.
    expect(issues.filter(({ kind }) => kind === "understeer" || kind === "oversteer")
      .every(({ symptomId }) => explained.includes(symptomId!))).toBe(true);
    for (const tree of causes.trees) {
      expect(TREE_KINDS).toContain(tree.kind);
      expectSoundTree(tree);
    }
  }, 2 * MINUTES);

  test("say 'not enough laps' in a short stint and never judge the entry speed there", async () => {
    await db.update(laps).set({ invalidReason: "inlap" }).where(eq(laps.id, stint[2]!)).run();
    try {
      const { trees, stintLapIds } = await causesOf(stint[0]!);
      expect(stintLapIds).toEqual(stint.slice(0, 2));
      expect(measured(trees).has("stint-spread")).toBe(false);
      expect(measured(trees).has("entry-speed")).toBe(false);
      for (const tree of trees) expectSoundTree(tree);
    } finally {
      await db.update(laps).set({ invalidReason: null }).where(eq(laps.id, stint[2]!)).run();
    }
  }, 2 * MINUTES);

  test("compare the stint when it is long enough", async () => {
    const { trees } = await causesOf(stint[0]!);
    expect(skipped(trees).filter(({ reason }) => reason === "not-enough-laps")).toEqual([]);
  }, 2 * MINUTES);

  test("still explain the lap when a compared lap cannot be read", async () => {
    const [row] = await db.select({ captureChunkId: laps.captureChunkId }).from(laps).where(eq(laps.id, stint.at(-1)!)).all();
    await db.update(laps).set({ captureChunkId: "missing" }).where(eq(laps.id, stint.at(-1)!)).run();
    _telemetryCacheForTest.clear();
    try {
      const { trees, stintLapIds } = await causesOf(stint[0]!);
      expect(stintLapIds).toEqual(stint);
      expect(trees.length).toBeGreaterThan(0);
      expect(measured(trees).has("stint-spread")).toBe(false);
      expect(measured(trees).has("entry-speed")).toBe(false);
    } finally {
      await db.update(laps).set({ captureChunkId: row!.captureChunkId }).where(eq(laps.id, stint.at(-1)!)).run();
      _telemetryCacheForTest.clear();
    }
    expect(skipped((await causesOf(stint[0]!)).trees).filter(({ reason }) => reason === "not-enough-laps")).toEqual([]);
  }, 2 * MINUTES);
});
