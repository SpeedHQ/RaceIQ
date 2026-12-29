import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { AnnotationMarker } from "./Lane";

export function laneIssueMarkers(issues: TuneIssue[]): AnnotationMarker[] {
  const seen = new Set<number>();
  return issues.flatMap((issue) => {
    if (issue.distanceFrac == null || seen.has(issue.distanceFrac)) return [];
    seen.add(issue.distanceFrac);
    const color = issue.severity === "critical" ? "var(--status-danger)" : issue.severity === "warn" ? "var(--status-warning)" : "var(--status-info)";
    return [{ frac: issue.distanceFrac, color }];
  });
}
