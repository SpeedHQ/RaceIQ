/**
 * WebSocket manager: bridges UDP telemetry to browser clients.
 *
 * Two concerns handled here:
 * 1. Live publication — retain every projection, serialize only the latest
 *    frame when a client connects or the configured refresh timer fires.
 * 2. Server-side history ring buffers — telemetry charts need ~60s of
 *    backfill when a client connects or a tab switches. Sampling at 10Hz
 *    (every 6th packet) keeps memory bounded at 600 samples per channel.
 */
import type { ServerWebSocket } from "bun";
import { Effect, Fiber } from "effect";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveSectorData, LivePitData } from "@raceiq/shared/racing/live/types";
import {
  ENGINEER_CALLOUT_ACTIVE_MAX_MS,
  type EngineerConversationV1,
  type EngineerSpeechStatusV1,
  type EngineerSpeechV1,
  type LiveEngineerCalloutActiveV1,
} from "@raceiq/shared/racing/live/engineer-questions";
import type { LiveInputMarkers } from "@raceiq/shared/racing/live/input-markers";
import type { LapMeta, SessionCaptureSplitStatus } from "@raceiq/shared/racing/sessions/types";
import type { DashboardUpdatedMessage } from "@raceiq/shared/racing/sessions/dashboard";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { LiveProjection } from "@raceiq/telemetry-core/telemetry/live-projector";
import type { ClassificationMigrationStatusNotification } from "@raceiq/shared/racing/laps/classification-migration";
import type { LapReprocessProgressNotification } from "@raceiq/shared/racing/laps/lap-reprocess";
import type { BackgroundProcessingNotification } from "@raceiq/shared/platform/runtime/background-processing";

import {
  isDevTelemetryControlMessageV1,
  isLiveSocketAttachmentMessageV1,
  type LiveSocketAdvertisementMessageV1,
  type DevPipelineEventMessageV1,
  type DevTelemetryControlMessageV1,
  type DevTelemetryPacketMessageV1,
  type DevTelemetrySubscriptionMessageV1,
} from "@raceiq/shared/telemetry/live/contracts";
import {
  isLiveEngineerDeliveryStatusV3,
  type LiveEngineerDeliveryStatusV3,
} from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { PipelineEvent } from "@raceiq/event-pipeline";
import { encodeLmuContext, encodeLmuPacket } from "@raceiq/shared/telemetry/lmu-context";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";

export interface WSData {
  createdAt: number;
  devTelemetrySubscribed: boolean;
  /** `/ws` is public for overlays; only signed-in clients may read what the driver asks. */
  conversationAccess?: boolean;
  /** Client that plays radio audio; voice lines go only to these. */
  radioSink?: boolean;
  /** Live-worker socket: carries schema, frames and idle messages only. */
  telemetryOnly?: boolean;
  /** The client reads worker telemetry from the live socket, so `/ws` must not repeat it. */
  liveSocketAttached?: boolean;
}

export type LiveTelemetryUpdate = Pick<LiveProjection, "schema" | "frame">;

/** Sends a live worker's output to the main thread instead of this thread's `/ws` clients. */
export interface LiveTelemetryForwarder {
  readonly wantsDevTelemetry: boolean;
  readonly wantsDevState: boolean;
  packet(packet: TelemetryPacket): void;
  telemetry(projection: LiveTelemetryUpdate): void;
  idle(): void;
  notification(payload: Record<string, unknown>): void;
  devTelemetry(packet: TelemetryPacket): void;
  devState(payload: Record<string, unknown>): void;
  lmuContext(context: LmuLiveContext): void;
}

const GRIP_MAX_SAMPLES = 600; // 60s of history at 10Hz sampling
/** Packets per history sample: ~10Hz from a 60Hz source. */
export const HISTORY_SAMPLE_INTERVAL = 6;
const IDLE_FRAME_EXPIRY_MS = 5000;

export interface FourWheelHistory {
  fl: number[];
  fr: number[];
  rl: number[];
  rr: number[];
}

export interface GripHistoryData extends FourWheelHistory {}

export interface TelemetryHistoryData {
  grip: FourWheelHistory;
  temp: FourWheelHistory;
  wear: FourWheelHistory;
  slipAngle: FourWheelHistory;
  slipRatio: FourWheelHistory;
  suspension: FourWheelHistory;
  throttle: number[];
  brake: number[];
  speed: number[];
}

function pushFourWheelSample(
  target: FourWheelHistory,
  fl: number,
  fr: number,
  rl: number,
  rr: number,
): void {
  target.fl.push(fl);
  target.fr.push(fr);
  target.rl.push(rl);
  target.rr.push(rr);
  if (target.fl.length > GRIP_MAX_SAMPLES) {
    target.fl.shift();
    target.fr.shift();
    target.rl.shift();
    target.rr.shift();
  }
}

const LMU_CONTEXT_PUBLISH_INTERVAL_MS = 500;

