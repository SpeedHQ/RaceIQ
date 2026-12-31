import type { EngineerCornerPhase } from "@raceiq/shared/racing/live/engineer-questions";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

const BRAKE_RELEASED = 255 * 0.05;
const THROTTLE_APPLIED = 255 * 0.2;

/** Half-open frame ranges of one pass: entry ends when the brake is released, exit starts at throttle pickup. */
export function cornerPhaseRanges(pedals: readonly Pick<TelemetryPacket, "Brake" | "Accel">[]): Record<EngineerCornerPhase, [number, number]> {
  let entryEnd = 0;
  let coasted = false;
  for (let i = 0; i < pedals.length; i++) {
    const { Brake, Accel } = pedals[i];
    if (Brake >= BRAKE_RELEASED) {
      entryEnd = pedals.findIndex((sample, index) => index > i && sample.Brake < BRAKE_RELEASED);
      if (entryEnd < 0) entryEnd = pedals.length;
      break;
    }
    // Coasting then throttle means the corner was taken without braking; later braking belongs to the next one.
    if (Accel <= THROTTLE_APPLIED) coasted = true;
    else if (coasted) break;
  }
  let middleEnd = entryEnd;
  while (middleEnd < pedals.length && pedals[middleEnd].Accel <= THROTTLE_APPLIED) middleEnd++;
  return { entry: [0, entryEnd], middle: [entryEnd, middleEnd], exit: [middleEnd, pedals.length] };
}
