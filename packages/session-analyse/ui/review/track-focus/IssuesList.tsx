import { useMemo } from "react";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

interface IssuesListProps {
  issues: TuneIssue[];
  onIssueClick: (distanceFrac: number) => void;
  onIssueHover: (issue: TuneIssue | null) => void;
  highlightedIssue?: TuneIssue | null;
}

const SEV_COLOR: Record<TuneIssue["severity"], string> = {
  critical: "var(--status-danger)",
  warn: "var(--status-warning)",
  info: "var(--status-info)",
};

/** Whole-lap issues first, then the corners in the order they were reported. */
function sortByCorner(issues: TuneIssue[]) {
  const corners = [...new Set(issues.map((issue) => issue.corner))];
  const rank = (issue: TuneIssue) => (issue.corner == null ? -1 : corners.indexOf(issue.corner));
  return issues.toSorted((a, b) => rank(a) - rank(b));
}

export function IssuesList({ issues, onIssueClick, onIssueHover, highlightedIssue }: IssuesListProps) {
  const rows = useMemo(() => sortByCorner(issues), [issues]);
  if (rows.length === 0) return <p className="py-2 text-app-subtext text-app-text-muted">{m.review_no_issues_detected()}</p>;

  return (
    <ul data-testid="track-issues-list" className="divide-y divide-app-border">
      {rows.map((issue) => {
        const clickable = issue.distanceFrac != null;
        return (
          <li key={`${issue.kind}-${issue.corner ?? ""}-${issue.detail}-${issue.distanceFrac}`} className="py-0.5">
            <Button
              variant="app-ghost"
              size="content"
              disabled={!clickable}
              onClick={() => issue.distanceFrac != null && onIssueClick(issue.distanceFrac)}
              onMouseEnter={() => clickable && onIssueHover(issue)}
              onMouseLeave={() => onIssueHover(null)}
              onFocus={() => clickable && onIssueHover(issue)}
              onBlur={() => onIssueHover(null)}
              className={`!grid w-full grid-cols-[0.5rem_3.25rem_minmax(0,1fr)] !items-start !justify-start gap-2 !rounded-lg !px-2 !py-2 text-left text-app-subtext !whitespace-normal disabled:opacity-100 ${clickable ? "cursor-pointer hover:bg-app-card-raised" : "cursor-default"} ${highlightedIssue === issue ? "bg-app-selected" : ""}`}
            >
              <span aria-hidden="true" className="mt-1.5 size-2 rounded-full" style={{ background: SEV_COLOR[issue.severity] }} />
              <span className="font-semibold text-app-text">{issue.corner ?? m.label_car()}</span>
              <span className="text-app-text-secondary">{issue.detail}</span>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