const ENGINEER_SPEECH_STATUSES: readonly unknown[] = ["started", "finished", "failed", "muted"] satisfies EngineerSpeechStatusV1["status"][];

function isEngineerSpeechStatusV1(value: unknown): value is EngineerSpeechStatusV1 {
  if (value === null || typeof value !== "object") return false;
  const { type, speechId, status } = value as Record<string, unknown>;
  return type === "race-engineer-speech-status" && typeof speechId === "string" && ENGINEER_SPEECH_STATUSES.includes(status);
}

interface SentCallout {
  sink: ServerWebSocket<WSData>;
  expiry: Fiber.Fiber<void>;
}

export class WebSocketManager {
  private clients = new Set<ServerWebSocket<WSData>>();
  private devStateSubscribers = new Set<ServerWebSocket<WSData>>();
  private devEventSubscribers = new Set<ServerWebSocket<WSData>>();
  private nextDevStateAt = 0;
  private _packetCount = 0;
  private broadcastPeriodMs = 1000 / 60;
  private gripSampleCounter = 0; // Counts to 6 for 10Hz history sampling
  private gripHistory: GripHistoryData = { fl: [], fr: [], rl: [], rr: [] };
  /** Last broadcast JSON — sent to new clients so they don't start blank */
  private lastSchemaJson: string | null = null;
  /** Schema waiting for delivery to clients already connected when it changed. */
  private pendingSchemaJson: string | null = null;
  /** Owned projection; packet-handler context must not mutate before publication. */
  private lastFrame: LiveProjection["frame"] | null = null;
  private lastFrameJson: string | null = null;
  private lastLmuContextJson: string | null = null;
  private lastLmuContextSessionKey: string | null = null;
  private lastLmuContextStatus = "";
  private lastLmuContextAt = 0;
  private liveSimulator: string | null = null;
  private lastProjectionAt = 0;
  private lastDevPacketJson: string | null = null;
  /** Injected getter for session laps — avoids circular import with pipeline */
  private _getSessionLaps: (() => readonly LapMeta[]) | null = null;
  /** Stale lap detection notification — sent to each new client on connect */
  private _staleSessionsNotification: Record<string, unknown> | null = null;
  private _classificationMigrationStatusNotification: ClassificationMigrationStatusNotification | null = null;
  /** In-flight lap reprocess progress — sent to each new client on connect */
  private _lapReprocessProgress: LapReprocessProgressNotification | null = null;
  /** Background work in progress, by source; clients see one notice until all of it ends */
  private activeBackgroundWork = new Set<string>();
  private _strategySnapshotProvider: (() => Promise<Record<string, unknown> | null>) | null = null;
  /** Voice lines sent to a radio sink that have not reported a terminal status, by delivery ID. */
  private sentCallouts = new Map<string, SentCallout>();
  private calloutActiveListeners = new Set<(active: boolean) => void>();
  private engineerSpeechStatusListeners = new Set<(status: EngineerSpeechStatusV1) => void>();
  private engineerSpeechSink: ServerWebSocket<WSData> | null = null;
  private engineerSpeechSinkLostListeners = new Set<() => void>();
  private voiceLineListeners = new Set<(line: Record<string, unknown>) => void>();
  private engineerConversation: EngineerConversationV1 | null = null;
  private readonly calloutActiveMaxMs: number;

  constructor(calloutActiveMaxMs = ENGINEER_CALLOUT_ACTIVE_MAX_MS) {
    this.calloutActiveMaxMs = calloutActiveMaxMs;
  }

  setStrategySnapshotProvider(provider: (() => Promise<Record<string, unknown> | null>) | null): void {
    this._strategySnapshotProvider = provider;
  }
  private forwarder: LiveTelemetryForwarder | null = null;
  private remoteTelemetry = false;
  private liveSocketPort: number | null = null;

  setForwarder(forwarder: LiveTelemetryForwarder | null): void {
    this.forwarder = forwarder;
  }

  setLiveSocketPort(port: number | null): void {
    if (this.liveSocketPort === port) return;
    this.liveSocketPort = port;
    this.broadcastNotification(this.liveSocketAdvertisement());
  }

  private liveSocketAdvertisement() {
    return { type: "live-socket", port: this.liveSocketPort } satisfies LiveSocketAdvertisementMessageV1;
  }

  private dashboardUpdateTimer: ReturnType<typeof setTimeout> | null = null;
  private liveCaptureLifecycle = new Map<number, Record<string, unknown>>();
  private readonly maxLiveCaptureSessions = 128;
  broadcastSessionCaptureSplitProgress(status: SessionCaptureSplitStatus): void {
    this.broadcastNotification({ type: "session-capture-split-progress", status });
  }

