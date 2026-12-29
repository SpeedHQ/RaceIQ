import { expect, test } from "bun:test";
import type { LiveEngineerSessionReplayV1 } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import { ENGINEER_REPLAY_PRESETS } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import { initServerGameAdapters } from "../../../src/games/init";
import { liveEngineerReplayRoutes } from "../../../src/runtime/live-engineer";

initServerGameAdapters();

async function replay(gameId: string, scenario: string, stream: boolean): Promise<LiveEngineerSessionReplayV1> {
  const query = new URLSearchParams({ gameId, scenario });
  const response = await liveEngineerReplayRoutes.request(`/api/dev/live-engineer/session-replay${stream ? "-stream" : ""}?${query}`);
  if (!response.ok) throw new Error(await response.text());
  if (!stream) return await response.json() as LiveEngineerSessionReplayV1;
  const event = JSON.parse((await response.text()).trimEnd().split("\n").at(-1)!);
  if (event.type !== "result") throw new Error(event.message);
  return event.replay;
}

// Both routes share one replay function for every game, so the shortest recording covers them; callout-baselines.test.ts checks each game's replay.
test("both replay routes return the same trace, also when repeated in one process", async () => {
  const preset = ENGINEER_REPLAY_PRESETS.find(({ id }) => id === "ams2-multi-lap")!;
  const trace = async (stream: boolean) => {
    const result = await replay(preset.recordingGameId, preset.backendScenario, stream);
    expect(result.gameId as string).toBe(preset.recordingGameId);
    return result;
  };
  const expected = await trace(false);
  expect(expected.annotations.length).toBeGreaterThan(0);
  expect(expected.annotations.some(({ stage, evidence }) => stage === "candidate" && evidence.length > 0)).toBe(true);
  for (const stream of [true, false, true]) expect(await trace(stream)).toEqual(expected);
}, 120_000);

test("sufficient fuel on the same Forza drive suppresses shortage advice", async () => {
  const result = await replay("fm-2023", "sufficient-fuel-control", false);
  expect(result.frames.some(frame => frame.states["fuel.remaining-volume"] === "ok")).toBe(true);
  expect(result.annotations.filter(event => event.family === "Fuel" && event.stage === "trigger")).toEqual([]);
}, 90_000);
