import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";

export function mapIssueMarkers(issues: TuneIssue[]): { fraction: number; color: string }[] {
  const seen = new Set<number>();
  return issues.flatMap((issue) => {
    const fraction = issue.distanceFrac;
    if (fraction == null || !Number.isFinite(fraction) || seen.has(fraction)) return [];
    seen.add(fraction);
    const color = issue.severity === "critical" ? "var(--status-danger)" : issue.severity === "warn" ? "var(--status-warning)" : "var(--status-info)";
    return [{ fraction, color }];
  });
}