  private retainLiveCaptureLifecycle(message: Record<string, unknown>): void {
    const { type, sessionId, captureEpoch } = message;
    if (typeof sessionId !== "number" || typeof captureEpoch !== "string" || !captureEpoch
      || !["recording-started", "recording-finalizing", "recording-sealed", "recording-failed"].includes(String(type))) return;
    const previous = this.liveCaptureLifecycle.get(sessionId);
    if (previous && previous.captureEpoch !== captureEpoch && type !== "recording-started") return;
    if (previous?.captureEpoch === captureEpoch &&
        (previous.type === "recording-failed" || (previous.type === "recording-sealed" && type !== "recording-failed") ||
          (type === "recording-started" && previous.type !== "recording-started"))) return;
    this.liveCaptureLifecycle.set(sessionId, { ...previous, ...message });
    while (this.liveCaptureLifecycle.size > this.maxLiveCaptureSessions) {
      const oldest = this.liveCaptureLifecycle.keys().next().value;
      if (oldest === undefined) break;
      this.liveCaptureLifecycle.delete(oldest);
    }
  }


  notifyDashboardUpdated(): void {
    clearTimeout(this.dashboardUpdateTimer ?? undefined);
    this.dashboardUpdateTimer = setTimeout(() => {
      this.dashboardUpdateTimer = null;
      const message = { type: "dashboard_updated" } satisfies DashboardUpdatedMessage;
      this.broadcastNotification(message);
    }, 100);
  }

  clearDashboardUpdateNotification(): void {
    clearTimeout(this.dashboardUpdateTimer ?? undefined);
    this.dashboardUpdateTimer = null;
  }

  setSessionLapsProvider(fn: () => readonly LapMeta[]): void {
    this._getSessionLaps = fn;
  }
  private _liveEngineerMessageHandler: ((message: LiveEngineerDeliveryStatusV3, ws: ServerWebSocket<WSData>) => void) | null = null;
  setLiveEngineerMessageHandler(handler: ((message: LiveEngineerDeliveryStatusV3, ws: ServerWebSocket<WSData>) => void) | null): void {
    this._liveEngineerMessageHandler = handler;
  }

  /** `true` arrives before the voice line is written, so speech stopped by the listener stops first on the same socket. */
  subscribeCalloutActive(listener: (active: boolean) => void): () => void {
    this.calloutActiveListeners.add(listener);
    return () => { this.calloutActiveListeners.delete(listener); };
  }

  subscribeEngineerSpeechStatus(listener: (status: EngineerSpeechStatusV1) => void): () => void {
    this.engineerSpeechStatusListeners.add(listener);
    return () => { this.engineerSpeechStatusListeners.delete(listener); };
  }

  /** Returns false when no radio sink is connected. */
  sendEngineerSpeech(message: EngineerSpeechV1): boolean {
    return this.sendToRadioSink(JSON.stringify(message), (sink) => { this.engineerSpeechSink = sink; });
  }

  get hasRadioSink(): boolean {
    for (const client of this.clients) if (client.data.radioSink) return true;
    return false;
  }

  /** Fires when the sink that last received engineer speech disconnects, before its callouts settle. */
  subscribeEngineerSpeechSinkLost(listener: () => void): () => void {
    this.engineerSpeechSinkLostListeners.add(listener);
    return () => { this.engineerSpeechSinkLostListeners.delete(listener); };
  }

  /** Voice lines as they are sent to a radio sink. */
  subscribeVoiceLine(listener: (line: Record<string, unknown>) => void): () => void {
    this.voiceLineListeners.add(listener);
    return () => { this.voiceLineListeners.delete(listener); };
  }

  setEngineerConversation(conversation: EngineerConversationV1): void {
    this.engineerConversation = conversation;
    this.sendConversation(conversation);
  }

  private publishCalloutActive(active: boolean): void {
    for (const listener of this.calloutActiveListeners) listener(active);
    // A listener's own send can drop the sink and end the callout before clients hear of it.
    if (active !== this.sentCallouts.size > 0) return;
    this.broadcastNotification({ type: "live-engineer-callout-active", active } satisfies LiveEngineerCalloutActiveV1);
  }

  private trackCallout(deliveryId: string, sink: ServerWebSocket<WSData>): void {
    const wasActive = this.sentCallouts.size > 0;
    const previous = this.sentCallouts.get(deliveryId);
    if (previous) Effect.runFork(Fiber.interrupt(previous.expiry));
    const expiry = Effect.runFork(Effect.sleep(this.calloutActiveMaxMs).pipe(
      Effect.andThen(Effect.sync(() => this.endCallout(deliveryId))),
    ));
    this.sentCallouts.set(deliveryId, { sink, expiry });
    if (!wasActive) this.publishCalloutActive(true);
  }

  private settleCallout(deliveryId: string, sink: ServerWebSocket<WSData>): void {
    const callout = this.sentCallouts.get(deliveryId);
    if (callout?.sink !== sink) return;
    Effect.runFork(Fiber.interrupt(callout.expiry));
    this.endCallout(deliveryId);
  }

  private endCallout(deliveryId: string): void {
    if (this.sentCallouts.delete(deliveryId) && this.sentCallouts.size === 0) this.publishCalloutActive(false);
  }

