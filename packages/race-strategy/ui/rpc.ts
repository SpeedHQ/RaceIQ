import type { UIMessage } from "ai";
import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import { client as platformClient } from "@raceiq/client-platform/rpc/platform-client";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import type { eventRoutes } from "@raceiq/event-pipeline/routes";
import type { racePlanRoutes, strategySessionRoutes } from "@raceiq/race-strategy-core/server";
import type { GameId } from "@raceiq/shared/games/ids";
import type { RacePlanGeneration, RacePlanInput, RacePlanWeather, SetActiveRacePlanInput } from "@raceiq/shared/racing/strategy/race-plan";
import type { RaceStrategyApiResult } from "../contracts";

const plans = createRpcClient<typeof racePlanRoutes>().api;
const sessionApi = createRpcClient<typeof strategySessionRoutes>().api.sessions[":id"];
const eventClient = createRpcClient<typeof eventRoutes>();

async function apiResult(response: { ok: boolean; status: number; json(): Promise<unknown> }): Promise<RaceStrategyApiResult> {
  const body = await response.json().catch(() => null) as unknown;
  if (response.ok) return { ok: true, data: body };
  const failure = typeof body === "object" && body !== null ? body as {
    error?: unknown; code?: unknown; field?: unknown; limit?: unknown; constraint?: unknown;
  } : null;
  return {
    ok: false,
    status: response.status,
    body: failure ? {
      error: typeof failure.error === "string" ? failure.error : undefined,
      code: typeof failure.code === "string" ? failure.code : undefined,
      field: typeof failure.field === "string" ? failure.field : undefined,
      limit: typeof failure.limit === "string" || failure.limit === null ? failure.limit : undefined,
      constraint: typeof failure.constraint === "string" || failure.constraint === null ? failure.constraint : undefined,
    } : null,
  };
}

export async function fetchStrategistHistory(planId: string | undefined, draftId: string): Promise<UIMessage[]> {
  const response = planId
    ? await platformClient.api["race-plans"][":id"].chat.$get({ param: { id: planId } })
    : await platformClient.api["race-plans"].drafts[":draftId"].chat.$get({ param: { draftId } });
  const { messages } = await rpcJson<{ messages: UIMessage[] }>(response);
  return messages.filter((message) => message.role === "user" || message.role === "assistant");
}

