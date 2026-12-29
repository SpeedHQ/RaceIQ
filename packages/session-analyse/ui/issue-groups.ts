import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";

const DEFAULT_SECTOR_COUNT = 3;

/** Issues without a track position (lap-wide, e.g. average tyre pressure) go to `wholeLap`. */
export function groupIssuesBySector(issues: readonly TuneIssue[] | undefined, sectorTimes: { times: number[]; boundaryIndices: number[] } | null, sampleCount: number) {
  const count = sectorTimes?.times.length ?? DEFAULT_SECTOR_COUNT;
  const bySector: TuneIssue[][] = Array.from({ length: count }, () => []);
  const wholeLap: TuneIssue[] = [];
  const boundaries = sectorTimes && sampleCount > 1
    ? sectorTimes.boundaryIndices.map((index) => index / (sampleCount - 1))
    : Array.from({ length: count - 1 }, (_, index) => (index + 1) / count);
  for (const issue of issues ?? []) {
    const fraction = issue.distanceFrac;
    if (fraction == null) {
      wholeLap.push(issue);
      continue;
    }
    const sector = boundaries.findIndex((boundary) => fraction < boundary);
    bySector[sector < 0 ? count - 1 : sector]!.push(issue);
  }
  return { bySector, wholeLap };
}
