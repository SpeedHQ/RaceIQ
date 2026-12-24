import { lapClockSeconds } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { DEFAULT_LAP_DETECTOR_POLICY, type LapDetectorPolicy } from "@raceiq/telemetry-core/processor/lap-policy";
import { computeDistanceSectorTimes } from "@raceiq/telemetry-core/processor/sectors";

function sectorIndexTimes(packets: Parameters<typeof lapClockSeconds>[0], clock: ReturnType<typeof lapClockSeconds>): { s1: number; s2: number } {
  let s1 = 0, s2 = 0;
  let sector = packets[0]!.acc?.currentSectorIndex ?? -1;
  let sectorStart = clock[0]!;
  for (let index = 0; index < packets.length; index++) {
    const next = packets[index]!.acc?.currentSectorIndex ?? sector;
    if (next === sector) continue;
    const elapsed = clock[index]! - sectorStart;
    if (sector === 0) s1 = elapsed;
    else if (sector === 1) s2 = elapsed;
    sectorStart = clock[index]!;
    sector = next;
  }
  return { s1, s2 };
}

export const ACC_LAP_DETECTOR_POLICY: LapDetectorPolicy = {
  ...DEFAULT_LAP_DETECTOR_POLICY,
  resolveSectors(packets, lapTime, geometry) {
    const clock = lapClockSeconds(packets);
    const { s1, s2 } = sectorIndexTimes(packets, clock);
    if (s1 === 0 || s2 === 0) return undefined;
    const s3 = lapTime - s1 - s2;
    return s3 > 0 ? [s1, s2, s3] : computeDistanceSectorTimes(packets, clock, lapTime, geometry);
  },
};
