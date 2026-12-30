import { pitLaneState } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

/** Consecutive packets that must agree before the car counts as in or out of the pits. */
export const STABLE_PIT_PACKETS = 30;
const F1_DRIVER_IN_GARAGE = 0;

/** One trip out of the pits. `ended` holds its number once the car is back in, so a lap saved later still finds it. */
export interface Trip {
  ended: { runId: number; outing: number } | null;
}

export interface DrivePosition {
  sessionId: number;
  sessionUID: string | undefined;
  lapNumber: number;
  lapClockSec: number;
}

/** Whether the game went on with the drive it reported before, rather than starting another session. */
export function continuesDrive(previous: DrivePosition, packet: TelemetryPacket): boolean {
  if (previous.sessionUID && packet.sessionUID) return previous.sessionUID === packet.sessionUID;
  return packet.LapNumber > previous.lapNumber ||
    (packet.LapNumber === previous.lapNumber && packet.CurrentLap >= previous.lapClockSec);
}

function reportedInPits(packet: TelemetryPacket): boolean | undefined {
  // F1 stops the pit lane timer in the garage.
  return packet.f1?.driverStatus === F1_DRIVER_IN_GARAGE || pitLaneState(packet);
}

export type PitMove = "first-seen" | "entered" | "left";

export class PitSignal {
  inPits: boolean | null = null;
  private agreeing = 0;
  private opposing = 0;

  observe(packet: TelemetryPacket): PitMove | null {
    const reported = reportedInPits(packet);
    if (reported === undefined) return null;
    if (this.inPits === null) {
      this.inPits = reported;
      this.agreeing = 1;
      return "first-seen";
    }
    if (reported === this.inPits) {
      this.agreeing++;
      this.opposing = 0;
      return null;
    }
    if (++this.opposing < STABLE_PIT_PACKETS) return null;
    const wasStable = this.agreeing >= STABLE_PIT_PACKETS;
    this.inPits = reported;
    this.agreeing = this.opposing;
    this.opposing = 0;
    if (reported) return "entered";
    return wasStable ? "left" : "first-seen";
  }
}
