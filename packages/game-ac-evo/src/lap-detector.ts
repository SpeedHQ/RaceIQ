import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { registerAcEvoCar } from "@raceiq/backend-core/db/discovered-cars";
import { registerAcEvoTrack } from "@raceiq/backend-core/db/discovered-tracks";
import type { SessionIdentity } from "@raceiq/backend-core/telemetry/pipeline-ports";
import type { LapDetectorOptions } from "@raceiq/backend-core/lap-detection/types";
import { KunosLapDetector } from "@raceiq/backend-core/games/kunos/lap-detector";
import { classifyKunosTrackLimits } from "@raceiq/telemetry-core/processor/kunos-policy";

import { isAcEvoTouristLayout } from "./layout-policy";
// v6: circuit lap boundaries use timing evidence, not distance-counter resets.
// v7: laps split where track position crosses the line, before the lap clock resets.
export const LAP_DETECTOR_AC_EVO_ID = "ac_evo_lapdetector_v7";

/** AC Evo policy hooks for the shared Kunos lap lifecycle. */
export class LapDetectorAcEvo extends KunosLapDetector {
  constructor(opts: LapDetectorOptions) {
    super(opts, LAP_DETECTOR_AC_EVO_ID, "[AC Evo Lap Detector]");
  }

  protected async resolveSessionIdentity(packet: TelemetryPacket): Promise<SessionIdentity | undefined> {
    if (packet.gameId !== "ac-evo" || !packet.acEvoIdentity) return undefined;
    if (this.db.resolveAcEvoIdentity) return this.db.resolveAcEvoIdentity(
      packet.acEvoIdentity.carName || packet.carModelName || "", packet.acEvoIdentity.trackName, packet.acEvoIdentity.trackConfiguration,
    );
    const [carId, trackId] = await Promise.all([
      registerAcEvoCar(packet.acEvoIdentity.carName || packet.carModelName || ""),
      registerAcEvoTrack(packet.acEvoIdentity.trackName, packet.acEvoIdentity.trackConfiguration),
    ]);
    return carId && trackId ? { carId, trackId } : undefined;
  }

  protected isOpenRoute(packet: TelemetryPacket): boolean {
    return isAcEvoTouristLayout(packet);
  }

  protected classifyTrackLimits(packets: TelemetryPacket[]): "track limits" | null {
    return classifyKunosTrackLimits(packets);
  }
}
