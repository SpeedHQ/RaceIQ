import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { SessionIdentity } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { LapDetectorOptions } from "@raceiq/game-sdk/lap-detection/types";
import { KunosLapDetector } from "@raceiq/game-kunos/lap-detector";
import { classifyKunosTrackLimits } from "@raceiq/telemetry-core/processor/kunos-policy";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAllAcEvoFreeRoamRoutes, matchTimeAttackRun } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";

import { isAcEvoTouristLayout } from "./layout-policy";
import { acEvoFreeRoamMap, TIME_ATTACK_FINISH_PHASE } from "./time-attack";
// v8: a restarted activity ends the attempt as "restarted" and the restarted run records as a new lap.
// v9: laps split where track position crosses the line, before the lap clock resets.
// v10: a race's opening lap, whose lap clock stays at zero, records as its own lap instead of joining lap 2.
export const LAP_DETECTOR_AC_EVO_ID = "ac_evo_lapdetector_v10";

/** A car reset moves the car ~55 m while the lap timer keeps running; driving never covers this between frames. */
const RESET_JUMP_M = 30;
/** Distance slack, m, for sampling jitter and acceleration on top of speed × elapsed lap time. */
const RESET_SLACK_M = 25;

/** Whether the car teleported between two consecutive frames of one lap. */
function isCarResetJump(before: TelemetryPacket, after: TelemetryPacket): boolean {
  // The lap timer is the only clock that keeps running through the game's reset pause; a
  // timer that stopped, went back or skipped more than a second cannot prove a teleport.
  const elapsed = after.CurrentLap - before.CurrentLap;
  if (!(elapsed > 0 && elapsed <= 1) || !hasPosition(before) || !hasPosition(after)
    || !Number.isFinite(before.Speed) || !Number.isFinite(after.Speed)) return false;
  const reach = Math.max(RESET_JUMP_M, Math.max(before.Speed, after.Speed, 0) * elapsed + RESET_SLACK_M);
  return Math.hypot(after.PositionX - before.PositionX, after.PositionY - before.PositionY, after.PositionZ - before.PositionZ) > reach;
}

function hasPosition(packet: TelemetryPacket): boolean {
  return Number.isFinite(packet.PositionX) && Number.isFinite(packet.PositionY) && Number.isFinite(packet.PositionZ)
    && !(packet.PositionX === 0 && packet.PositionY === 0 && packet.PositionZ === 0);
}

/** AC Evo policy hooks for the shared Kunos lap lifecycle. */
export class LapDetectorAcEvo extends KunosLapDetector {
  constructor(opts: LapDetectorOptions) {
    super(opts, LAP_DETECTOR_AC_EVO_ID, "[AC Evo Lap Detector]");
  }

  protected async resolveSessionIdentity(packet: TelemetryPacket): Promise<SessionIdentity | undefined> {
    if (packet.gameId !== "ac-evo" || !packet.acEvoIdentity) return undefined;
    return this.db.resolveAcEvoIdentity?.(
      packet.acEvoIdentity.carName || packet.carModelName || "", packet.acEvoIdentity.trackName, packet.acEvoIdentity.trackConfiguration,
    );
  }

  protected isOpenRoute(packet: TelemetryPacket): boolean {
    return isAcEvoTouristLayout(packet) || acEvoFreeRoamMap(packet) !== undefined;
  }

  /**
   * A free-roam visit is one session; its runs are separated by live-only frames that never reach the detector, so
   * silence does not end it. Leaving free roam, a circuit session start or the source stopping finalizes it instead.
   */
  override async flushStaleLap(): Promise<void> {
    const trackId = this.session?.trackId.toLowerCase();
    if (trackId !== undefined && AC_EVO_FREE_ROAM_MAPS.some((map) => map.id.toLowerCase() === trackId)) return;
    await super.flushStaleLap();
  }

  protected isOpenRouteFinished(packet: TelemetryPacket): boolean {
    return acEvoFreeRoamMap(packet) !== undefined && packet.acc?.acEvo?.sessionPhase === TIME_ATTACK_FINISH_PHASE;
  }

  protected isRoadNetwork(packet: TelemetryPacket): boolean {
    return acEvoFreeRoamMap(packet) !== undefined;
  }

  /** A finished free-roam lap is a Time Attack or sprint race run: record its route and checkpoint splits, even when the lap is invalid. */
  protected async onCompletedLapPersisted(lapId: number, packets: readonly TelemetryPacket[]): Promise<void> {
    const map = packets[0] && acEvoFreeRoamMap(packets[0]);
    if (!map || !this.db.insertTimeAttackRun) return;
    const run = matchTimeAttackRun(getAllAcEvoFreeRoamRoutes(map), packets.map((packet) => ({ x: packet.PositionX, z: packet.PositionZ, timeMs: Math.round(packet.CurrentLap * 1000) })));
    if (!run) {
      console.warn(`[AC Evo Lap Detector] Lap ${lapId} on ${map.name} starts at no free-roam route; no run recorded`);
      return;
    }
    await this.db.insertTimeAttackRun({ lapId, map: map.key, routeId: run.route.id, splitsMs: run.splitsMs });
  }

  protected classifyCarReset(packets: readonly TelemetryPacket[]): "car reset" | null {
    return packets.some((packet, index) => index > 0 && isCarResetJump(packets[index - 1]!, packet)) ? "car reset" : null;
  }

  protected classifyTrackLimits(packets: TelemetryPacket[]): "track limits" | null {
    return classifyKunosTrackLimits(packets);
  }
}
