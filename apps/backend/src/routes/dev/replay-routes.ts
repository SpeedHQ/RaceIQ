import { Hono } from "hono";
import { getGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { getTelemetryVariable } from "@raceiq/shared/telemetry/catalog/query";
import type { LiveTelemetryDefinitionV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { queryLapTelemetryBySemanticId } from "@raceiq/backend-core/telemetry/replay";
import { encodeLiveFrame, encodeLiveSchema } from "@raceiq/telemetry-core/telemetry/live-wire";
import { readRecordedTelemetry } from "../../session-capture/replay-packets";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { SectorTracker } from "@raceiq/backend-core/live-strategy/sector-tracker";
import { PitTracker } from "@raceiq/backend-core/live-strategy/pit-tracker";
import { InputMarkerTracker } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { normalizeTelemetryPacket } from "@raceiq/telemetry-core/telemetry/normalization";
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

/** First lap with a lap before and after it in the recording, so it is neither a join fragment nor unfinished. */
function firstCompleteLap(packets: readonly TelemetryPacket[]): { packets: TelemetryPacket[]; lapTime: number; lapNumber: number } | null {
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

function selectIRacingReferenceLap(packets: readonly TelemetryPacket[]): { packets: TelemetryPacket[]; lapTime: number } | null {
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

    if (packet.CurrentLap >= 0 && packet.CurrentLap <= 5 && packet.LastLap > 10) {
      completedTimeByLap.set(replayLapKey(packet, packet.LapNumber - 1), packet.LastLap);
    }
  }

  let best: { window: ReplayLapWindow; lapTime: number } | null = null;
  for (const [key, lapTime] of completedTimeByLap) {
    const window = windows.get(key);
    if (!window || window.hasPitRoad || window.end - window.start < 2 || (best && lapTime >= best.lapTime)) {
      continue;
    }
    best = { window, lapTime };
  }
  return best
    ? {
        packets: packets.slice(best.window.start, best.window.end),
        lapTime: best.lapTime,
      }
    : null;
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
    const downsampled = sampleCount < sourcePackets.length && sampleCount > 1;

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

    const sectorTracker = new SectorTracker();
    await sectorTracker.reset(sourcePackets[0]!.trackId, gameId, sourcePackets[0]!.carId);
    if (gameId === "iracing") {
      const referenceLap = selectIRacingReferenceLap(recorded.packets);
      if (referenceLap) {
        sectorTracker.updateRefLap(referenceLap.packets, referenceLap.lapTime);
      }
    }
    const pitTracker = new PitTracker();
    // Every registered game maps brake, throttle and lap distance; browser tests use this to reach the unsupported state.
    const inputMarkerTracker = c.req.query("inputMarkers") === "unsupported"
      ? new InputMarkerTracker(null, () => false)
      : new InputMarkerTracker();
    inputMarkerTracker.reset({ gameId, trackIdentity: String(sourcePackets[0]!.trackId), carIdentity: String(sourcePackets[0]!.carId) }, sectorTracker.getTrackLength());
    const game = getServerGame(gameId);
    const referenceLap = firstCompleteLap(sourcePackets);
    let referenceSeeded = false;
    const projector = new LiveTelemetryProjector();
    const replaySessionId = 0;

    pitTracker.reset();
    pitTracker.setTireThresholds(game.tireHealthThresholds.yellow);
    pitTracker.setTireWearAvailable(resolveAnalysisTelemetry(game).tireWearRate.source !== "unavailable");
    // Trackers see every recorded frame, as they would live; only publishing is downsampled.
    // Fed only the published frames, brake and throttle points land up to a second off.
    let published = 0;
    for (let sourceIndex = 0; sourceIndex < sourcePackets.length && published < sampleCount; sourceIndex++) {
      const packet = sourcePackets[sourceIndex]!;
      const publish = sourceIndex === (downsampled ? Math.round((published * (sourcePackets.length - 1)) / (sampleCount - 1)) : published);
      if (publish) wsManager.stageDevTelemetry(structuredClone(packet));
      normalizeTelemetryPacket(packet, game.coordSystem === "standard-xyz", game.suspensionTravelRangeMm);
      const sectors = sectorTracker.feed(packet);
      const pit = pitTracker.feed(packet, sectorTracker.getTrackLength(), sectorTracker.getLapDistStart());
      const trackLength = sectorTracker.getTrackLength();
      // The loop has normalized the reference lap's packets by the time the next lap starts.
      if (!referenceSeeded && referenceLap && packet.LapNumber > referenceLap.lapNumber && trackLength > 0) {
        referenceSeeded = true;
        inputMarkerTracker.onLapComplete({ packets: referenceLap.packets, lapDistStart: referenceLap.packets[0]!.DistanceTraveled, lapTime: referenceLap.lapTime, isValid: true, classification: null }, trackLength);
      }
      const lapDistanceM = sectors && trackLength > 0 && Number.isFinite(packet.DistanceTraveled)
        ? packet.DistanceTraveled - sectorTracker.getLapDistStart()
        : null;
      const inputMarkers = inputMarkerTracker.feed(packet, lapDistanceM, trackLength);
      if (!publish) continue;
      published++;
      const projection = projector.project({
        packet,
        sessionId: replaySessionId,
        sectors,
        pit,
        inputMarkers,
        receivedAtMs: Date.now(),
      });
      wsManager.publishTelemetry(projection);
      wsManager.broadcast(packet, sectors, pit);
      if (intervalMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
      }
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
