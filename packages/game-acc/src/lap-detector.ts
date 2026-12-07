import type { LapDetectorOptions } from "@raceiq/backend-core/lap-detection/types";
import { KunosLapDetector } from "@raceiq/backend-core/games/kunos/lap-detector";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

// v6: distinguish teleport-to-pits resets from driven pit entries.
// v7: store the game-reported lap time, published a few frames after the clock resets.
export const LAP_DETECTOR_ACC_ID = "acc_lapdetector_v7";

/** ACC adapter keeps host detector identity while policy lives in processor. */
export class LapDetectorAcc extends KunosLapDetector {

  constructor(opts: LapDetectorOptions) {
    super(opts, LAP_DETECTOR_ACC_ID, "[ACC Lap Detector]");
  }

  protected override async resolveSessionIdentity(packet: TelemetryPacket) {
    return packet.carId && packet.trackId ? { carId: packet.carId, trackId: packet.trackId } : undefined;
  }
}
