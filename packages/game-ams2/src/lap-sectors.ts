import { lapClockSeconds } from "@raceiq/analysis-core/racing/laps/lap-clock";
import type { TrackSectors } from "@raceiq/shared/racing/tracks/sectors";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { computeDistanceSectorTimes } from "@raceiq/telemetry-core/processor/sectors";

/** Native AMS2 splits are taken only from samples this close (s) to the recorded lap time. */
const AMS2_SECTOR_LAP_TOLERANCE_S = 0.25;
/** Float tolerance (s) between the summed current-lap splits and the lap timer. */
const AMS2_SECTOR_SUM_TOLERANCE_S = 0.01;
/** AMS2 lap distance (m) past the line that still counts as a captured timed start. */
export const AMS2_START_LINE_WINDOW_M = 30;

/** AMS2: native current-lap sector splits, else distance split from the timed start. */
export function resolveAMS2Sectors(packets: readonly TelemetryPacket[], lapTime: number, geometry: TrackSectors): number[] | null {
  const first = packets[0];
  // Sector 3 is still counting in the last samples before the finish line.
  const native = packets.findLast((packet) => {
    const times = packet.ams2?.currentSectorTimes;
    return packet.LapNumber === first.LapNumber && packet.sessionUID === first.sessionUID &&
      times?.every(time => Number.isFinite(time) && time > 0) &&
      Math.abs(packet.CurrentLap - lapTime) <= AMS2_SECTOR_LAP_TOLERANCE_S &&
      Math.abs(times[0] + times[1] + times[2] - packet.CurrentLap) <= AMS2_SECTOR_SUM_TOLERANCE_S &&
      times[0] + times[1] < lapTime;
  })?.ams2?.currentSectorTimes;
  if (native) return [native[0], native[1], lapTime - native[0] - native[1]];
  if (first.CurrentLap > 10) return null;
  if (first.ams2?.sessionType === "race" && first.LapNumber === 1 && first.CurrentLap < 0) {
    // The grid can report a position from before the start resets lap distance.
    const startIndex = packets.findIndex((packet, index) => index > 0 &&
      packet.CurrentLap >= 0 && packet.CurrentLap < 1 &&
      packet.DistanceTraveled >= 0 && packet.DistanceTraveled <= AMS2_START_LINE_WINDOW_M);
    if (startIndex > 0) packets = packets.slice(startIndex);
  }
  return computeDistanceSectorTimes(packets, lapClockSeconds(packets), lapTime, geometry);
}