  setStaleSessionsNotification(payload: Record<string, unknown> | null): void {
    this._staleSessionsNotification = payload;
  }
  setLapReprocessProgress(progress: LapReprocessProgressNotification): void {
    this._lapReprocessProgress = progress.done < progress.total ? progress : null;
    this.broadcastNotification(progress);
  }
  setBackgroundProcessing(source: string, active: boolean): void {
    const wasActive = this.activeBackgroundWork.size > 0;
    if (active) this.activeBackgroundWork.add(source);
    else this.activeBackgroundWork.delete(source);
    const isActive = this.activeBackgroundWork.size > 0;
    if (isActive !== wasActive) this.broadcastNotification({ type: "background-processing", active: isActive } satisfies BackgroundProcessingNotification);
  }
  setClassificationMigrationStatusNotification(payload: ClassificationMigrationStatusNotification): void {
    this._classificationMigrationStatusNotification = payload;
    this.broadcastNotification(payload);
  }
  private telemetryHistory: TelemetryHistoryData = {
    grip: { fl: [], fr: [], rl: [], rr: [] },
    temp: { fl: [], fr: [], rl: [], rr: [] },
    wear: { fl: [], fr: [], rl: [], rr: [] },
    slipAngle: { fl: [], fr: [], rl: [], rr: [] },
    slipRatio: { fl: [], fr: [], rl: [], rr: [] },
    suspension: { fl: [], fr: [], rl: [], rr: [] },
    throttle: [],
    brake: [],
    speed: [],
  };

  get connectedClients(): number {
    return this.clients.size;
  }
  get wantsDevTelemetry(): boolean {
    if (this.forwarder) return this.forwarder.wantsDevTelemetry;
    for (const client of this.clients) if (client.data.devTelemetrySubscribed) return true;
    return false;
  }

  get wantsDevEvents(): boolean {
    return this.devEventSubscribers.size > 0;
  }

  /** Snapshot demand, sampled at most four times per second in every environment. */
  get wantsDevState(): boolean {
    if (this.forwarder) return this.forwarder.wantsDevState && performance.now() >= this.nextDevStateAt;
    return this.devStateSubscribers.size > 0 && performance.now() >= this.nextDevStateAt;
  }

  /** Monotonic count of packets handed to broadcast() — used by status
   *  interval to detect active pipeline flow regardless of source (UDP, ACC
   *  SHM, AC Evo SHM). Reset never; consumers track deltas. */
  get packetCount(): number {
    return this._packetCount;
  }

  setRefreshRate(hz: string): void {
    const rate = parseInt(hz, 10) || 60;
    this.broadcastPeriodMs = 1000 / (rate > 0 ? rate : 60);
    if (this._broadcastTimer) this.startBroadcastTimer();
  }

  /** Returns true when a send failed. */
  private sendLatestTelemetry(ws: ServerWebSocket<WSData>): boolean {
    let sendFailed = false;
    if (this.lastSchemaJson) { try { ws.send(this.lastSchemaJson); } catch { sendFailed = true; } }
    const frameJson = this.serializeLatestFrame();
    if (frameJson) { try { ws.send(frameJson); } catch { sendFailed = true; } }
    return sendFailed;
  }

  /** Returns true when a send failed. */
  private sendConnectState(ws: ServerWebSocket<WSData>): boolean {
    let sendFailed = false;
    if (this.liveSocketPort !== null) { try { ws.send(JSON.stringify(this.liveSocketAdvertisement())); } catch { sendFailed = true; } }
    if (this.lastLmuContextJson) { try { ws.send(this.lastLmuContextJson); } catch { sendFailed = true; } }
    if (this.lastDevPacketJson && ws.data.devTelemetrySubscribed) { try { ws.send(this.lastDevPacketJson); } catch { sendFailed = true; } }
    // Send current session laps so recorded laps survive refresh
    const laps = this._getSessionLaps?.();
    if (laps && laps.length > 0) {
      try { ws.send(JSON.stringify({ type: "session-laps", laps })); } catch { sendFailed = true; }
    }
    if (this.sendPendingNotifications(ws)) sendFailed = true;
    if (this.sendEngineerState(ws)) sendFailed = true;
    return sendFailed;
  }

  /** Returns true when a send failed. */
  private sendPendingNotifications(ws: ServerWebSocket<WSData>): boolean {
    let sendFailed = false;
    // Send stale lap detection notification if any sessions need reprocessing
    if (this._staleSessionsNotification) {
      try { ws.send(JSON.stringify(this._staleSessionsNotification)); } catch { sendFailed = true; }
    }
    if (this._classificationMigrationStatusNotification) {
      try { ws.send(JSON.stringify(this._classificationMigrationStatusNotification)); } catch { sendFailed = true; }
    }
    if (this._lapReprocessProgress) {
      try { ws.send(JSON.stringify(this._lapReprocessProgress)); } catch { sendFailed = true; }
    }
    if (this.activeBackgroundWork.size > 0) {
      try { ws.send(JSON.stringify({ type: "background-processing", active: true } satisfies BackgroundProcessingNotification)); } catch { sendFailed = true; }
    }
    for (const lifecycle of this.liveCaptureLifecycle.values()) {
      try { ws.send(JSON.stringify(lifecycle)); } catch { sendFailed = true; }
    }
    return sendFailed;
  }