/** Response bodies stay `unknown`; callers validate them with the shared schemas. */
export const raceStrategyApi = {
  generationEvidence: async ({ sessionId, ...query }: { gameId: GameId; carId: string; trackId: string; weather: RacePlanWeather; sessionId?: number }, signal?: AbortSignal) => rpcJson<unknown>(await plans["race-plans"]["generation-evidence"].$get({ query: { ...query, ...(sessionId == null ? {} : { sessionId: String(sessionId) }) } }, { init: { signal } })),
  optimizeRacePlan: async (gameId: GameId, request: { input: RacePlanInput; sessionId?: number }) => apiResult(await plans["race-plans"].optimize.$post({ json: request }, { headers: { "X-Game-Id": gameId } })),
  getPaceEvidence: async (gameId: GameId, query: { carId: string; trackId: string; pi: number | null }) => rpcJson<unknown>(await plans["race-strategy"]["pace-evidence"].$get({
    query: { carId: query.carId, trackId: query.trackId, pi: query.pi == null ? undefined : String(query.pi) },
  }, { headers: { "X-Game-Id": gameId } })),
  /** Full plans; prefer listPlanSummaries for list views. */
  listPlans: async (gameId: GameId, signal?: AbortSignal) => rpcJson<unknown>(await plans["race-plans"].$get({}, { headers: { "X-Game-Id": gameId }, init: { signal } })),
  listPlanSummaries: async (gameId: GameId, signal?: AbortSignal) => rpcJson<unknown>(await plans["race-plans"].summaries.$get({}, { headers: { "X-Game-Id": gameId }, init: { signal } })),
  getPlan: async (id: string, signal?: AbortSignal) => rpcJson<unknown>(await plans["race-plans"][":id"].$get({ param: { id } }, { init: { signal } })),
  activePlans: async (signal?: AbortSignal) => rpcJson<unknown>(await plans["race-plans"].active.$get({}, { init: { signal } })),
  sessionStrategy: async (gameId: GameId, sessionId: number) => rpcJson<unknown>(await sessionApi["race-strategy"].$get({ param: { id: String(sessionId) } }, { headers: { "X-Game-Id": gameId } })),
  racePlanExecution: async (gameId: GameId, sessionId: number) => rpcJson<unknown>(await sessionApi["race-plan-execution"].$get({ param: { id: String(sessionId) } }, { headers: { "X-Game-Id": gameId } })),
  strategySnapshot: async (gameId: GameId, sessionId: number) => rpcJson<unknown>(await plans["race-strategy"].snapshot.$get({ query: { sessionId: String(sessionId) } }, { headers: { "X-Game-Id": gameId } })),
  adoptRecalculated: async (gameId: GameId, planId: string, request: { sessionId: number; executionRevision: number; planUpdatedAt: string }) => apiResult(await plans["race-plans"][":id"]["adopt-recalculated"].$post({ param: { id: planId }, json: request }, { headers: { "X-Game-Id": gameId } })),
  /** Promotes an automatic plan to a driver plan; a non-ok result carries the HTTP status (409 when it is no longer automatic). */
  keepRacePlan: async (id: string, request: { activate: boolean }) => apiResult(await plans["race-plans"][":id"].keep.$post({ param: { id }, json: request })),
  savePlan: async (input: RacePlanInput, id?: string) => rpcJson<unknown>(id
    ? await plans["race-plans"][":id"].$put({ param: { id }, json: input })
    : await plans["race-plans"].$post({ json: input })),
  deletePlan: async (id: string) => rpcJson<unknown>(await plans["race-plans"][":id"].$delete({ param: { id } })),
  setActivePlan: async (input: SetActiveRacePlanInput) => rpcJson<unknown>(await plans["race-plans"].active.$put({ json: input })),
  recalculatePlan: async (id: string, generation: RacePlanGeneration) => rpcJson<unknown>(await plans["race-plans"][":id"].recalculate.$post({ param: { id }, json: { generation } })),
  stints: async (gameId: GameId, sessionId: number) => rpcJson<unknown>(await sessionApi.stints.$get({ param: { id: String(sessionId) }, query: {} }, { headers: { "X-Game-Id": gameId } })),
  lapMetrics: async (gameId: GameId, sessionId: number) => rpcJson<unknown>(await sessionApi["stint-lap-metrics"].$get({ param: { id: String(sessionId) }, query: {} }, { headers: { "X-Game-Id": gameId } })),
  /** compact omits each record's embedded baseline. */
  estimates: async (gameId: GameId, sessionId: number, driverKey: string | null, cursor: string | null, compact?: boolean) => rpcJson<unknown>(await sessionApi["pit-estimates"].$get({ param: { id: String(sessionId) }, query: { driverKey: driverKey ?? undefined, before: cursor ?? undefined, limit: "25", ...(compact ? { compact: "1" } : {}) } }, { headers: { "X-Game-Id": gameId } })),
  baseline: async (gameId: GameId, sessionId: number, stintId: string) => rpcJson<unknown>(await sessionApi["strategy-baseline"].$get({ param: { id: String(sessionId) }, query: { stintId } }, { headers: { "X-Game-Id": gameId } })),
  clearEstimates: async (gameId: GameId, sessionId: number, driverKey: string) => rpcJson<unknown>(await sessionApi["pit-estimates"].$delete({ param: { id: String(sessionId) }, json: { driverKey } }, { headers: { "X-Game-Id": gameId } })),
  /** Stored pipeline events for a session; payloads are untrusted until parsed. */
  listPipelineEvents: async (sessionId: number, source: "race-strategy", signal?: AbortSignal) => rpcJson<unknown>(await eventClient.api.events.$get({ query: { sessionId: String(sessionId), source } }, { init: { signal } })),
  /** Moves a new plan's strategist conversation onto the plan once it is saved. */
  adoptChat: async (planId: string, draftId: string) => rpcJson<unknown>(await platformClient.api["race-plans"][":id"].chat.adopt.$post({ param: { id: planId }, json: { draftId } })),
};
