import type { AlignedTelemetryRequest } from "../hooks/aligned-telemetry";
import type { DisplaySettings, ReplayPanelLayout } from "@raceiq/shared/platform/runtime/display-settings";
import type { ReleaseFeatureFlags } from "@raceiq/shared/platform/runtime/release-feature-flags";
import type { OpponentComparisonRequest, ReplayWindowRequest, ReplayWindowResponse } from "@raceiq/lap-replay-contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import type { OpponentRemovalRequest } from "@raceiq/shared/racing/sessions/opponent-removal";
import type { SessionDownsampleRequest } from "@raceiq/shared/racing/sessions/downsample";
import type { VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";
import type { SessionOwnership } from "@raceiq/shared/racing/sessions/types";
import type { Hono } from "hono";
import type { StatusCode } from "hono/utils/http-status";
import type { BlankEnv } from "hono/types";

type Endpoint<Input, Output = unknown> = { input: Input; output: Output; outputFormat: "json"; status: StatusCode };
type NoInput = Record<never, never>;
type Id = { param: { id: string } };
type CarId = { param: { carId: string } };
type AccessChoice = { password: string | null; exposureConfirmed: boolean; language?: string };

export type AuthStatus = {
  pending: boolean;
  protected: boolean;
  method: "discord" | "password" | "none" | null;
  authenticated: boolean;
  csrf: string | null;
  upgrade: boolean;
  overrides: string[];
  language: string;
  onboardingComplete: boolean;
  /** The client must show the wizard; with `onboardingComplete` it is a returning driver. */
  setupDue: boolean;
  features: ReleaseFeatureFlags;
  network: { hosts: string[]; origins: string[]; originsEnabled: boolean } | null;
  interfaces: { name: string; address: string; tailnet: boolean }[];
  activeHosts: string[];
  port: number;
  allowedOriginsOverride: string | null;
};

/** The part of the overlay host status that the push-to-talk key depends on. */
export interface OverlayTalkKeyStatus {
  hideHotkey: string;
  talkKeyRegistered: boolean | null;
}

export interface SaveLmuSetupRequest {
  source: { kind: "file"; path: string; sha256: string } | { kind: "upload"; contentBase64: string; trackFolder: string };
  fileName: string;
  edits: { id: string; delta: number }[];
}

/** The backend endpoints that shared client code calls. `apps/client` checks this against the real backend routes. */
export type PlatformRoutes = Hono<BlankEnv, {
  "/api/auth/status": { $get: Endpoint<NoInput, AuthStatus> };
  "/api/auth/logout": { $post: Endpoint<NoInput> };
  "/api/auth/setup": { $post: Endpoint<{ json: AccessChoice }> };
  "/api/auth/password": { $put: Endpoint<{ json: AccessChoice & { currentPassword: string } }> };
  "/api/auth/network": { $put: Endpoint<{ json: { hosts: string[]; origins: string[]; originsEnabled: boolean } }> };
  "/api/auth/chatgpt-subscription": { $get: Endpoint<NoInput> };
  "/api/auth/chatgpt-subscription/codex-usage": { $post: Endpoint<NoInput> };
  "/api/auth/chatgpt-subscription/connect": { $post: Endpoint<{ json: { accountId: string | null } }> };
  "/api/auth/chatgpt-subscription/connect/:attemptId": { $delete: Endpoint<{ param: { attemptId: string } }> };
  "/api/auth/chatgpt-subscription/active": { $put: Endpoint<{ json: { accountId: string } }> };
  "/api/auth/chatgpt-subscription/accounts/:accountId/session": { $delete: Endpoint<{ param: { accountId: string } }> };
  "/api/version": { $get: Endpoint<NoInput> };
  "/api/update/check": { $post: Endpoint<NoInput> };
  "/api/update/apply": { $post: Endpoint<NoInput> };
  "/api/diagnostics": { $get: Endpoint<{ query: Record<string, string> }> };
  "/api/chats/:threadId/compact": { $post: Endpoint<{ param: { threadId: string } }> };
  "/api/client-log": { $post: Endpoint<{ json: { level: "debug" | "info" | "warn" | "error"; scope: string; source?: string; message: string; occurredAtMs: number; detail?: unknown } }> };
  "/api/tracks": { $get: Endpoint<{ query: { gameId: GameId } }> };
  "/api/track-boundaries/:trackId": { $get: Endpoint<{ param: { trackId: string }; query: { gameId?: GameId } }> };
  "/api/track-outline/:trackId": { $get: Endpoint<{ param: { trackId: string }; query: { gameId?: GameId } }> };
  "/api/acc/cars": { $get: Endpoint<NoInput> };
  "/api/acc/cars/:carId/class": { $get: Endpoint<CarId> };
  "/api/acc/setups-by-track": { $get: Endpoint<{ query: { trackId: string } }> };
  "/api/acc/setups/install": { $post: Endpoint<{ json: { carModel: string; trackName: string; setupFile: string } }> };
  "/api/f1-25/setups": { $get: Endpoint<{ query: { track: string } }> };
  "/api/f1-25/tracks": { $get: Endpoint<NoInput> };
  "/api/ac-evo/cars": { $get: Endpoint<NoInput> };
  "/api/ac-evo/cars/:carId": { $get: Endpoint<CarId> };
  "/api/lmu/setups": { $get: Endpoint<NoInput> };
  "/api/lmu/setup-content": { $get: Endpoint<{ query: { path: string } }> };
  "/api/lmu/save-setup": { $post: Endpoint<{ json: SaveLmuSetupRequest }> };
  "/api/cars": { $get: Endpoint<NoInput> };
  "/api/motec/targets": { $get: Endpoint<NoInput> };
  "/api/dashboard": { $get: Endpoint<{ query: { from: string; to: string } }> };
  "/api/dashboard/sessions/:id/recap": { $get: Endpoint<Id> };
  "/api/resolve-names": { $get: Endpoint<{ query: { gameId: GameId; tracks?: string; cars?: string } }> };
  "/api/car-name/:carId": { $get: Endpoint<CarId & { query: { gameId: GameId } }> };
  "/api/fuel-calculator": { $get: Endpoint<NoInput> };
  "/api/laps": { $get: Endpoint<{ query: { gameId?: GameId; sessionId?: string } }> };
  "/api/laps/aligned-telemetry": { $post: Endpoint<{ json: { ids: number[] } & AlignedTelemetryRequest }> };
  "/api/laps/bulk-delete": { $post: Endpoint<{ json: { ids: number[] } }> };
  "/api/laps/compare-line-spread": { $get: Endpoint<{ query: { gameId: GameId; lapIds: string } }> };
  "/api/laps/export-zip": { $get: Endpoint<{ query: { ids: string; sessionIds?: string; opponentLap?: string; opponentRevision?: string } }> };
  "/api/laps/import-ibt/cancel": { $post: Endpoint<{ json: { token: string } }> };
  "/api/laps/import-ibt/commit": { $post: Endpoint<{ json: { token: string; ownership: SessionOwnership } }> };
  "/api/laps/replay-window": { $post: Endpoint<{ json: ReplayWindowRequest }, ReplayWindowResponse> };
  "/api/laps/:id": { $delete: Endpoint<Id> };
  "/api/laps/:id/chat/messages/:messageId": { $delete: Endpoint<{ param: { id: string; messageId: string } }> };
  "/api/laps/:id/experiment-excluded": { $post: Endpoint<Id & { json: { excluded: boolean } }> };
  "/api/laps/:id/favorite": { $patch: Endpoint<Id & { json: { favorite: boolean } }> };
  "/api/laps/:id/causes": { $get: Endpoint<Id> };
  "/api/laps/:id/issues": { $get: Endpoint<Id> };
  "/api/laps/:id/notes": { $patch: Endpoint<Id & { json: { notes: string | null } }> };
  "/api/laps/:id/opponent-comparison": { $post: Endpoint<Id & { json: OpponentComparisonRequest }> };
  "/api/laps/:id/opponent-laps": { $get: Endpoint<Id> };
  "/api/laps/:id/opponent-laps/:opponentLapId/semantic-telemetry": { $get: Endpoint<{ param: { id: string; opponentLapId: string }; query: { sourceRevision: string } }> };
  "/api/laps/:id/racing-line": { $get: Endpoint<Id> };
  "/api/laps/:id/replay-parts": { $get: Endpoint<Id> };
  "/api/laps/:id/replay-parts/:index": { $get: Endpoint<{ param: { id: string; index: string }; query: { revision: string } }> };
  "/api/laps/:id/replay-summary": { $get: Endpoint<Id & { query: { revision: string } }> };
  "/api/laps/:id/semantic-telemetry": { $get: Endpoint<Id> };
  "/api/race-plans/:id/chat": { $get: Endpoint<Id> };
  "/api/race-plans/:id/chat/adopt": { $post: Endpoint<Id & { json: { draftId: string } }> };
  "/api/race-plans/drafts/:draftId/chat": { $get: Endpoint<{ param: { draftId: string } }> };
  "/api/racing-line": { $get: Endpoint<{ query: { trackId: string; carId: string } }> };
  "/api/sessions": { $get: Endpoint<{ query: { gameId?: GameId } }> };
  "/api/sessions/:id/recap": { $get: Endpoint<Id & { query: { gameId: GameId } }> };
  "/api/sessions/:id/recap/evidence": { $get: Endpoint<Id & { query: { gameId: GameId } }> };
  "/api/sessions/:id/result": { $get: Endpoint<Id & { query: { gameId: GameId } }> };
  "/api/iracing/sessions/:id/incidents": { $get: Endpoint<Id> };
  "/api/iracing/capture": { $get: Endpoint<NoInput>; $put: Endpoint<{ json: { connected: boolean } }> };
  "/api/settings": { $get: Endpoint<NoInput, DisplaySettings>; $put: Endpoint<{ json: Partial<DisplaySettings> }> };
  "/api/settings/panel-layouts/:key": { $put: Endpoint<{ param: { key: string }; json: ReplayPanelLayout }> };
  "/api/storage/sessions": { $get: Endpoint<NoInput> };
  "/api/storage/layout-migration": { $get: Endpoint<NoInput>; $post: Endpoint<{ json: { directory?: string } }> };
  "/api/storage/recording-directory": { $get: Endpoint<NoInput>; $post: Endpoint<{ json: { directory: string } }> };
  "/api/storage/recording-directory/preflight": { $post: Endpoint<{ json: { directory: string } }> };
  "/api/storage/select-directory": { $post: Endpoint<{ json: { directory?: string } }> };
  "/api/storage/session-downsample": { $get: Endpoint<NoInput>; $post: Endpoint<{ json: SessionDownsampleRequest }> };
  "/api/storage/session-downsample/preview": { $post: Endpoint<{ json: SessionDownsampleRequest }> };
  "/api/storage/session-opponents": { $get: Endpoint<NoInput>; $post: Endpoint<{ json: OpponentRemovalRequest }> };
  "/api/storage/session-opponents/preview": { $post: Endpoint<{ json: OpponentRemovalRequest }> };
  "/api/tunes": { $get: Endpoint<{ query: { gameId?: GameId } }>; $post: Endpoint<{ json: any }> };
  "/api/tunes/community/refresh": { $post: Endpoint<NoInput> };
  "/api/tunes/clone/:catalogId": { $post: Endpoint<{ param: { catalogId: string } }> };
  "/api/tunes/:id": { $put: Endpoint<Id & { json: any }>; $delete: Endpoint<Id & { query: { confirmInUse?: "true" } }> };
  "/api/tunes/:id/duplicate": { $post: Endpoint<Id> };
  "/api/catalog/tunes": { $get: Endpoint<{ query: NoInput }> };
  "/api/voice-chat/models": { $get: Endpoint<NoInput, VoiceChatModelStatus> };
  "/api/voice-chat/models/install": { $post: Endpoint<NoInput, VoiceChatModelStatus> };
  "/api/race-engineer/ask": { $post: Endpoint<{ json: { text: string } }>; $delete: Endpoint<NoInput> };
  "/api/overlays/host": { $get: Endpoint<NoInput, OverlayTalkKeyStatus> };
}, "/">;