  private sendConversation(conversation: EngineerConversationV1): void {
    const payload = JSON.stringify(conversation);
    for (const client of this.clients) {
      if (!client.data.conversationAccess || client.data.telemetryOnly) continue;
      try { client.send(payload); } catch { this.dropClient(client); }
    }
  }

  /** Returns true when a send failed. */
  private sendEngineerState(ws: ServerWebSocket<WSData>): boolean {
    try {
      if (this.engineerConversation && ws.data.conversationAccess) ws.send(JSON.stringify(this.engineerConversation));
      if (this.sentCallouts.size > 0) ws.send(JSON.stringify({ type: "live-engineer-callout-active", active: true } satisfies LiveEngineerCalloutActiveV1));
      return false;
    } catch { return true; }
  }

  addClient(ws: ServerWebSocket<WSData>): void {
    this.expireIdleFrame();
    this.clients.add(ws);
    let sendFailed = this.sendLatestTelemetry(ws);
    if (ws.data.telemetryOnly) {
      if (sendFailed) this.dropClient(ws);
      else if (this.clients.size === 1) this.startBroadcastTimer();
      return;
    }
    if (this.sendConnectState(ws)) sendFailed = true;
    if (!sendFailed && this._strategySnapshotProvider) {
      const provider = this._strategySnapshotProvider;
      void provider().then((message) => {
        if (!message || !this.clients.has(ws)) return;
        try { ws.send(JSON.stringify(message)); } catch { this.dropClient(ws); }
      }).catch(() => {});
    }
    if (sendFailed) {
      this.dropClient(ws);
      return;
    }
    console.log(`[WS] Client connected${ws.data.radioSink ? " (radio)" : ""}. Active: ${this.clients.size}`);
    if (this.clients.size === 1) this.startBroadcastTimer(); // first client — start pushing
  }

  removeClient(ws: ServerWebSocket<WSData>): void {
    this.dropClient(ws);
  }

  private dropClient(ws: ServerWebSocket<WSData>): void {
    if (!this.clients.delete(ws)) return;
    this.devStateSubscribers.delete(ws);
    this.devEventSubscribers.delete(ws);
    if (this.clients.size === 0) this.stopBroadcastTimer(); // no clients — stop pushing
    console.log(`[WS] Client disconnected. Active: ${this.clients.size}`);
    if (this.engineerSpeechSink === ws) {
      this.engineerSpeechSink = null;
      for (const listener of this.engineerSpeechSinkLostListeners) listener();
    }
    for (const deliveryId of [...this.sentCallouts.keys()]) this.settleCallout(deliveryId, ws);
  }

  disconnectClients(code = 1012, reason = "Server restart simulation"): void {
    for (const client of this.clients) {
      try {
        client.close(code, reason);
      } catch {
        this.dropClient(client);
      }
    }
  }

  getGripHistory(): GripHistoryData {
    return this.gripHistory;
  }

  getTelemetryHistory(): TelemetryHistoryData {
    return this.telemetryHistory;
  }

  /**
   * Broadcast server status so clients stay in sync without polling.
   * Fired every 1s from the UDP listener's interval timer.
   */
  broadcastStatus(status: {
    telemetryPps: number;
    udpPps: number;
    isRaceOn: boolean;
    droppedPackets: number;
    udpPort: number;
    detectedGame: { id: string; name: string } | null;
    currentSession: {
      id: number;
      carId: string;
      trackId: string;
    } | null;
  }): void {
    this.expireIdleFrame();
    if (this.clients.size === 0) return;
    const json = JSON.stringify({ type: "status", ...status });
    for (const client of this.clients) {
      try { client.send(json); } catch { this.dropClient(client); }
    }
  }

  /**
   * Broadcast an arbitrary JSON notification to all connected clients.
   * Used for update-available and other server-initiated events.
   */
  broadcastNotification(payload: Record<string, unknown>): void {
    if (this.forwarder) {
      this.forwarder.notification(payload);
      return;
    }
    this.retainLiveCaptureLifecycle(payload);
    if (this.clients.size === 0) return;
    const json = JSON.stringify(payload);
    if (payload.type === "live-engineer-voice-line") {
      const deliveryId = String(payload.deliveryId ?? "");
      const sent = this.sendToRadioSink(json, (sink) => this.trackCallout(deliveryId, sink));
      if (sent) for (const listener of this.voiceLineListeners) listener(payload);
      else console.warn(`[WS] No radio client connected; dropped voice line ${deliveryId}`);
      return;
    }
    if (payload.type === "proximity-beep") {
      this.sendToRadioSink(json);
      return;
    }
    // Dropping the radio sink broadcasts too, so it waits until every client has this message.
    const failed: ServerWebSocket<WSData>[] = [];
    for (const client of this.clients) {
      try { client.send(json); } catch { failed.push(client); }
    }
    for (const client of failed) this.dropClient(client);
  }

