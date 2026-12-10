import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { SessionIdentity } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { LapDetectorOptions } from "@raceiq/game-sdk/lap-detection/types";
import { KunosLapDetector } from "@raceiq/game-kunos/lap-detector";
import { classifyKunosTrackLimits } from "@raceiq/telemetry-core/processor/kunos-policy";
import { getAcEvoFreeRoamRoutes, matchTimeAttackRun } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";

import { isAcEvoTouristLayout } from "./layout-policy";
import { acEvoFreeRoamMap, TIME_ATTACK_FINISH_PHASE } from "./time-attack";
// v6: circuit lap boundaries use timing evidence, not distance-counter resets.
export const LAP_DETECTOR_AC_EVO_ID = "ac_evo_lapdetector_v6";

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

  protected isOpenRouteFinished(packet: TelemetryPacket): boolean {
    return acEvoFreeRoamMap(packet) !== undefined && packet.acc?.acEvo?.sessionPhase === TIME_ATTACK_FINISH_PHASE;
  }

  protected isRoadNetwork(packet: TelemetryPacket): boolean {
    return acEvoFreeRoamMap(packet) !== undefined;
  }

  /** A finished free-roam lap is a Time Attack run: record its route and checkpoint splits. */
  protected async onValidLapPersisted(lapId: number, packets: readonly TelemetryPacket[]): Promise<void> {
    const map = packets[0] && acEvoFreeRoamMap(packets[0]);
    if (!map || !this.db.insertTimeAttackRun) return;
    const run = matchTimeAttackRun(getAcEvoFreeRoamRoutes(map, "time-attack"), packets.map((packet) => ({ x: packet.PositionX, z: packet.PositionZ, timeMs: Math.round(packet.CurrentLap * 1000) })));
    if (!run) {
      console.warn(`[AC Evo Lap Detector] Lap ${lapId} on ${map.name} starts at no Time Attack spawn; no run recorded`);
      return;
    }
    await this.db.insertTimeAttackRun({ lapId, map: map.key, routeId: run.route.id, splitsMs: run.splitsMs, resetUsed: run.resetUsed });
  }

  protected classifyTrackLimits(packets: TelemetryPacket[]): "track limits" | null {
    return classifyKunosTrackLimits(packets);
  }
}
