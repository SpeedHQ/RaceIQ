import { publishPipelineEvent } from "@raceiq/client-platform/stores/pipeline-events";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { useEffect, useRef } from "react";
import { queryClient } from "@raceiq/client-platform/query/queryClient";
import { client } from "../lib/rpc";
import { probeMessage } from "../lib/stall-probe";
import { isLiveSocketAdvertisementMessageV1, isSectorSoundOwnerMessageV1, type LiveSocketAttachmentMessageV1, type SectorSoundOutput, type SectorSoundOutputMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { createLiveSocketClient, isSupersededFrame, type LiveSocketClient } from "./live-socket";
import { handleWebSocketMessage } from "../lib/websocket-messages";
import { isLiveEngineerRadioStateMessageV1 } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import type { AssetPacksMessage, VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { watchGamePacks } from "@raceiq/client-platform/hooks/game-packs";
import type { ServerStatus } from "@raceiq/client-platform/stores/telemetry";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import { devTelemetryStore } from "@raceiq/client-platform/stores/dev-telemetry";
import { devEventsStore, isEngineerConversationV1, useLiveEngineerStore } from "@raceiq/live-engineer/ui";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { applyExperimentRun, experimentRunKey } from "@raceiq/setups/queries/experiments";
import { EXPERIMENT_RUN_UPDATED, type ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { buildWebSocketUrl, type DevWebSocketTarget } from "@raceiq/client-platform/transport/websocket-url";
import { invalidateDashboardQueries as invalidateDashboard } from "@raceiq/client-platform/hooks/dashboard";
import { noteStrategyHistoryRevision } from "@raceiq/race-strategy/ui";
import type { StrategyEstimatesClearedMessage, StrategyHistoryUpdatedMessage } from "@raceiq/shared/racing/live/strategy";
import { refreshClassificationMigration, acceptClassificationMigrationSnapshot } from "@raceiq/sessions-page/ui";
import type { ClassificationMigrationStatus } from "@raceiq/shared/racing/laps/classification-migration";
import { isLapReprocessProgressNotification } from "@raceiq/shared/racing/laps/lap-reprocess";
import { isBackgroundProcessingNotification } from "@raceiq/shared/platform/runtime/background-processing";
import { getSoundEnabled } from "@raceiq/client-platform/settings/settings-storage";
import { isDesktopApp } from "@raceiq/online/ui";
import { RaceStrategySnapshotSchema } from "@raceiq/shared/racing/strategy/race-time-strategy";

declare const __RACEIQ_DEV_WS_TARGET__: DevWebSocketTarget;

let captureRefreshTimer: number | undefined;
const captureSnapshots = new Map<number, { jobId: string; attemptId: number; sequence: number }>();
const liveCaptureEpochs = new Map<number, string>();
function rememberLiveCaptureEpoch(sessionId: number, captureEpoch: string) {
  liveCaptureEpochs.set(sessionId, captureEpoch);
  while (liveCaptureEpochs.size > 128) {
    const oldest = liveCaptureEpochs.keys().next().value;
    if (oldest === undefined) break;
    liveCaptureEpochs.delete(oldest);
  }
}

function acceptLiveCaptureLifecycle(data: Record<string, unknown>) {
  const sessionId = data.sessionId;
  const captureEpoch = data.captureEpoch;
  const type = data.type;
  if (typeof sessionId !== "number" || typeof captureEpoch !== "string" || !captureEpoch || typeof type !== "string") return false;
  const current = telemetryStore.get().liveCaptureLifecycles[sessionId];
  const previousEpoch = liveCaptureEpochs.get(sessionId) ?? current?.captureEpoch;
  if (type === "recording-started") {
    if (previousEpoch !== captureEpoch) {
      rememberLiveCaptureEpoch(sessionId, captureEpoch);
      telemetryStore.actions.setLiveCaptureLifecycle({ sessionId, gameId: String(data.gameId ?? ""), captureEpoch, phase: "recording" });
      return true;
    }
    return false;
  }
  if (current?.captureEpoch === captureEpoch
    && (current.phase === "failed" || (current.phase === "sealed" && type !== "recording-failed"))) return false;
  if ((previousEpoch !== undefined && previousEpoch !== captureEpoch) || !["recording-finalizing", "recording-sealed", "recording-failed"].includes(type)) return false;
  rememberLiveCaptureEpoch(sessionId, captureEpoch);
  const phase = type === "recording-finalizing" ? "finalizing" : type === "recording-sealed" ? "sealed" : "failed";
  telemetryStore.actions.setLiveCaptureLifecycle({
    sessionId,
    gameId: String(data.gameId ?? current?.gameId ?? ""),
    captureEpoch,
    phase,
    ...(phase === "failed" && typeof data.error === "string" ? { error: data.error } : {}),
  });
  return true;
}

function invalidateCaptureReadiness() {
  queryClient.invalidateQueries({ queryKey: queryKeys.sessions });
  queryClient.invalidateQueries({ queryKey: queryKeys.laps });
  queryClient.invalidateQueries({ queryKey: ["track-laps"] });
  queryClient.invalidateQueries({ queryKey: ["opponent-lap-catalog"] });
}

function acceptCaptureSnapshot(data: Record<string, unknown>) {
  const sessionId = data.sessionId;
  const jobId = data.jobId;
  const attemptId = data.attemptId;
  const sequence = data.sequence;
  if (typeof sessionId !== "number" || typeof jobId !== "string" || typeof attemptId !== "number" || typeof sequence !== "number") return false;

  const previous = captureSnapshots.get(sessionId);
  if (previous?.jobId === jobId && (attemptId < previous.attemptId
    || (attemptId === previous.attemptId && sequence <= previous.sequence))) return false;
  captureSnapshots.set(sessionId, { jobId, attemptId, sequence });
  return true;
}

function refreshCaptureReadiness(terminal: boolean) {
  if (captureRefreshTimer !== undefined) {
    window.clearTimeout(captureRefreshTimer);
    captureRefreshTimer = undefined;
  }
  if (terminal) {
    invalidateCaptureReadiness();
    return;
  }
  captureRefreshTimer = window.setTimeout(() => {
    captureRefreshTimer = undefined;
    invalidateCaptureReadiness();
  }, 150);
}

function applyStrategySnapshot(data: Record<string, unknown>) {
  const parsed = RaceStrategySnapshotSchema.safeParse(data.snapshot);
  if (parsed.success) {
    const previous = telemetryStore.get().raceStrategySnapshot;
    const next = parsed.data;
    const accepted = !(previous && previous.sessionId === next.sessionId && next.revision <= previous.revision);
    telemetryStore.actions.setRaceStrategySnapshot(next);
    if (accepted && (previous?.plan?.id !== next.plan?.id || previous?.execution?.replacement?.planId !== next.execution?.replacement?.planId)) {
      queryClient.invalidateQueries({ queryKey: ["race-plans"] });
    }
  }
}

function invalidateStrategyQueries(data: Record<string, unknown>) {
  queryClient.invalidateQueries({
    predicate: (query) => query.queryKey[0] === "strategy-stints" && query.queryKey[2] === data.sessionId,
  });
  queryClient.invalidateQueries({
    predicate: (query) => query.queryKey[0] === "strategy-lap-metrics" && query.queryKey[2] === data.sessionId,
  });
  queryClient.invalidateQueries({
    predicate: (query) => query.queryKey[0] === "strategy-estimates" && query.queryKey[2] === data.sessionId && (query.queryKey[3] === data.driverKey || query.queryKey[3] == null),
  });
  queryClient.invalidateQueries({
    predicate: (query) => query.queryKey[0] === "strategy-baseline" && query.queryKey[2] === data.sessionId && query.queryKey[4] === data.driverKey,
  });
}

function applyStrategyEstimatesCleared(rawGameId: unknown, sessionId: number, driverKey: string) {
  const gameId = GameIdSchema.safeParse(rawGameId);
  if (gameId.success) {
    const message: StrategyEstimatesClearedMessage = { type: "strategy-estimates-cleared", gameId: gameId.data, sessionId, driverKey };
    window.dispatchEvent(new CustomEvent("raceiq-strategy-estimates-cleared", { detail: message }));
    queryClient.resetQueries({
      predicate: (query) => query.queryKey[0] === "strategy-estimates" && query.queryKey[1] === message.gameId && query.queryKey[2] === message.sessionId && (query.queryKey[3] === message.driverKey || query.queryKey[3] == null),
    });
  }
}

function applyStrategyHistoryUpdated(rawGameId: unknown, driverKey: string, historyRevision: number) {
  const gameId = GameIdSchema.safeParse(rawGameId);
  if (gameId.success) {
    const message: StrategyHistoryUpdatedMessage = { type: "strategy-history-updated", gameId: gameId.data, driverKey, historyRevision };
    noteStrategyHistoryRevision(message);
    void queryClient.invalidateQueries({
      predicate: (query) => query.queryKey[0] === "strategy-stints" && query.queryKey[1] === message.gameId,
    });
    void queryClient.invalidateQueries({
      predicate: (query) => query.queryKey[0] === "strategy-estimates" && query.queryKey[1] === message.gameId && (query.queryKey[3] === message.driverKey || query.queryKey[3] == null),
    });
    void queryClient.invalidateQueries({
      predicate: (query) => query.queryKey[0] === "sessions",
    });
    void queryClient.resetQueries({
      predicate: (query) => query.queryKey[0] === "strategy-baseline" && query.queryKey[1] === message.gameId && query.queryKey[4] === message.driverKey,
    });
    void queryClient.invalidateQueries({
      predicate: (query) => query.queryKey[0] === "race-plan-generation-evidence" && query.queryKey[1] === message.gameId,
    });
  }
}

/** Returns true when the message was a well-formed strategy message. */
function applyStrategyMessage(data: Record<string, unknown>): boolean {
  if (data.type === "race-strategy-snapshot") applyStrategySnapshot(data);
  else if (data.type === "strategy-updated" && typeof data.sessionId === "number" && typeof data.driverKey === "string") invalidateStrategyQueries(data);
  else if (data.type === "strategy-estimates-cleared" && typeof data.sessionId === "number" && typeof data.driverKey === "string") applyStrategyEstimatesCleared(data.gameId, data.sessionId, data.driverKey);
  else if (data.type === "strategy-history-updated" && typeof data.driverKey === "string" && typeof data.historyRevision === "number" && Number.isSafeInteger(data.historyRevision)) applyStrategyHistoryUpdated(data.gameId, data.driverKey, data.historyRevision);
  else return false;
  return true;
}

/** Returns true when the message was the radio state or the question and answer. */
export function applyLiveEngineerMessage(data: Record<string, unknown>): boolean {
  if (isLiveEngineerRadioStateMessageV1(data)) useLiveEngineerStore.setState({ speaking: data.speaking });
  else if (isEngineerConversationV1(data)) useLiveEngineerStore.setState({ conversation: data });
  else return false;
  return true;
}

/** Returns true when the message was a recording or capture message. */
function applyCaptureMessage(data: Record<string, unknown>): boolean {
  if (data.type === "session-capture-split-progress") {
    const status = data.status as Record<string, unknown> | undefined;
    if (status && acceptCaptureSnapshot(status)) refreshCaptureReadiness(status.phase === "ready" || status.phase === "failed");
  } else if (data.type === "lap-capture-ready") {
    invalidateCaptureReadiness();
    invalidateDashboard();
  } else if (["recording-started", "recording-finalizing", "recording-sealed", "recording-failed"].includes(String(data.type))) applyRecordingLifecycle(data);
  else return false;
  return true;
}

function applyRecordingLifecycle(data: Record<string, unknown>) {
  if (data.type === "recording-failed" && (typeof data.sessionId !== "number" || typeof data.captureEpoch !== "string")) {
    telemetryStore.actions.setLiveCaptureError(typeof data.error === "string" ? data.error : "Recording failed.");
    return;
  }
  const accepted = acceptLiveCaptureLifecycle(data);
  const lifecycle = typeof data.sessionId === "number" ? telemetryStore.get().liveCaptureLifecycles[data.sessionId] : null;
  if ((accepted || (data.type === "recording-sealed" && lifecycle?.captureEpoch === data.captureEpoch && lifecycle?.phase === "sealed"))
    && (data.type === "recording-sealed" || data.type === "recording-failed")) invalidateCaptureReadiness();
}

function invalidateLapLists() {
  queryClient.invalidateQueries({ queryKey: ["track-laps"] });
  queryClient.invalidateQueries({ queryKey: queryKeys.laps });
  queryClient.invalidateQueries({ queryKey: queryKeys.sessions });
  queryClient.invalidateQueries({ queryKey: ["session-laps"] });
  queryClient.invalidateQueries({ queryKey: ["review-laps"] });
}

/** Returns true when the message concerned saved laps or their analysis. */
function applyLapMessage(data: Record<string, unknown>): boolean {
  if (data.type === "lap-saved") {
    queryClient.invalidateQueries({ queryKey: ["laps"] });
    invalidateDashboard();
    queryClient.invalidateQueries({ queryKey: queryKeys.userTunes });
  } else if (data.type === "stale-lap-detection") {
    const sessionCount = data.sessionCount as number;
    telemetryStore.actions.setStaleLapDetection(sessionCount > 0 ? { sessionCount, currentVersion: data.currentVersion as string } : null);
  } else if (isLapReprocessProgressNotification(data)) {
    telemetryStore.actions.setReprocessProgress({ done: data.done, total: data.total, failed: data.failed });
  } else if (isBackgroundProcessingNotification(data)) {
    telemetryStore.actions.setBackgroundProcessing(data.active);
  } else if (data.type === "lap-reprocessed") {
    invalidateLapLists();
    queryClient.invalidateQueries({ queryKey: queryKeys.userTunes });
    invalidateDashboard();
  } else if (data.type === "lap-issues") {
    telemetryStore.actions.addLapIssues({
      lapId: data.lapId as number,
      lapNumber: data.lapNumber as number,
      issues: data.issues as TuneIssue[],
    });
  } else return false;
  return true;
}

/** Returns true when the message changed cached queries. */
function applyInvalidationMessage(data: Record<string, unknown>): boolean {
  if (data.type === "live-engineer-package-update") {
    queryClient.invalidateQueries({ queryKey: ["live-engineer-voice-pack"] });
    queryClient.invalidateQueries({ queryKey: ["live-engineer-voice-packs"] });
  } else if (data.type === "onboarding_complete") queryClient.invalidateQueries({ queryKey: ["settings"] });
  else if (data.type === "dashboard_updated") invalidateDashboard();
  else if (data.type === "race-plans-updated") queryClient.invalidateQueries({ queryKey: ["race-plans"] });
  else if (data.type === "lmu-opponent-catalog-updated") queryClient.invalidateQueries({ queryKey: ["opponent-lap-catalog"] });
  else if (data.type === "lmu-setups-updated") queryClient.invalidateQueries({ queryKey: ["lmu-setup-files"] });
  else if (data.type === "experiment-updated") {
    const sid = data.sessionId as number;
    queryClient.invalidateQueries({ queryKey: ["experiment-tests", sid] });
    queryClient.invalidateQueries({ queryKey: ["experiment", sid] });
  } else if (data.type === EXPERIMENT_RUN_UPDATED) {
    applyExperimentRun(queryClient, data.run as ExperimentRunView);
  } else return false;
  return true;
}

/** Returns true when the message updated the progress of an app update or its asset packs. */
function applyDownloadMessage(data: Record<string, unknown>): boolean {
  if (data.type === "update-progress") telemetryStore.actions.setUpdateProgress({ stage: data.stage as "complete" | "downloading" | "installing" | "reconnecting", percent: Number(data.percent ?? 0) });
  else if (data.type === "asset-packs") telemetryStore.actions.setGamePacks(data.packs as AssetPacksMessage["packs"]);
  else return false;
  return true;
}

/** Returns true when the message updated server or telemetry state. */
function applyTelemetryStatusMessage(data: Record<string, unknown>): boolean {
  if (data.type === "status") {
    const { type: __ignored, ...status } = data;
    telemetryStore.actions.setServerStatus(status as unknown as ServerStatus);
  } else if (isSectorSoundOwnerMessageV1(data)) telemetryStore.actions.setSectorSoundOwner(data.owner);
  else if (data.type === "telemetry-idle") {
    telemetryStore.actions.clearTelemetry(true);
    devTelemetryStore.actions.setPacket(null);
  } else if (data.type === "pipeline-event") publishPipelineEvent(data.event);
  else if (data.type === "session-laps") telemetryStore.actions.setSessionLaps(data.laps as LapMeta[]);
  else if (data.type === "classification-migration-status") {
    const { type: __ignored, ...status } = data;
    acceptClassificationMigrationSnapshot(status as ClassificationMigrationStatus);
  } else if (data.type === "dev-state") telemetryStore.actions.setDevState(data);
  else return false;
  return true;
}

function sectorSoundOutput(): SectorSoundOutput | null {
  if (!getSoundEnabled()) return null;
  if (isDesktopApp()) return "desktop";
  return navigator.userActivation?.hasBeenActive ? "browser" : "blocked";
}

const VERSION_REQUEST_TIMEOUT_MS = 10_000;

function fetchVersionInfo(signal: AbortSignal) {
  return client.api.version
    .$get(undefined, { init: { signal } })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (d && !signal.aborted) telemetryStore.actions.setVersionInfo(d as unknown as VersionInfo);
    })
    .catch(() => {});
}


/** The screen cannot show more; the time between frames is left to painting. */
const MIN_FRAME_INTERVAL_MS = 16;

export function useWebSocket({ reportsSound = true }: { reportsSound?: boolean } = {}) {
  const wsRef = useRef<WebSocket | null>(null);
  const packetCountRef = useRef(0);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const versionRequestControllerRef = useRef<AbortController | null>(null);
  const versionRequestTimeoutRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    let pendingFrame: Record<string, unknown> | null = null;
    let liveSocket: LiveSocketClient | null = null;
    let frameRequest: number | undefined;
    let shownAt = Number.NEGATIVE_INFINITY;
    const dropPendingFrame = () => {
      window.clearTimeout(frameRequest);
      frameRequest = undefined;
      pendingFrame = null;
    };
    const flushPendingFrame = () => {
      const frame = pendingFrame;
      dropPendingFrame();
      if (!frame) return;
      shownAt = performance.now();
      const current = telemetryStore.get().telemetryFrame;
      if (current && current.sequence === frame.sequence && current.streamId === frame.streamId && current.sessionId === frame.sessionId) return;
      handleWebSocketMessage(frame);
    };

    const abortVersionRequest = () => {
      if (versionRequestTimeoutRef.current !== undefined) {
        window.clearTimeout(versionRequestTimeoutRef.current);
        versionRequestTimeoutRef.current = undefined;
      }
      versionRequestControllerRef.current?.abort();
      versionRequestControllerRef.current = null;
    };

    const startVersionRequest = () => {
      abortVersionRequest();

      const controller = new AbortController();
      versionRequestControllerRef.current = controller;
      const timeout = window.setTimeout(() => controller.abort(), VERSION_REQUEST_TIMEOUT_MS);
      versionRequestTimeoutRef.current = timeout;

      fetchVersionInfo(controller.signal).finally(() => {
        if (versionRequestControllerRef.current === controller) {
          versionRequestControllerRef.current = null;
        }
        if (versionRequestTimeoutRef.current === timeout) {
          window.clearTimeout(timeout);
          versionRequestTimeoutRef.current = undefined;
        }
      });
    };

    function connect() {
      abortVersionRequest();
      // Close any existing connection before opening a new one
      const devTarget = import.meta.env.DEV ? __RACEIQ_DEV_WS_TARGET__ : undefined;
      const mainUrl = buildWebSocketUrl(window.location, devTarget);
      const ws = new WebSocket(mainUrl);
      wsRef.current = ws;
      let reportedSoundOutput: SectorSoundOutput | null = null;
      // The status arrives every second, which is soon enough to notice a first click or a changed sound setting.
      const reportSoundOutput = (messageType: unknown) => {
        if (!reportsSound || messageType !== "status") return;
        const output = sectorSoundOutput();
        if (output === reportedSoundOutput || ws.readyState !== WebSocket.OPEN) return;
        reportedSoundOutput = output;
        ws.send(JSON.stringify({ type: "sector-sound-output", output } satisfies SectorSoundOutputMessageV1));
      };

      // Read store actions via stable references — stable, no dependency issues

      ws.onopen = () => {
        captureSnapshots.clear();
        telemetryStore.actions.setConnected(true);

        queryClient.invalidateQueries({ queryKey: ["overlays"] });
        queryClient.invalidateQueries({ queryKey: ["strategy-stints"] });
        queryClient.invalidateQueries({ queryKey: ["strategy-estimates"] });
        queryClient.invalidateQueries({ queryKey: ["strategy-baseline"] });
        queryClient.invalidateQueries({ queryKey: experimentRunKey });
        queryClient.invalidateQueries({ queryKey: ["lmu-setup-files"] });
        startVersionRequest();
        void refreshClassificationMigration();
        invalidateLapLists();
        invalidateDashboard();
        if (devTelemetryStore.get().subscriptionWanted) {
          ws.send(JSON.stringify({ type: "subscribe", channel: "dev-telemetry" }));
        }
        if (devEventsStore.get().subscriptionWanted) {
          ws.send(JSON.stringify({ type: "subscribe", channel: "dev-events" }));
        }
        const telemetry = telemetryStore.get();
        if (telemetry.devStateConsumers > 0 && !telemetry.devStatePaused) {
          ws.send(JSON.stringify({ type: "subscribe", channel: "dev-state" }));
        }
        if (telemetry.lmuContextConsumers > 0) {
          ws.send(JSON.stringify({ type: "subscribe", channel: "lmu-context" }));
        }
      };

      const handleMessage = (message: string) => {
        try {
          const data = JSON.parse(message) as Record<string, unknown>;
          probeMessage(data.type);
          reportSoundOutput(data.type);
          if (isLiveSocketAdvertisementMessageV1(data)) {
            liveSocket?.advertise(data.port);
            return;
          }
          if (data.type === "telemetry-frame" && isSupersededFrame(pendingFrame ?? telemetryStore.get().telemetryFrame, data)) return;
          // Only the newest frame is shown; applying every queued frame makes a busy window fall behind.
          // A timer task runs after messages already queued, and keeps running when the overlay window
          // stops animation frames, which would otherwise mark the overlay stale and clear its history.
          if (data.type === "telemetry-frame") {
            packetCountRef.current++;
            pendingFrame = data;
            frameRequest ??= window.setTimeout(flushPendingFrame, Math.max(0, MIN_FRAME_INTERVAL_MS - (performance.now() - shownAt)));
            return;
          }
          flushPendingFrame();
          if (applyLiveEngineerMessage(data) || applyStrategyMessage(data) || applyCaptureMessage(data) || applyLapMessage(data) || applyInvalidationMessage(data)) return;
          if (applyTelemetryStatusMessage(data) || applyDownloadMessage(data)) return;
          if (data.type === "update-available") {
            telemetryStore.actions.setUpdateAvailable(data.version as string);
            startVersionRequest();
          } else if (handleWebSocketMessage(data)) packetCountRef.current++;
        } catch {
          // ignore malformed messages
        }
      };

      liveSocket?.close();
      liveSocket = createLiveSocketClient({
        mainUrl,
        pageProtocol: window.location.protocol,
        onMessage: handleMessage,
        onAttachedChange: (attached) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "live-socket", attached } satisfies LiveSocketAttachmentMessageV1));
        },
      });
      ws.onmessage = (event) => handleMessage(event.data);

      ws.onclose = (event) => {
        if (event.code === 1008) window.dispatchEvent(new Event("raceiq-auth-required"));
        abortVersionRequest();
        liveSocket?.close();
        dropPendingFrame();
        const s = telemetryStore.get();
        telemetryStore.actions.setConnected(false);
        telemetryStore.actions.setSectorSoundOwner(false);
        telemetryStore.actions.clearTelemetry();
        telemetryStore.actions.setServerStatus(null);
        telemetryStore.actions.setBackgroundProcessing(false);
        devTelemetryStore.actions.clear();
        devEventsStore.actions.reset();
        useLiveEngineerStore.setState({ speaking: false, conversation: null });
        // If update was in progress, transition to reconnecting stage
        // Covers both "installing" and "downloading" (race: server may exit before WS "installing" message arrives)
        const stage = s.updateProgress?.stage;
        if (stage === "installing" || stage === "downloading") {
          telemetryStore.actions.setUpdateProgress({ stage: "reconnecting", percent: 100 });
        }
        wsRef.current = null;
        reconnectTimeoutRef.current = setTimeout(connect, 1000);
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    let previousSubscriptionWanted = devTelemetryStore.get().subscriptionWanted;
    const unsubscribeDev = devTelemetryStore.subscribe((state) => {
      if (state.subscriptionWanted === previousSubscriptionWanted) return;
      previousSubscriptionWanted = state.subscriptionWanted;
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: state.subscriptionWanted ? "subscribe" : "unsubscribe", channel: "dev-telemetry" }));
      }
    });
    let previousEventsWanted = devEventsStore.get().subscriptionWanted;
    const unsubscribeDevEvents = devEventsStore.subscribe((state) => {
      if (state.subscriptionWanted === previousEventsWanted) return;
      previousEventsWanted = state.subscriptionWanted;
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: state.subscriptionWanted ? "subscribe" : "unsubscribe", channel: "dev-events" }));
      }
    });

    void refreshClassificationMigration();
    const telemetry = telemetryStore.get();
    let previousDevStateWanted = telemetry.devStateConsumers > 0 && !telemetry.devStatePaused;
    const unsubscribeDevState = telemetryStore.subscribe((state) => {
      const wanted = state.devStateConsumers > 0 && !state.devStatePaused;
      if (wanted === previousDevStateWanted) return;
      previousDevStateWanted = wanted;
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: wanted ? "subscribe" : "unsubscribe", channel: "dev-state" }));
      }
    });
    let previousLmuContextWanted = telemetry.lmuContextConsumers > 0;
    const unsubscribeLmuContext = telemetryStore.subscribe((state) => {
      const wanted = state.lmuContextConsumers > 0;
      if (wanted === previousLmuContextWanted) return;
      previousLmuContextWanted = wanted;
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: wanted ? "subscribe" : "unsubscribe", channel: "lmu-context" }));
      }
    });

    const unwatchGamePacks = watchGamePacks(queryClient);

    connect();

    const interval = setInterval(() => {
      telemetryStore.actions.setPacketsPerSec(packetCountRef.current);
      packetCountRef.current = 0;
    }, 1000);

    return () => {
      liveSocket?.close();
      dropPendingFrame();
      unsubscribeDev.unsubscribe();
      unsubscribeDevEvents.unsubscribe();
      unsubscribeDevState.unsubscribe();
      unsubscribeLmuContext.unsubscribe();
      unwatchGamePacks();
      clearInterval(interval);
      clearTimeout(reconnectTimeoutRef.current);
      abortVersionRequest();
      devTelemetryStore.actions.clear();
      devEventsStore.actions.reset();
      useLiveEngineerStore.setState({ speaking: false, conversation: null });
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [reportsSound]);
}
