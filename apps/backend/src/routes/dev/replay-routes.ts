import { Hono } from "hono";
import { getGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { getTelemetryVariable } from "@raceiq/shared/telemetry/catalog/query";
import type { LiveTelemetryDefinitionV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LiveSectorData } from "@raceiq/shared/racing/live/types";
import { queryLapTelemetryBySemanticId } from "@raceiq/backend-core/telemetry/replay";
import { encodeLiveFrame, encodeLiveSchema } from "@raceiq/telemetry-core/telemetry/live-wire";
import { readRecordedTelemetry } from "../../session-capture/replay-packets";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import { SectorTracker } from "@raceiq/backend-core/live-strategy/sector-tracker";
import { SegmentTracker } from "@raceiq/backend-core/live-strategy/segment-tracker";
import { resolveTrackBoundaryReference } from "@raceiq/backend-core/lap-analysis/insights";
import { PitTracker } from "@raceiq/race-strategy-core/server";
import { InputMarkerTracker, markerLapDistanceM } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { GapTrendTracker } from "@raceiq/live-engineer-core/gap-trend";
import { semanticFrameTimeMs } from "@raceiq/live-engineer-core/proximity-radar";
import { normalizeTelemetryPacket } from "@raceiq/telemetry-core/telemetry/normalization";
import { getPacketTireCompound, getTireThresholds, type TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { getTireThresholdOverrides, loadSettings } from "@raceiq/runtime-config/settings";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { resolveRecordingGameId, resolveRecordingPath } from "./recording-support";

const DEFAULT_PACKET_LIMIT = 160;
const DEFAULT_INTERVAL_MS = 24;

function boundedInteger(value: string | undefined, fallback: number, minimum: number, maximum: number): number {
  const parsed = value === undefined ? Number.NaN : Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
}

function timestampMilliseconds(timestamp: { domain: string; milliseconds?: number }): number {
  return timestamp.domain === "monotonic" ? 0 : (timestamp.milliseconds ?? 0);
}

interface ReplayLapWindow {
  start: number;
  end: number;
  hasPitRoad: boolean;
}

interface ReplayReferenceLap {
  packets: TelemetryPacket[];
  lapTime: number;
  lapNumber: number;
}

/** First lap with a lap before and after it in the recording, so it is neither a join fragment nor unfinished. */
function firstCompleteLap(packets: readonly TelemetryPacket[]): ReplayReferenceLap | null {
  let start = 0;
  for (let index = 1; index < packets.length; index++) {
    if (packets[index]!.LapNumber === packets[index - 1]!.LapNumber) continue;
    if (start > 0 && packets[index]!.LastLap > 0) {
      return { packets: packets.slice(start, index), lapTime: packets[index]!.LastLap, lapNumber: packets[start]!.LapNumber };
    }
    start = index;
  }
  return null;
}

function replayLapKey(packet: TelemetryPacket, lapNumber: number): string {
  return `${packet.sessionUID ?? "unknown"}:${lapNumber}`;
}

function justCompletedLap(packet: TelemetryPacket): boolean {
  return packet.CurrentLap >= 0 && packet.CurrentLap <= 5 && packet.LastLap > 10;
}

function indexReplayLaps(packets: readonly TelemetryPacket[]): { windows: Map<string, ReplayLapWindow>; completedTimeByLap: Map<string, number> } {
  const windows = new Map<string, ReplayLapWindow>();
  const completedTimeByLap = new Map<string, number>();
  let activeKey: string | null = null;

  for (let index = 0; index < packets.length; index++) {
    const packet = packets[index]!;
    const key = replayLapKey(packet, packet.LapNumber);
    if (key !== activeKey) {
      if (activeKey) windows.get(activeKey)!.end = index;
      windows.set(key, {
        start: index,
        end: packets.length,
        hasPitRoad: packet.iracing?.onPitRoad === true,
      });
      activeKey = key;
    } else if (packet.iracing?.onPitRoad) {
      windows.get(key)!.hasPitRoad = true;
    }

    if (justCompletedLap(packet)) {
      completedTimeByLap.set(replayLapKey(packet, packet.LapNumber - 1), packet.LastLap);
    }
  }
  return { windows, completedTimeByLap };
}

function isUsableReferenceWindow(window: ReplayLapWindow | undefined): window is ReplayLapWindow {
  return window !== undefined && !window.hasPitRoad && window.end - window.start >= 2;
}

function selectIRacingReferenceLap(packets: readonly TelemetryPacket[]): { packets: TelemetryPacket[]; lapTime: number } | null {
  const { windows, completedTimeByLap } = indexReplayLaps(packets);
  let best: { window: ReplayLapWindow; lapTime: number } | null = null;
  for (const [key, lapTime] of completedTimeByLap) {
    const window = windows.get(key);
    if (!isUsableReferenceWindow(window) || (best && lapTime >= best.lapTime)) continue;
    best = { window, lapTime };
  }
  return best ? { packets: packets.slice(best.window.start, best.window.end), lapTime: best.lapTime } : null;
}

/** Trackers see every recorded frame, as they would live; only publishing is downsampled. */
class ReplayInputMarkers {
  private readonly tracker: InputMarkerTracker;
  private readonly sectorTracker: SectorTracker;
  private reference: ReplayReferenceLap | null;

  constructor(tracker: InputMarkerTracker, sectorTracker: SectorTracker, reference: ReplayReferenceLap | null) {
    this.tracker = tracker;
    this.sectorTracker = sectorTracker;
    this.reference = reference;
  }

  feed(packet: TelemetryPacket, sectors: LiveSectorData | null) {
    const trackLength = this.sectorTracker.getTrackLength();
    this.seedReference(packet, trackLength);
    const lapDistanceM = markerLapDistanceM(packet, sectors, trackLength, this.sectorTracker.getLapDistStart());
    return this.tracker.feed(packet, lapDistanceM, trackLength);
  }

  // The loop has normalized the reference lap's packets by the time the next lap starts.
  private seedReference(packet: TelemetryPacket, trackLength: number): void {
    const reference = this.reference;
    if (!reference || trackLength <= 0 || packet.LapNumber <= reference.lapNumber) return;
    this.reference = null;
    this.tracker.onLapComplete(
      { packets: reference.packets, lapDistStart: reference.packets[0]!.DistanceTraveled, lapTime: reference.lapTime, isValid: true, classification: null },
      trackLength,
    );
  }
}

function broadcastReplayStatus(gameId: GameId, intervalMs: number): void {
  wsManager.broadcastStatus({
    udpPps: 0,
    telemetryPps: intervalMs > 0 ? Math.round(1000 / intervalMs) : 0,
    isRaceOn: true,
    droppedPackets: 0,
    udpPort: 0,
    detectedGame: {
      id: gameId,
      name: getGame(gameId).displayName,
    },
    currentSession: null,
  });
}

async function createReplaySectorTracker(gameId: GameId, packets: readonly TelemetryPacket[]): Promise<SectorTracker> {
  const sectorTracker = new SectorTracker();
  await sectorTracker.reset(packets[0]!.trackId, gameId, packets[0]!.carId);
  const referenceLap = gameId === "iracing" ? selectIRacingReferenceLap(packets) : null;
  if (referenceLap) sectorTracker.updateRefLap(referenceLap.packets, referenceLap.lapTime);
  return sectorTracker;
}

// Every registered game maps brake, throttle and lap distance; browser tests use `unsupported` to reach the unsupported state.
function createReplayInputMarkers(
  gameId: GameId,
  packets: readonly TelemetryPacket[],
  sectorTracker: SectorTracker,
  unsupported: boolean,
): ReplayInputMarkers {
  const tracker = unsupported ? new InputMarkerTracker(null, () => false) : new InputMarkerTracker();
  tracker.reset({ gameId, trackIdentity: String(packets[0]!.trackId), carIdentity: String(packets[0]!.carId) }, sectorTracker.getTrackLength());
  return new ReplayInputMarkers(tracker, sectorTracker, firstCompleteLap(packets));
}

function createReplayPitTracker(game: ServerGameAdapter): PitTracker {
  const pitTracker = new PitTracker();
  pitTracker.reset();
  pitTracker.setTireWearAvailable(resolveAnalysisTelemetry(game).tireWearRate.source !== "unavailable");
  return pitTracker;
}

/** Source index of the next frame to publish; both ends of the recording are preserved when downsampling. */
function nextPublishedSourceIndex(published: number, sampleCount: number, sourceCount: number): number {
  const downsampled = sampleCount < sourceCount && sampleCount > 1;
  return downsampled ? Math.round((published * (sourceCount - 1)) / (sampleCount - 1)) : published;
}

async function pause(milliseconds: number): Promise<void> {
  if (milliseconds <= 0) return;
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, milliseconds);
  await promise;
}

export const replayRoutes = new Hono()
  .get("/api/dev/laps/:id/live-telemetry", async (c) => {
    const lapId = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isSafeInteger(lapId) || lapId < 1) return c.json({ error: "Invalid lap id" }, 400);
    const ids = c.req
      .query("semanticIds")
      ?.split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    if (!ids?.length) return c.json({ error: "semanticIds query parameter is required" }, 400);
    try {
      const replay = await queryLapTelemetryBySemanticId(lapId, ids);
      if (!replay || replay.envelopes.length === 0) return c.json({ error: "Lap not found" }, 404);
      const first = replay.envelopes[0];
      const definitions: LiveTelemetryDefinitionV1[] = ids.map((semanticId) => ({
        semanticId,
        unit: getTelemetryVariable(semanticId).canonicalUnit,
        mappingStatus: "direct",
        schemaVersion: first.catalogSchemaVersion,
        limitations: [],
      }));
      const schema = encodeLiveSchema(definitions, {
        schemaId: `replay-${lapId}-${first.catalogHash.slice(0, 16)}`,
        simulator: first.simulator,
        catalogVersion: first.catalogVersion,
        catalogHash: first.catalogHash,
        catalogSchemaVersion: first.catalogSchemaVersion,
        parserVersion: first.parserVersion,
        resolverVersion: first.resolverVersion,
        derivationVersion: first.derivationVersion,
      });
      const frames = replay.envelopes.map((envelope) =>
        encodeLiveFrame({
          schemaId: schema.schemaId,
          streamId: `replay-${lapId}`,
          sessionId: Number(envelope.sessionId),
          sequence: Number(envelope.sequence),
          observedAt: envelope.observedAt.domain === "monotonic" ? { domain: "wall-clock", milliseconds: timestampMilliseconds(envelope.receivedAt) } : envelope.observedAt,
          receivedAtMs: timestampMilliseconds(envelope.receivedAt),
          values: envelope.values,
          context: {},
          ...(envelope.lmu ? { lmu: envelope.lmu } : {}),
        }),
      );
      return c.json({ schema, frames });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Replay failed" }, 400);
    }
  })
  .post("/api/dev/replay/:recordingName", async (c) => {
    const recordingName = c.req.param("recordingName");
    const recordingPath = resolveRecordingPath(recordingName);
    if (!recordingPath.ok) {
      return c.json({ error: recordingPath.error }, recordingPath.status);
    }

    const gameId = resolveRecordingGameId(recordingName);
    if (!gameId) {
      return c.json({ error: "Could not determine recording game" }, 400);
    }

    const packetLimit = boundedInteger(c.req.query("packets"), DEFAULT_PACKET_LIMIT, 2, 600);
    const intervalMs = boundedInteger(c.req.query("intervalMs"), DEFAULT_INTERVAL_MS, 0, 100);
    const recorded = readRecordedTelemetry(gameId, recordingPath.path);
    if (recorded.packets.length === 0) {
      return c.json({ error: "No telemetry packets found in recording" }, 400);
    }
    // Preserve both ends of recording when downsampling. Event-bearing frames
    // often occur near session end (pit entry/exit); modulo sampling can drop
    // them entirely and make browser replay claim fixture lacks transition.
    const sourcePackets = recorded.packets;
    const sampleCount = Math.min(packetLimit, sourcePackets.length);

    broadcastReplayStatus(gameId, intervalMs);

    const sectorTracker = await createReplaySectorTracker(gameId, sourcePackets);
    const inputMarkers = createReplayInputMarkers(gameId, sourcePackets, sectorTracker, c.req.query("inputMarkers") === "unsupported");
    const game = getServerGame(gameId);
    const pitTracker = createReplayPitTracker(game);
    const projector = new LiveTelemetryProjector();
    const gapTrends = new GapTrendTracker();
    const segmentTracker = new SegmentTracker();
    await segmentTracker.reset(gameId, String(sourcePackets[0]!.trackId));
    gapTrends.setTrackSegments(segmentTracker.trackSegments);
    const boundary = gameId === "ac-evo" ? resolveTrackBoundaryReference(gameId, String(sourcePackets[0]!.trackId)) : null;
    gapTrends.setTrackCorridor(boundary?.source === "track-data" ? boundary.corridor : null);
    const replaySessionId = 0;

    loadSettings();
    // Fed only the published frames, brake and throttle points land up to a second off.
    let published = 0;
    for (let sourceIndex = 0; sourceIndex < sourcePackets.length && published < sampleCount; sourceIndex++) {
      const packet = sourcePackets[sourceIndex]!;
      const publish = sourceIndex === nextPublishedSourceIndex(published, sampleCount, sourcePackets.length);
      if (publish) wsManager.stageDevTelemetry(structuredClone(packet));
      normalizeTelemetryPacket(packet, game.suspensionTravelRangeMm);
      const compounds: [string, string, string, string] = [0, 1, 2, 3].map((wheel) => getPacketTireCompound(packet, wheel)) as [string, string, string, string];
      const thresholds = compounds.map((compound) => getTireThresholds(getTireThresholdOverrides(), gameId, compound)) as [TireThresholds, TireThresholds, TireThresholds, TireThresholds];
      const sectors = sectorTracker.feed(packet);
      const pit = pitTracker.feed(packet, sectorTracker.getTrackLength(), sectorTracker.getLapDistStart(), thresholds);
      const markers = inputMarkers.feed(packet, sectors);
      const trackLengthM = sectorTracker.getTrackLength();
      const segments = segmentTracker.feed(packet, markerLapDistanceM(packet, sectors, trackLengthM, sectorTracker.getLapDistStart()), trackLengthM);
      if (!publish) continue;
      const projection = projector.project({
        packet,
        sessionId: replaySessionId,
        sectors,
        pit,
        inputMarkers: markers,
        segments,
        receivedAtMs: Date.now(),
      });
      const gapTrend = projection.radarFrame ? gapTrends.feed(projection.radarFrame, semanticFrameTimeMs(projection.radarFrame)) : null;
      if (gapTrend && projection.frame) projection.frame = { ...projection.frame, context: { ...projection.frame.context, gapTrend } };
      published++;
      wsManager.publishTelemetry(projection);
      if (packet.lmuContext) wsManager.publishLmuContext(packet.lmuContext);
      wsManager.broadcast(packet, sectors, pit);
      await pause(intervalMs);
    }

    wsManager.broadcastNotification({
      type: "dev-replay-complete",
      gameId,
      recordingName,
      packetCount: sampleCount,
    });

    return c.json({
      ok: true,
      gameId,
      recordingName,
      sourcePacketCount: recorded.packets.length,
      replayedPacketCount: sampleCount,
      carModel: recorded.carModel,
      trackName: recorded.trackName,
    });
  })
  .post("/api/dev/disconnect", (c) => {
    const disconnectedClients = wsManager.connectedClients;
    wsManager.disconnectClients();
    return c.json({ ok: true, disconnectedClients });
  });
