import { afterAll, beforeAll, expect, test } from "bun:test";
import { RequestContext } from "@mastra/core/request-context";
import { allowReferenceLap, bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { getCornerCoachingTool } from "@raceiq/assistant/mastra/tools/corner-coaching";
import { CHAT_TURN_MESSAGES_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete, cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { packet } from "@raceiq/telemetry-core/test-support/telemetry/resolver";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../../src/games/init";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { bindCornerCoaching } from "../../../../src/ai/corner-coaching";
import { cornerCoachingJob } from "../../../../src/ai/corner-coaching-analysis";

initGameAdapters();
initServerGameAdapters();

beforeAll(() => runWorkerJobsInline([cornerCoachingJob]));
afterAll(() => runWorkerJobsInline(null));

type Lookup = { available: boolean; reason?: string; targetLap?: number; corners?: { name: string }[] };

async function recordedLaps(lapNumbers: number[], trackId = "4") {
  const session = await insertSession("10", trackId, "acc");
  const ids = await Promise.all(lapNumbers.map(n => insertLap(session, n, 90, true, null, 0, null, null, null, null, null)));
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