  /** Radio audio plays on exactly one sink so it is never heard twice. */
  private sendToRadioSink(json: string, beforeSend?: (sink: ServerWebSocket<WSData>) => void): boolean {
    for (const client of this.clients) {
      if (client.data.radioSink !== true) continue;
      beforeSend?.(client);
      if (!this.clients.has(client)) continue;
      try { client.send(json); return true; } catch { this.dropClient(client); }
    }
    return false;
  }

  broadcastDevEvent(event: PipelineEvent): void {
    if (this.devEventSubscribers.size === 0) return;
    let payload = event.payload;
    if (payload && typeof payload === "object") {
      const record = payload as Record<string, unknown>;
      if (!event.durable && Array.isArray(record.events) && record.events.length === 0) return;
      if ("semanticFrame" in record) { const { semanticFrame: _semanticFrame, ...rest } = record; payload = rest; }
    }
    const json = JSON.stringify(
      { type: "dev-pipeline-event", event: { ...event, payload } } satisfies DevPipelineEventMessageV1,
      (_key, value) => (typeof value === "bigint" ? Number(value) : value),
    );
    for (const client of this.devEventSubscribers) { try { client.send(json); } catch { this.dropClient(client); } }
  }

  broadcastDevState(payload: Record<string, unknown>): void {
    if (!this.wantsDevState) return;
    this.nextDevStateAt = performance.now() + 250;
    if (this.forwarder) {
      this.forwarder.devState(payload);
      return;
    }
    const json = JSON.stringify({ type: "dev-state", ...payload });
    for (const client of this.devStateSubscribers) { try { client.send(json); } catch { this.dropClient(client); } }
  }

  /** Telemetry relayed from a live worker; clients attached to its live socket already have it. */
  publishRemoteTelemetry(projection: LiveTelemetryUpdate): void {
    this.publishTelemetry(projection);
    this.remoteTelemetry = true;
  }

  recordRemotePackets(count: number, samples: readonly TelemetryPacket[]): void {
    this._packetCount += count;
    for (const sample of samples) this.sampleHistory(sample);
  }

  clearRemoteTelemetry(): void {
    if (!this.remoteTelemetry) return;
    this.remoteTelemetry = false;
    this.clearFrame();
    this.sendTelemetryIdle();
  }

  private clearFrame(): void {
    this.lastFrame = null;
    this.lastFrameJson = null;
    this.lastDevPacketJson = null;
  }

  private sendTelemetryIdle(): void {
    const json = JSON.stringify({ type: "telemetry-idle" });
    for (const client of this.clients) {
      if (client.data.liveSocketAttached) continue;
      try { client.send(json); } catch { this.dropClient(client); }
    }
  }

  private setLiveSocketAttached(ws: ServerWebSocket<WSData>, attached: boolean): void {
    const wasAttached = ws.data.liveSocketAttached === true;
    ws.data.liveSocketAttached = attached;
    if (attached || !wasAttached) return;
    if (this.lastSchemaJson) ws.send(this.lastSchemaJson);
    ws.send(this.serializeLatestFrame() ?? JSON.stringify({ type: "telemetry-idle" }));
  }

  publishTelemetry(projection: LiveTelemetryUpdate): void {
    this.remoteTelemetry = false;
    this.forwarder?.telemetry(projection);
    if (projection.schema) {
      if (this.liveSimulator !== projection.schema.simulator) {
        this.lastLmuContextJson = null;
        this.lastLmuContextSessionKey = null;
        this.lastLmuContextStatus = "";
        this.lastLmuContextAt = 0;
      }
      this.liveSimulator = projection.schema.simulator;
      this.lastSchemaJson = JSON.stringify(projection.schema);
      this.pendingSchemaJson = this.clients.size > 0 ? this.lastSchemaJson : null;
      if (this.lastFrame?.schemaId !== projection.schema.schemaId) {
        this.lastFrame = null;
        this.lastFrameJson = null;
      }
    }
    if (projection.frame) {
      this.lastProjectionAt = Date.now();
      this.lastFrame = { ...projection.frame, context: structuredClone(projection.frame.context) };
      this.lastFrameJson = null;
    }
  }

  expireIdleFrame(): void {
    // Sources stop producing frames after leaving a session; replaying the last
    // frame would keep clients (radar beeps, dashboards) in that session. FM goes
    // silent during pit service, so its frame stays. Keep the schema so the
    // projector can resume without emitting it again.
    // Remote frames expire where they are produced: a blocked main thread has not
    // read the newest ones yet.
    if (this.remoteTelemetry || this.liveSimulator === "fm-2023" || !this.lastFrame || Date.now() - this.lastProjectionAt < IDLE_FRAME_EXPIRY_MS) return;
    this.clearFrame();
    this.sendTelemetryIdle();
    this.forwarder?.idle();
  }

