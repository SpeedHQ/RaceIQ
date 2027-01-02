import { bindEarlierLaps, bindSessionLaps } from "../../../../src/runtime/race-engineer-laps";
import { resolveScopedLap } from "@raceiq/assistant/mastra/tools/lap-scope";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { RequestContext } from "@mastra/core/request-context";
import { allowReferenceLap, bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { getCornerCoachingTool, selectCornerActionTool } from "@raceiq/assistant/mastra/tools/corner-coaching";
import { bindSegmentGaps, getSegmentGapsTool } from "@raceiq/assistant/mastra/tools/segment-gaps";
import { listSessionLapsTool } from "@raceiq/assistant/mastra/tools/session-laps";
import { cornerPassJob } from "@raceiq/assistant/ai/corner-passes";
import { CHAT_TURN_MESSAGES_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete, cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { packet } from "@raceiq/telemetry-core/test-support/telemetry/resolver";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { TOOL_WIDGET_SCHEMAS } from "@raceiq/shared/integrations/ai/tool-widgets";
import { initServerGameAdapters } from "../../../../src/games/init";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { bindCornerCoaching } from "../../../../src/ai/corner-coaching";
import { cornerCoachingJob } from "../../../../src/ai/corner-coaching-analysis";
import { resolveLapSegments } from "../../../../src/tracks/corner-resolution";
import { compareCornerAcrossLapsTool } from "../../../../src/mastra/tools/compare-corner";

initGameAdapters();
initServerGameAdapters();

beforeAll(() => runWorkerJobsInline([cornerCoachingJob, cornerPassJob]));
afterAll(() => runWorkerJobsInline(null));

type Lookup = { available: boolean; reason?: string; targetLap?: number; corners?: { name: string }[] };

async function recordedLaps(lapNumbers: number[], trackId = "4", lapTimes: number[] = []) {
  const session = await insertSession("10", trackId, "acc");
  const ids = await Promise.all(lapNumbers.map((n, index) => insertLap(session, n, lapTimes[index] ?? 90, true, null, 0, null, null, null, null, null)));
  for (const id of ids) cacheSet(id, [packet("acc", { DistanceTraveled: 0 }), packet("acc", { DistanceTraveled: 1000 })]);
  const laps = await Promise.all(ids.map(async id => (await getLapById(id))!));
  return { laps, cleanup: async () => { for (const id of ids) cacheDelete(id); await deleteSession(session); } };
}

function coachingContext(lapIds: number[], text: string) {
  const context = bindLapScope(new RequestContext(), lapIds, "acc");
  context.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", content: text }]);
  return context;
}

test("a lap number in the request never overrides the model's scoped lap", async () => {
  const { laps, cleanup } = await recordedLaps([3, 4]);
  try {
    const scoped = coachingContext(laps.map(lap => lap.id), "Where should I brake on lap 5?");
    bindCornerCoaching(scoped, { branchLaps: laps });
    const [explicit] = await getCornerCoachingTool.execute!({ lapId: laps[0].id, kinds: ["brake"] }, { requestContext: scoped }) as Lookup[];
    expect(explicit).toMatchObject({ available: true, targetLap: 3 });
    const single = coachingContext([laps[0].id], "Where should I brake on lap 5?");
    bindCornerCoaching(single, { branchLaps: [laps[0]] });
    const [omitted] = await getCornerCoachingTool.execute!({ kinds: ["brake"] }, { requestContext: single }) as Lookup[];
    expect(omitted).toMatchObject({ available: false, reason: expect.stringContaining("Requested lap number unavailable") });
  } finally {
    await cleanup();
  }
});

test("lap chat coaches a sibling session lap when asked, and the current lap by default", async () => {
  const { laps, cleanup } = await recordedLaps([3, 4]);
  try {
    const context = coachingContext([laps[0].id], "Where should I brake on lap 4?");
    allowReferenceLap(context, laps[1].id);
    bindCornerCoaching(context, { lap: laps[0], sessionLaps: laps });
    const [sibling] = await getCornerCoachingTool.execute!({ lapId: laps[1].id, kinds: ["brake"] }, { requestContext: context }) as Lookup[];
    expect(sibling).toMatchObject({ available: true, targetLap: 4 });
    const [current] = await getCornerCoachingTool.execute!({ kinds: ["brake"] }, { requestContext: context }) as Lookup[];
    expect(current).toMatchObject({ available: true, targetLap: 3 });
  } finally {
    await cleanup();
  }
});

test("a named corner selects only that whole corner token", async () => {
  const { laps: [lap], cleanup } = await recordedLaps([1], "25");
  try {
    const read = async (text: string) => {
      const context = coachingContext([lap.id], text);
      bindCornerCoaching(context, { lap, sessionLaps: [lap] });
      const [result] = await getCornerCoachingTool.execute!({ kinds: ["brake"] }, { requestContext: context }) as Lookup[];
      return result.corners?.map(corner => corner.name);
    };
    expect(await read("Where should I brake later?")).toEqual(expect.arrayContaining(["T1", "T10", "T11"]));
    expect(await read("Should I brake later at T11?")).toEqual(["T11"]);
    expect(await read("Should I brake later at t1?")).toEqual(["T1"]);
  } finally {
    await cleanup();
  }
});

const LAP_METRES = 4000;

function brakingLap(lapSeconds: number, brakeOnMetre: number) {
  return Array.from({ length: LAP_METRES + 1 }, (_, metre) => {
    const seconds = (metre / LAP_METRES) * lapSeconds;
    return packet("acc", {
      DistanceTraveled: metre, CurrentLap: seconds, TimestampMS: seconds * 1000, PositionX: 0, PositionZ: 0, Speed: LAP_METRES / lapSeconds,
      Brake: metre >= brakeOnMetre && metre < brakeOnMetre + 10 ? 200 : 0,
    });
  });
}

test("coaching and segment gap results carry what their chat cards draw", async () => {
  const { laps, cleanup } = await recordedLaps([3, 4], "4", [90, 88]);
  try {
    const corners = (await resolveLapSegments("4", "acc")).filter((segment) => segment.type === "corner");
    const longest = corners.reduce((best, corner) => corner.endFrac - corner.startFrac > best.endFrac - best.startFrac ? corner : best);
    const cornerStart = Math.ceil(longest.startFrac * LAP_METRES);
    cacheSet(laps[0].id, brakingLap(90, cornerStart + 5));
    cacheSet(laps[1].id, brakingLap(88, cornerStart + 12));
    const target = (await getLapById(laps[0].id))!;
    const context = coachingContext([target.id], "Where should I brake on lap 3?");
    bindCornerCoaching(context, { lap: target, sessionLaps: laps });
    const execution = { requestContext: context };

    const [lookup] = await getCornerCoachingTool.execute!({ kinds: ["brake"] }, execution) as { corners: { evidenceId: string; actionId: string | null }[] }[];
    const { evidenceId, actionId } = lookup.corners.find((corner) => corner.actionId !== null)!;
    const [selected] = TOOL_WIDGET_SCHEMAS.select_corner_action.parse(await selectCornerActionTool.execute!({ actions: [{ evidenceId, actionId }] }, execution));
    expect(selected.instruction).toMatchObject({ measurement: "first-brake-application", directionToTryOnTarget: "later", metres: 7, targetLap: 3, referenceLap: 4 });
    const instruction = selected.instruction!;
    if (instruction.measurement !== "first-brake-application") throw new Error("Expected a brake instruction");
    expect(instruction.testBrakeOnDistanceM - instruction.targetLapDistanceM).toBe(7);

    bindSegmentGaps(context, async () => target, resolveLapSegments);
    const gaps = TOOL_WIDGET_SCHEMAS.get_segment_gaps.parse(await getSegmentGapsTool.execute!({}, execution));
    expect(gaps).toMatchObject({ targetLap: 3, referenceLap: 4, practiceComparison: false });
    const measured = gaps.segments.flatMap(({ targetMinusReferenceSeconds: seconds }) => seconds ?? []);
    expect(measured.length).toBeGreaterThan(0);
    expect(measured.every((seconds) => seconds > 0)).toBe(true);
  } finally {
    await cleanup();
  }
});

test("the live engineer reads the saved laps of its session and no others", async () => {
  const live = await recordedLaps([3, 4], "4", [90, 88]);
  const other = await recordedLaps([1], "4", [85]);
  try {
    cacheSet(live.laps[0].id, brakingLap(90, 1_000));
    cacheSet(live.laps[1].id, brakingLap(88, 1_010));
    const context = new RequestContext();
    const { id, sessionId } = live.laps[1];
    expect(await bindSessionLaps(context, { gameId: "acc", sessionId }, "Where do I lose time?", 0)).toEqual([
      { lapId: live.laps[0].id, lap: 3, timeS: 90, valid: true },
      { lapId: id, lap: 4, timeS: 88, valid: true },
    ]);
    expect(resolveScopedLap(context)).toBe(id);
    expect(resolveScopedLap(context, live.laps[0].id)).toBe(live.laps[0].id);
    expect(() => resolveScopedLap(context, other.laps[0].id)).toThrow("outside this request");
    const execution = { requestContext: context };
    const coaching = JSON.stringify(await getCornerCoachingTool.execute!({ kinds: ["brake"] }, execution));
    expect(coaching).toContain('"targetLap":4');
    expect(await getSegmentGapsTool.execute!({}, execution)).toHaveProperty("targetLap", 4);
  } finally {
    await live.cleanup();
    await other.cleanup();
  }
});

test("after a restart every lap tool of the live engineer counts as the game does", async () => {
  const { laps, cleanup } = await recordedLaps([1, 2, 3, 4], "4", [90, 86, 89, 88]);
  try {
    for (const [index, lap] of laps.entries()) cacheSet(lap.id, brakingLap([90, 86, 89, 88][index], 1_000));
    const [before, , first, second] = laps;
    const context = new RequestContext();
    expect(await bindSessionLaps(context, { gameId: "acc", sessionId: first.sessionId }, "Where should I brake on lap 1?", 2)).toEqual([
      { lapId: first.id, lap: 1, timeS: 89, valid: true },
      { lapId: second.id, lap: 2, timeS: 88, valid: true },
    ]);
    const execution = { requestContext: context };
    expect(() => resolveScopedLap(context, before.id)).toThrow("outside this request");

    const [coaching] = await getCornerCoachingTool.execute!({ kinds: ["brake"] }, execution) as { targetLap: number; corners: { evidenceId: string; referenceLap: number | null }[] }[];
    expect(coaching.targetLap).toBe(1);
    expect(coaching.corners.length).toBeGreaterThan(0);
    expect(coaching.corners.every(({ evidenceId }) => evidenceId.startsWith(`corner:${first.id}:`))).toBe(true);
    expect(new Set(coaching.corners.flatMap(({ referenceLap }) => referenceLap ?? []))).toEqual(new Set([2]));

    expect(await getSegmentGapsTool.execute!({}, execution)).toMatchObject({ targetLap: 2, referenceLap: 1, referenceLapId: first.id });
    expect(await listSessionLapsTool.execute!({}, execution)).toMatchObject({ laps: [{ lapId: first.id, lapNumber: 1 }, { lapId: second.id, lapNumber: 2, current: true }] });
    const compared = await compareCornerAcrossLapsTool.execute!({ corner: 1, lapIds: [first.id, second.id] }, execution) as { rows: unknown[][] };
    expect(compared.rows.map(([lapId, lapNumber]) => [lapId, lapNumber])).toEqual([[first.id, 1], [second.id, 2]]);

    const chat = { requestContext: coachingContext([second.id], "How was lap 2?") };
    const listed = await listSessionLapsTool.execute!({}, chat) as { laps: { lapNumber: number }[] };
    expect(listed.laps.map(({ lapNumber }) => lapNumber)).toEqual([1, 2, 3, 4]);
  } finally {
    await cleanup();
  }
});

test("on the first lap of a session the live engineer knows the laps of earlier sessions with the same car and track", async () => {
  const earlier = await recordedLaps([1, 2], "4", [85, 84]);
  const elsewhere = await recordedLaps([1], "5", [70]);
  try {
    const context = new RequestContext();
    const live = { gameId: "acc" as const, sessionId: -1, carId: earlier.laps[0].carId, trackId: "4" };
    expect(await bindSessionLaps(context, live, "What is my fastest lap of all time?", 0)).toEqual([]);
    expect(await bindEarlierLaps(context, live)).toMatchObject({ bestValid: { lapId: earlier.laps[1].id, timeS: 84, thisSession: false }, fastest: { timeS: 84 } });
    expect(resolveScopedLap(context, earlier.laps[0].id)).toBe(earlier.laps[0].id);
    expect(() => resolveScopedLap(context, elsewhere.laps[0].id)).toThrow();
  } finally {
    await earlier.cleanup();
    await elsewhere.cleanup();
  }
});

test("a live session without saved laps offers none", async () => {
  const context = new RequestContext();
  expect(await bindSessionLaps(context, { gameId: "acc", sessionId: -1 }, "How am I doing?", 0)).toEqual([]);
  expect(() => resolveScopedLap(context)).toThrow("No laps available");
});
