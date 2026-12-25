import { useMemo, type PropsWithChildren, type ReactNode } from "react";
import type { UIMessage } from "ai";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { ChatPanel } from "@raceiq/assistant-ui/ui";
import { RaceStrategyProvider } from "@raceiq/race-strategy/ui";
import type { RaceStrategyApi, RaceStrategyChatProps, RaceStrategyHost } from "@raceiq/race-strategy/contracts";
import { Button } from "@raceiq/client-ui/button";
import { DropdownMenu } from "@raceiq/client-ui/DropdownMenu";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from "@raceiq/client-ui/dialog";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { NativeSelect } from "@raceiq/client-ui/native-select";
import { Textarea } from "@raceiq/client-ui/textarea";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { useSessions } from "@raceiq/client-platform/hooks/session-queries";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { useGameStore } from "@raceiq/client-platform/stores/game";
import { subscribePipelineEvents } from "../stores/pipeline-events";
import { telemetryStore, useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { uiStore } from "@raceiq/client-platform/stores/ui";
import { client } from "../lib/rpc";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import { routePrefixForGameId, supportsGameFeature } from "@raceiq/client-platform/routes/game-routes";
import { m } from "@raceiq/client-platform/messages";

import { useCarsForGame, useTracksForGame } from "@raceiq/client-platform/hooks/catalog-queries";
const sessionApi = client.api.sessions[":id"];
const racePlanChat = client.api["race-plans"];

type RaceStrategyApiResult = Awaited<ReturnType<RaceStrategyApi["keepRacePlan"]>>;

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

async function strategistHistory(planId: string | undefined, draftId: string): Promise<UIMessage[]> {
  const response = planId
    ? await racePlanChat[":id"].chat.$get({ param: { id: planId } })
    : await racePlanChat.drafts[":draftId"].chat.$get({ param: { draftId } });
  const { messages } = await rpcJson<{ messages: UIMessage[] }>(response);
  return messages.filter((message) => message.role === "user" || message.role === "assistant");
}

function StrategistChat({ planId, draftId, body, ToolCall, emptyState, className, keyTerms }: RaceStrategyChatProps) {
  const api = planId ? `/api/race-plans/${encodeURIComponent(planId)}/chat` : `/api/race-plans/drafts/${draftId}/chat`;
  const threadKey = planId ?? draftId;
  const components = useMemo(() => ({
    ToolFallback: ({ toolName, toolCallId, args, result, status }: ToolCallMessagePartProps) =>
      <ToolCall toolName={toolName} toolCallId={toolCallId} args={args} result={result} status={status} />,
    // Strategist edits apply when their card mounts, so tool calls must not hide in a collapsed group.
    ToolGroup: ({ children }: PropsWithChildren) => <>{children}</>,
  }), [ToolCall]);
  return (
    <ChatPanel
      kind="race-plan"
      api={api}
      clearChatApi={api}
      fetchHistory={() => strategistHistory(planId, draftId)}
      historyQueryKey={["race-strategist-chat", threadKey]}
      remountKey={threadKey}
      extraBody={body}
      keyTerms={keyTerms}
      components={components}
      emptyState={emptyState}
      className={className}
    />
  );
}
const baseHost = {
  m, Button, DropdownMenu, Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger,
  Input: AppInput, Select: NativeSelect, Textarea, SearchSelect, StrategistChat,
  useSessions, useTracksForGame, useCarsForGame, useSettings, useTelemetryState: useTelemetryStore,
  subscribePipelineEvents,
  openGamesSettings: () => uiStore.actions.openSettings("games"),
  applyRaceStrategySnapshot: (snapshot: Parameters<typeof telemetryStore.actions.setRaceStrategySnapshot>[0]) => telemetryStore.actions.setRaceStrategySnapshot(snapshot),
  api: {
    generationEvidence: async ({ sessionId, ...query }, signal) => rpcJson<unknown>(await client.api["race-plans"]["generation-evidence"].$get({ query: { ...query, ...(sessionId == null ? {} : { sessionId: String(sessionId) }) } }, { init: { signal } })),
    optimizeRacePlan: async (gameId, request) => {
      const response = await client.api["race-plans"].optimize.$post({ json: request }, { headers: { "X-Game-Id": gameId } });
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
    },
    getPaceEvidence: async (gameId, query) => rpcJson<unknown>(await client.api["race-strategy"]["pace-evidence"].$get({
      query: { carId: query.carId, trackId: query.trackId, pi: query.pi == null ? undefined : String(query.pi) },
    }, { headers: { "X-Game-Id": gameId } })),
    listPlans: async (gameId, signal) => rpcJson<unknown>(await client.api["race-plans"].$get({}, { headers: { "X-Game-Id": gameId }, init: { signal } })),
    listPlanSummaries: async (gameId, signal) => rpcJson<unknown>(await client.api["race-plans"].summaries.$get({}, { headers: { "X-Game-Id": gameId }, init: { signal } })),
    getPlan: async (id, signal) => rpcJson<unknown>(await client.api["race-plans"][":id"].$get({ param: { id } }, { init: { signal } })),
    activePlans: async (signal) => rpcJson<unknown>(await client.api["race-plans"].active.$get({}, { init: { signal } })),
    sessionStrategy: async (gameId, sessionId) => rpcJson<unknown>(await sessionApi["race-strategy"].$get({ param: { id: String(sessionId) } }, { headers: { "X-Game-Id": gameId } })),
    racePlanExecution: async (gameId, sessionId) => rpcJson<unknown>(await sessionApi["race-plan-execution"].$get({ param: { id: String(sessionId) } }, { headers: { "X-Game-Id": gameId } })),
    strategySnapshot: async (gameId, sessionId) => rpcJson<unknown>(await client.api["race-strategy"].snapshot.$get({ query: { sessionId: String(sessionId) } }, { headers: { "X-Game-Id": gameId } })),
    adoptRecalculated: async (gameId, planId, request) => apiResult(await client.api["race-plans"][":id"]["adopt-recalculated"].$post({ param: { id: planId }, json: request }, { headers: { "X-Game-Id": gameId } })),
    keepRacePlan: async (id, request) => apiResult(await client.api["race-plans"][":id"].keep.$post({ param: { id }, json: request })),
    savePlan: async (input, id) => rpcJson<unknown>(id
      ? await client.api["race-plans"][":id"].$put({ param: { id }, json: input })
      : await client.api["race-plans"].$post({ json: input })),
    deletePlan: async (id) => rpcJson<unknown>(await client.api["race-plans"][":id"].$delete({ param: { id } })),
    setActivePlan: async (input) => rpcJson<unknown>(await client.api["race-plans"].active.$put({ json: input })),
    recalculatePlan: async (id, generation) => rpcJson<unknown>(await client.api["race-plans"][":id"].recalculate.$post({ param: { id }, json: { generation } })),
    stints: async (gameId, sessionId) => rpcJson<unknown>(await sessionApi.stints.$get({ param: { id: String(sessionId) }, query: {} }, { headers: { "X-Game-Id": gameId } })),
    lapMetrics: async (gameId, sessionId) => rpcJson<unknown>(await sessionApi["stint-lap-metrics"].$get({ param: { id: String(sessionId) }, query: {} }, { headers: { "X-Game-Id": gameId } })),
    estimates: async (gameId, sessionId, driverKey, cursor, compact) => rpcJson<unknown>(await sessionApi["pit-estimates"].$get({ param: { id: String(sessionId) }, query: { driverKey: driverKey ?? undefined, before: cursor ?? undefined, limit: "25", ...(compact ? { compact: "1" } : {}) } }, { headers: { "X-Game-Id": gameId } })),
    baseline: async (gameId, sessionId, stintId) => rpcJson<unknown>(await sessionApi["strategy-baseline"].$get({ param: { id: String(sessionId) }, query: { stintId } }, { headers: { "X-Game-Id": gameId } })),
    clearEstimates: async (gameId, sessionId, driverKey) => rpcJson<unknown>(await sessionApi["pit-estimates"].$delete({ param: { id: String(sessionId) }, json: { driverKey } }, { headers: { "X-Game-Id": gameId } })),
    listPipelineEvents: async (sessionId, source, signal) => rpcJson<unknown>(await client.api.events.$get({ query: { sessionId: String(sessionId), source } }, { init: { signal } })),
    adoptChat: async (planId, draftId) => rpcJson<unknown>(await client.api["race-plans"][":id"].chat.adopt.$post({ param: { id: planId }, json: { draftId } })),
  },
} satisfies Omit<RaceStrategyHost, "supportsStrategy">;

export function RaceStrategyHostProvider({ children }: { children: ReactNode }) {
  const gameId = useGameStore((state) => state.gameId);
  const prefix = gameId ? routePrefixForGameId(gameId) : undefined;
  const supportsStrategy = prefix != null && supportsGameFeature(prefix, "strategy");
  const host = useMemo<RaceStrategyHost>(() => ({ ...baseHost, supportsStrategy }), [supportsStrategy]);
  return <RaceStrategyProvider value={host}>{children}</RaceStrategyProvider>;
}