  /** Publish LMU scoring context separately from compact telemetry frames, throttled for active snapshots. */
  publishLmuContext(context: LmuLiveContext): void {
    const now = Date.now();
    const sessionChanged = context.key.sessionKey !== this.lastLmuContextSessionKey;
    const statusChanged = context.status !== this.lastLmuContextStatus;
    const urgent = statusChanged || sessionChanged || context.status !== "active";
    if (!urgent && now - this.lastLmuContextAt < LMU_CONTEXT_PUBLISH_INTERVAL_MS) return;
    if (this.forwarder) {
      this.rememberLmuContext(context, now);
      this.forwarder.lmuContext(context);
      return;
    }
    this.sendLmuContext(context, now);
  }

  /** Sends a live worker's context, which that worker already throttled. */
  publishRemoteLmuContext(context: LmuLiveContext): void {
    this.sendLmuContext(context, Date.now());
  }

  private sendLmuContext(context: LmuLiveContext, now: number): void {
    const json = JSON.stringify({ type: "lmu-context", lmu: encodeLmuContext(context) });
    this.lastLmuContextJson = json;
    this.rememberLmuContext(context, now);
    for (const client of this.clients) { try { client.send(json); } catch { this.dropClient(client); } }
  }

  private rememberLmuContext(context: LmuLiveContext, now: number): void {
    this.lastLmuContextSessionKey = context.key.sessionKey;
    this.lastLmuContextStatus = context.status;
    this.lastLmuContextAt = now;
  }

  /** Clear only the LMU generation that lost its player/native source. */

  invalidateLmuTelemetry(context: LmuLiveContext): void {
    if (this.lastLmuContextSessionKey === context.key.sessionKey) {
      this.lastLmuContextSessionKey = null;
      const frame = this.lastFrame;
      if (frame) {
        this.publishTelemetry({ frame: {
          ...frame, receivedAtMs: Date.now(), values: frame.values.map(() => null),
          states: Object.fromEntries(frame.values.map((_, index) => [index, "missing" as const])),
          freshness: undefined, context: {},
        } });
      }
    }
    this.publishLmuContext(context);
  }

  private serializeLatestFrame(): string | null {
    if (!this.lastFrameJson && this.lastFrame) this.lastFrameJson = JSON.stringify(this.lastFrame);
    return this.lastFrameJson;
  }

  handleMessage(ws: ServerWebSocket<WSData>, message: string | Buffer): void {
    let parsed: unknown;
    try { parsed = JSON.parse(typeof message === "string" ? message : message.toString()); } catch { parsed = null; }
    if (isLiveEngineerDeliveryStatusV3(parsed)) {
      this._liveEngineerMessageHandler?.(parsed, ws);
      if (parsed.status !== "started") this.settleCallout(parsed.deliveryId, ws);
      return;
    }
    if (isEngineerSpeechStatusV1(parsed)) {
      if (ws.data.radioSink) for (const listener of this.engineerSpeechStatusListeners) listener(parsed);
      return;
    }
    if (isLiveSocketAttachmentMessageV1(parsed)) {
      this.setLiveSocketAttached(ws, parsed.attached);
      return;
    }
    if (!isDevTelemetryControlMessageV1(parsed)) {
      ws.send(JSON.stringify({ type: "subscription", channel: "dev-telemetry", subscribed: false, error: "invalid-message" } satisfies DevTelemetrySubscriptionMessageV1)); return;
    }
    const control = parsed as DevTelemetryControlMessageV1;
    if (control.channel === "dev-state") {
      const subscribed = control.type === "subscribe" && this.clients.has(ws);
      if (subscribed) this.devStateSubscribers.add(ws);
      else this.devStateSubscribers.delete(ws);
      ws.send(JSON.stringify({ type: "subscription", channel: "dev-state", subscribed } satisfies DevTelemetrySubscriptionMessageV1));
      return;
    }
    if (control.channel === "dev-events") {
      const subscribed = control.type === "subscribe" && this.clients.has(ws);
      if (subscribed) this.devEventSubscribers.add(ws);
      else this.devEventSubscribers.delete(ws);
      ws.send(JSON.stringify({ type: "subscription", channel: "dev-events", subscribed } satisfies DevTelemetrySubscriptionMessageV1));
      return;
    }
    // Raw is a user-facing page in compiled builds; stream only to subscribers.
    ws.data.devTelemetrySubscribed = control.type === "subscribe";
    ws.send(JSON.stringify({ type: "subscription", channel: "dev-telemetry", subscribed: ws.data.devTelemetrySubscribed } satisfies DevTelemetrySubscriptionMessageV1));
    if (ws.data.devTelemetrySubscribed && this.lastDevPacketJson) ws.send(this.lastDevPacketJson);
  }

