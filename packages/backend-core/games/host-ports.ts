import type { GameHostPorts } from "@raceiq/game-sdk/games/host-ports";
import { getDiscoveredCarName, registerDiscoveredCar } from "@raceiq/db/discovered-cars";
import { getDiscoveredTrackName, registerDiscoveredTrack } from "@raceiq/db/discovered-tracks";
import { logger } from "../runtime/logger";
import { wsManager } from "../runtime/websocket-manager";
import { lapDetector, processPacket, publishLivePacket } from "../telemetry/live-pipeline";
import { parseLiveOnlyPacket, parsePacket, resetParserState, trackFrameLocalParserInput } from "./packet-dispatch";

/** Production ports game sources use to reach the packet registry, live pipeline, and discovered-identity store. */
export const backendGameHostPorts = {
  ingest: {
    parsePacket,
    processPacket,
    async publishLiveFrame(buf, frameTimeMs) {
      const packet = parseLiveOnlyPacket(buf, frameTimeMs ?? Date.now());
      if (packet) await publishLivePacket(packet, frameTimeMs);
    },
    resetParserState,
    trackFrameLocalParserInput,
    async finalizeActiveSession(gameId) {
      if (lapDetector.session?.gameId === gameId) await lapDetector.finalizeCurrentSession();
    },
  },
  identities: {
    registerCar: registerDiscoveredCar,
    registerTrack: registerDiscoveredTrack,
    getCarName: getDiscoveredCarName,
    getTrackName: getDiscoveredTrackName,
  },
  logger,
  lmuContext: wsManager,
} satisfies GameHostPorts & { lmuContext: Pick<typeof wsManager, "invalidateLmuTelemetry" | "publishLmuContext"> };
