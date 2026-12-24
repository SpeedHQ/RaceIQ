import type { ComponentProps, ComponentType, ReactNode } from "react";
import type { Button as ButtonPrimitive } from "@base-ui/react/button";
import type { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { UseQueryResult } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { RacePlanGeneration, RacePlanInput, RacePlanWeather, SetActiveRacePlanInput } from "@raceiq/race-strategy-core/contracts/race-plan";
import type { RaceStrategySnapshot } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import type { TireThresholdOverrides } from "@raceiq/shared/racing/live/tire-thresholds";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import type { AnalysisTelemetryModel } from "@raceiq/shared/games/types";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts/messages";
interface RaceStrategySearchOption { value: string; label: string }
interface RaceStrategyMenuItem { key: string; label: string; onClick(): void; disabled?: boolean; className?: string }

export interface RaceStrategyLiveState {
  telemetryView: LiveTelemetryView | null;
  sessionLaps: LapMeta[];
  serverStatus: { detectedGame: { id: string } | null; currentSession: { id: number } | null } | null;
  raceStrategySnapshot?: RaceStrategySnapshot | null;
}

export interface RaceStrategyApiErrorBody {
  error?: string;
  code?: string;
  field?: string;
  limit?: string | null;
  constraint?: string | null;
}

export type RaceStrategyApiResult =
  | { ok: true; data: unknown }
  | { ok: false; status: number; body: RaceStrategyApiErrorBody | null };

/** Host retains inferred authenticated RPC; feature validates untrusted response bodies with shared schemas. */
export interface RaceStrategyApi {
  generationEvidence(query: { gameId: GameId; carId: string; trackId: string; weather: RacePlanWeather; sessionId?: number }, signal?: AbortSignal): Promise<unknown>;
  optimizeRacePlan(gameId: GameId, request: { input: RacePlanInput; sessionId?: number }): Promise<RaceStrategyApiResult>;
  getPaceEvidence(gameId: GameId, query: { carId: string; trackId: string; pi: number | null }): Promise<unknown>;
  /** Full plans; prefer listPlanSummaries for list views. */
  listPlans(gameId: GameId, signal?: AbortSignal): Promise<unknown>;
  listPlanSummaries(gameId: GameId, signal?: AbortSignal): Promise<unknown>;
  getPlan(id: string, signal?: AbortSignal): Promise<unknown>;
  activePlans(signal?: AbortSignal): Promise<unknown>;
  sessionStrategy(gameId: GameId, sessionId: number): Promise<unknown>;
  racePlanExecution(gameId: GameId, sessionId: number): Promise<unknown>;
  strategySnapshot(gameId: GameId, sessionId: number): Promise<unknown>;
  adoptRecalculated(gameId: GameId, planId: string, request: { sessionId: number; executionRevision: number; planUpdatedAt: string }): Promise<RaceStrategyApiResult>;
  /** Promotes an automatic plan to a driver plan; a non-ok result carries the HTTP status (409 when it is no longer automatic). */
  keepRacePlan(id: string, request: { activate: boolean }): Promise<RaceStrategyApiResult>;
  savePlan(input: RacePlanInput, id?: string): Promise<unknown>;
  deletePlan(id: string): Promise<unknown>;
  setActivePlan(input: SetActiveRacePlanInput): Promise<unknown>;
  recalculatePlan(id: string, generation: RacePlanGeneration): Promise<unknown>;
  stints(gameId: GameId, sessionId: number): Promise<unknown>;
  lapMetrics(gameId: GameId, sessionId: number): Promise<unknown>;
  /** compact omits each record's embedded baseline. */
  estimates(gameId: GameId, sessionId: number, driverKey: string | null, cursor: string | null, compact?: boolean): Promise<unknown>;
  baseline(gameId: GameId, sessionId: number, stintId: string): Promise<unknown>;
  clearEstimates(gameId: GameId, sessionId: number, driverKey: string): Promise<unknown>;
  /** Moves a new plan's strategist conversation onto the plan once it is saved. */
  adoptChat(planId: string, draftId: string): Promise<unknown>;
  /** Stored pipeline events for a session; payloads are untrusted until parsed. */
  listPipelineEvents(sessionId: number, source: "race-strategy", signal?: AbortSignal): Promise<unknown>;
}

/** A strategist tool call as the chat renders it; `result` is untrusted until parsed. */
export interface RaceStrategyToolCall { toolName: string; toolCallId: string; args: unknown; result?: unknown; status: { type: string } }

export interface RaceStrategyChatProps {
  /** Saved plans chat on their id; unsaved plans on a client draft id. */
  planId?: string;
  draftId: string;
  /** Track and car names for speech recognition. */
  keyTerms?: string[];
  /** Read at send time so each turn carries the current unsaved draft. */
  body: () => Record<string, unknown>;
  ToolCall: ComponentType<RaceStrategyToolCall>;
  emptyState?: ReactNode;
  className?: string;
}

export interface RaceStrategyHost {
  m: RaceStrategyMessages;
  supportsStrategy: boolean;
  analysisTelemetry?: AnalysisTelemetryModel;
  api: RaceStrategyApi;
  useSessions(options?: { allGames?: boolean; gameId?: GameId }): UseQueryResult<SessionMeta[], Error>;
  useTracksForGame(gameId: GameId): UseQueryResult<{ id: string; name: string; variant?: string }[], Error>;
  useCarsForGame(gameId: GameId): UseQueryResult<{ id: string; name: string }[], Error>;
  useSettings(): { displaySettings: { tireThresholdOverrides?: TireThresholdOverrides }; settingsLoaded: boolean };
  useTelemetryState<T>(selector: (state: RaceStrategyLiveState) => T): T;
  /** Live pipeline events pushed over the socket; returns the unsubscribe. */
  subscribePipelineEvents(listener: (event: unknown) => void): () => void;
  applyRaceStrategySnapshot?: (snapshot: RaceStrategySnapshot) => void;
  openGamesSettings?: () => void;
  Input: ComponentType<ComponentProps<"input">>;
  Select: ComponentType<ComponentProps<"select">>;
  Textarea: ComponentType<ComponentProps<"textarea">>;
  SearchSelect: ComponentType<{ value: string; onChange(value: string): void; options: RaceStrategySearchOption[]; placeholder?: string; ariaLabel?: string; className?: string; disabled?: boolean; "aria-invalid"?: boolean; "aria-describedby"?: string }>;
  Button: ComponentType<ButtonPrimitive.Props & {
    variant?: "app-ghost" | "app-primary" | "app-outline" | "app-danger" | "outline";
    size?: "icon-sm" | "app-sm" | "app-md" | "sm";
  }>;
  DropdownMenu: ComponentType<{ trigger: ReactNode; items: RaceStrategyMenuItem[]; align?: "left" | "right" }>;
  Dialog: ComponentType<DialogPrimitive.Root.Props>;
  DialogContent: ComponentType<DialogPrimitive.Popup.Props & { size?: "lg" | "wide"; showCloseButton?: boolean }>;
  DialogHeader: ComponentType<ComponentProps<"div">>;
  DialogTitle: ComponentType<DialogPrimitive.Title.Props>;
  DialogDescription: ComponentType<DialogPrimitive.Description.Props>;
  DialogTrigger: ComponentType<DialogPrimitive.Trigger.Props>;
  StrategistChat: ComponentType<RaceStrategyChatProps>;
}
