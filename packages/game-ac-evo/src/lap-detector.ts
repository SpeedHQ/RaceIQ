import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { SessionIdentity } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { LapDetectorOptions } from "@raceiq/game-sdk/lap-detection/types";
import { KunosLapDetector } from "@raceiq/game-kunos/lap-detector";
import { classifyKunosTrackLimits } from "@raceiq/telemetry-core/processor/kunos-policy";

import { isAcEvoTouristLayout } from "./layout-policy";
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
    return isAcEvoTouristLayout(packet);
  }

  protected classifyTrackLimits(packets: TelemetryPacket[]): "track limits" | null {
    return classifyKunosTrackLimits(packets);
  }
}