  stageDevTelemetry(packet: TelemetryPacket): void {
    if (this.forwarder) {
      this.forwarder.devTelemetry(packet);
      return;
    }
    this.lastDevPacketJson = JSON.stringify({ type: "dev-telemetry", protocolVersion: 1, packet: encodeLmuPacket(packet) } satisfies DevTelemetryPacketMessageV1);
  }

  flushLatest(): void { this._pushToClients(); }

  // Latest state — written by packet handler, read by broadcast timer
  private _broadcastTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Store the latest telemetry packet and sample history.
   * Does NOT send to clients — the broadcast timer handles that.
   */
  broadcast(
    packet: TelemetryPacket,
    _sectors?: LiveSectorData | null,
    _pit?: LivePitData | null,
    _liveIssues?: TuneIssue[],
    _inputMarkers?: LiveInputMarkers | null,
  ): void {
    this._packetCount++;
    if (this.forwarder) {
      this.forwarder.packet(packet);
      return;
    }
    if (++this.gripSampleCounter % HISTORY_SAMPLE_INTERVAL === 0) this.sampleHistory(packet);
  }

  private sampleHistory(packet: TelemetryPacket): void {
    const h = this.gripHistory;
    const slipFL = Math.abs(packet.TireCombinedSlipFL);
    const slipFR = Math.abs(packet.TireCombinedSlipFR);
    const slipRL = Math.abs(packet.TireCombinedSlipRL);
    const slipRR = Math.abs(packet.TireCombinedSlipRR);
    pushFourWheelSample(h, slipFL, slipFR, slipRL, slipRR);

    const t = this.telemetryHistory;
    pushFourWheelSample(t.grip, slipFL, slipFR, slipRL, slipRR);
    pushFourWheelSample(t.temp, packet.TireTempFL, packet.TireTempFR, packet.TireTempRL, packet.TireTempRR);
    pushFourWheelSample(t.wear, packet.TireWearFL, packet.TireWearFR, packet.TireWearRL, packet.TireWearRR);
    pushFourWheelSample(t.slipAngle, packet.TireSlipAngleFL, packet.TireSlipAngleFR, packet.TireSlipAngleRL, packet.TireSlipAngleRR);
    pushFourWheelSample(t.slipRatio, packet.TireSlipRatioFL, packet.TireSlipRatioFR, packet.TireSlipRatioRL, packet.TireSlipRatioRR);
    pushFourWheelSample(t.suspension, packet.NormSuspensionTravelFL, packet.NormSuspensionTravelFR, packet.NormSuspensionTravelRL, packet.NormSuspensionTravelRR);
    t.throttle.push(packet.Accel / 255);
    t.brake.push(packet.Brake / 255);
    t.speed.push(packet.Speed * 2.23694);
    if (t.throttle.length > GRIP_MAX_SAMPLES) { t.throttle.shift(); t.brake.shift(); t.speed.shift(); }
  }

  /** Start a deadline-based broadcast loop that preserves fractional periods. */
  private startBroadcastTimer(): void {
    this.stopBroadcastTimer();
    const periodMs = this.broadcastPeriodMs;
    let nextBroadcastAt = performance.now() + periodMs;
    const tick = () => {
      this._pushToClients();
      nextBroadcastAt += periodMs;
      const now = performance.now();
      if (nextBroadcastAt <= now) nextBroadcastAt += (Math.floor((now - nextBroadcastAt) / periodMs) + 1) * periodMs;
      this._broadcastTimer = setTimeout(tick, Math.max(0, nextBroadcastAt - now));
    };
    this._broadcastTimer = setTimeout(tick, periodMs);
  }

  /** Stop the broadcast timer. */
  private stopBroadcastTimer(): void {
    if (this._broadcastTimer) {
      clearTimeout(this._broadcastTimer);
      this._broadcastTimer = null;
    }
  }

  private pushToClient(client: ServerWebSocket<WSData>, schemaJson: string | null, frameJson: string | null): void {
    try {
      if (!(this.remoteTelemetry && client.data.liveSocketAttached)) {
        if (schemaJson) client.send(schemaJson);
        if (frameJson) client.send(frameJson);
      }
      if (this.lastDevPacketJson && client.data.devTelemetrySubscribed) client.send(this.lastDevPacketJson);
    } catch { this.dropClient(client); }
  }

  private _pushToClients(): void {
    this.expireIdleFrame();
    if (this.clients.size === 0) return;
    const frameJson = this.serializeLatestFrame();
    const schemaJson = this.pendingSchemaJson;
    for (const client of this.clients) {
      this.pushToClient(client, schemaJson, frameJson);
    }
    this.pendingSchemaJson = null;
  }
}

const wsManagerKey = Symbol.for("@raceiq/backend-core/runtime/websocket-manager");
const sharedManagers = globalThis as typeof globalThis & Record<symbol, WebSocketManager | undefined>;
export const wsManager = sharedManagers[wsManagerKey] ??= new WebSocketManager();
