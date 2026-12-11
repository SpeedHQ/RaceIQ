import { useMemo, type ReactNode } from "react";
import { RaceStrategyProvider } from "@raceiq/race-strategy/ui";
import type { RaceStrategyHost } from "@raceiq/race-strategy/contracts";
import { Button } from "../components/ui/button";
import { DropdownMenu } from "../components/ui/DropdownMenu";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from "../components/ui/dialog";
import { AppInput } from "../components/ui/AppInput";
import { NativeSelect } from "../components/ui/native-select";
import { Textarea } from "../components/ui/textarea";
import { SearchSelect } from "../components/ui/SearchSelect";
import { useSessions } from "../hooks/session-queries";
import { useSettings } from "../hooks/settings";
import { useGameStore } from "../stores/game";
import { useTelemetryStore } from "../stores/telemetry";
import { client } from "../lib/rpc";
import { rpcJson } from "../lib/rpc-json";
import { routePrefixForGameId, supportsGameFeature } from "../lib/game-routes";
import { m } from "../paraglide/messages";

import { useCarsForGame, useTracksForGame } from "../hooks/catalog-queries";
const sessionApi = client.api.sessions[":id"];
const baseHost = {
  m, Button, DropdownMenu, Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger,
  Input: AppInput, Select: NativeSelect, Textarea, SearchSelect,
  useSessions, useTracksForGame, useCarsForGame, useSettings, useTelemetryState: useTelemetryStore,
  api: {
    generationEvidence: async (gameId, carId, trackId, weather, signal) => rpcJson<unknown>(await client.api["race-plans"]["generation-evidence"].$get({ query: { gameId, carId, trackId, weather } }, { init: { signal } })),
    listPlans: async (gameId, signal) => rpcJson<unknown>(await client.api["race-plans"].$get({ query: { gameId } }, { init: { signal } })),
    listPlanSummaries: async (gameId, signal) => rpcJson<unknown>(await client.api["race-plans"].summaries.$get({ query: { gameId } }, { init: { signal } })),
    getPlan: async (id, signal) => rpcJson<unknown>(await client.api["race-plans"][":id"].$get({ param: { id } }, { init: { signal } })),
    activePlans: async (signal) => rpcJson<unknown>(await client.api["race-plans"].active.$get({}, { init: { signal } })),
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
  },
} satisfies Omit<RaceStrategyHost, "supportsStrategy">;

export function RaceStrategyHostProvider({ children }: { children: ReactNode }) {
  const gameId = useGameStore((state) => state.gameId);
  const prefix = gameId ? routePrefixForGameId(gameId) : undefined;
  const supportsStrategy = prefix != null && supportsGameFeature(prefix, "strategy");
  const host = useMemo<RaceStrategyHost>(() => ({ ...baseHost, supportsStrategy }), [supportsStrategy]);
  return <RaceStrategyProvider value={host}>{children}</RaceStrategyProvider>;
}
